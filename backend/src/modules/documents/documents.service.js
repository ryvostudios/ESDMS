import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { assertEmployeeManageable, employeeSiteFilter } from "../workforce/workforce.authorization.js";
import { storageService } from "../../shared/storage/storage-service.js";
import { ValidationError, ForbiddenError, NotFoundError, ConflictError, ServiceUnavailableError } from "../../shared/errors/app-error.js";
import { getEmployee } from "../employees/employees.service.js";
import { recordHistory } from "../workforce/business-history.repository.js";
import { notifyEmployee } from "../workforce/workforce-notify.js";
import { findDocumentTypeById } from "../workforce-config/workforce-config.repository.js";
import {
  listLatestDocuments,
  listDocumentVersions,
  findDocumentById,
  insertDocument,
  setVerificationStatus,
  listExpiring as repoListExpiring,
  insertRequest,
  listPendingRequests,
  fulfillMatchingRequests,
  cancelRequest,
  findRequestById,
} from "./documents.repository.js";

function documentMetadata(row) {
  const { storage_key: _storageKey, checksum_sha256: _checksum, ...safe } = row;
  return safe;
}

function safeDownloadFilename(original, mimeType) {
  const fallback = `document.${mimeType.split("/")[1] || "bin"}`;
  const basename = String(original || fallback).replaceAll("\\", "/").split("/").pop();
  return basename.replace(/[^a-zA-Z0-9._ -]/g, "_").replace(/^\.+/, "").slice(0, 180) || fallback;
}

function isSelfActor(actor, employeeId) {
  return actor.employeeId === employeeId;
}

export async function listDocuments(actor, employeeId) {
  const employee = await getEmployee(actor, employeeId);
  const self = isSelfActor(actor, employee.id);
  if (!self && !actor.permissions.has("employee_documents.view")) throw new ForbiddenError();
  const rows = await listLatestDocuments(employee.id);
  return rows.filter((row) => (self ? row.employee_can_view : row.hr_can_view)).map(documentMetadata);
}

export async function listVersions(actor, employeeId, documentTypeId) {
  const employee = await getEmployee(actor, employeeId);
  const self = isSelfActor(actor, employee.id);
  if (!self && !actor.permissions.has("employee_documents.view")) throw new ForbiddenError();
  const rows = await listDocumentVersions(employee.id, documentTypeId);
  return rows.filter((row) => (self ? row.employee_can_view : row.hr_can_view)).map(documentMetadata);
}

export async function uploadDocument(actor, employeeId, documentTypeId, file, { expiryDate } = {}) {
  const employee = await getEmployee(actor, employeeId);
  const self = isSelfActor(actor, employee.id);

  const docType = await findDocumentTypeById(documentTypeId);
  if (!docType || !docType.is_active) throw new ValidationError("Invalid document type.");

  const canUpload = self ? docType.employee_can_upload : docType.hr_can_upload && actor.permissions.has("employee_documents.manage");
  if (!canUpload) throw new ForbiddenError("You cannot upload this document type.");

  if (!docType.allowed_mime_types.includes(file.mimeType)) {
    throw new ValidationError(`This document type only accepts: ${docType.allowed_mime_types.join(", ")}.`);
  }
  if (docType.expiry_required && !expiryDate) {
    throw new ValidationError("An expiry date is required for this document type.");
  }

  let storageKey;
  try {
    const saved = await storageService.save(file.buffer, {
      gatePassId: employee.id,
      category: `document-${docType.id}`,
      extension: file.extension,
      namespace: "workforce",
    });
    storageKey = saved.storageKey;
    return await withTransaction(async (client) => {

      const inserted = await insertDocument(client, {
        employeeId: employee.id,
        documentTypeId: docType.id,
        storageKey: saved.storageKey,
        mimeType: file.mimeType,
        sizeBytes: saved.sizeBytes,
        checksumSha256: saved.checksumSha256,
        originalFilename: file.originalFilename,
        expiryDate,
        uploadedByUserId: actor.id,
      });

      await fulfillMatchingRequests(client, employee.id, docType.id, inserted.id);

      await recordHistory(client, {
        employeeId: employee.id,
        eventType: "DOCUMENT_UPLOADED",
        summary: { documentTypeId: docType.id, documentTypeName: docType.name, version: inserted.version },
        actorUserId: actor.id,
      });

      return inserted;
    });
  } catch (error) {
    if (storageKey) await storageService.remove(storageKey);
    throw error;
  }
}

// Withdrawn versions (recycle bin) are invisible to every ordinary read,
// download and verification path; only restore brings them back.
async function findActiveDocument(documentId) {
  const document = await findDocumentById(documentId);
  if (!document || document.withdrawn_at) throw new NotFoundError("Document not found.");
  return document;
}

export async function downloadDocument(actor, documentId) {
  const document = await findActiveDocument(documentId);

  const employee = await getEmployee(actor, document.employee_id);
  const self = isSelfActor(actor, employee.id);

  const docType = await findDocumentTypeById(document.document_type_id);
  const canView = self ? docType.employee_can_view : docType.hr_can_view && actor.permissions.has("employee_documents.download");
  if (!canView) throw new ForbiddenError();

  const buffer = await storageService.read(document.storage_key);
  if (!storageService.verifyChecksum(buffer, document.checksum_sha256)) {
    throw new ServiceUnavailableError("The stored document failed its integrity check.");
  }
  return { buffer, mimeType: document.mime_type, filename: safeDownloadFilename(document.original_filename, document.mime_type) };
}

export async function verifyDocument(actor, documentId, { status, remark }) {
  const document = await findActiveDocument(documentId);
  const employee = await getEmployee(actor, document.employee_id);

  return withTransaction(async (client) => {
    const updated = await setVerificationStatus(client, document.id, { status, verifiedByUserId: actor.id, remark });

    await recordHistory(client, {
      employeeId: employee.id,
      eventType: "DOCUMENT_VERIFIED",
      summary: { documentId: document.id, status, documentTypeName: document.document_type_name },
      actorUserId: actor.id,
    });

    return updated;
  });
}

// ESDMS-008: the request row, its business-history entry, and the durable
// notification-outbox enqueue all commit as one transaction — a failure
// partway through must never leave the request row committed with no
// history/notification (or vice versa). No external provider is called
// here; notifyEmployee only enqueues a DB row for later delivery.
export async function requestDocument(actor, employeeId, documentTypeId, note) {
  const employee = await getEmployee(actor, employeeId);
  const docType = await findDocumentTypeById(documentTypeId);
  if (!docType || !docType.is_active) throw new ValidationError("Invalid document type.");

  return withTransaction(async (client) => {
    const request = await insertRequest(client, employee.id, docType.id, actor.id, note);

    await recordHistory(client, {
      employeeId: employee.id,
      eventType: "DOCUMENT_REQUESTED",
      summary: { documentTypeId: docType.id },
      actorUserId: actor.id,
    });

    await notifyEmployee(client, {
      employeeUserId: employee.user_id,
      siteId: employee.primary_site_id,
      eventType: "DOCUMENT_REQUESTED",
      entityType: "EMPLOYEE_DOCUMENT_REQUEST",
      entityId: request.id,
      payload: { documentTypeName: docType.name },
    });

    return request;
  });
}

export async function pendingRequestsFor(actor, employeeId) {
  const employee = await getEmployee(actor, employeeId);
  if (!isSelfActor(actor, employee.id) && !actor.permissions.has("employee_documents.manage")) throw new ForbiddenError();
  return listPendingRequests(employee.id);
}

export async function cancelDocumentRequest(actor, employeeId, requestId) {
  const employee = await getEmployee(actor, employeeId);
  if (!actor.permissions.has("employee_documents.manage")) throw new ForbiddenError();
  const request = await findRequestById(requestId);
  if (!request || request.employee_id !== employee.id) throw new NotFoundError("Document request not found.");
  if (request.status !== "PENDING") throw new ConflictError("Only a pending document request can be cancelled.");
  const cancelled = await withTransaction((client) => cancelRequest(client, request.id));
  if (!cancelled) throw new ConflictError("Only a pending document request can be cancelled.");
}

export async function listExpiringDocuments(actor, withinDays = 30) {
  if (!actor.permissions.has("employee_documents.view") || !actor.permissions.has("workforce.reports.view")) {
    throw new ForbiddenError();
  }
  const scope = actor.role === "CEO" || actor.permissions.has("workforce.all_sites") ? null : actor.siteId;
  const rows = await repoListExpiring(scope, withinDays);
  return rows.filter((row) => actor.role === "CEO" || row.hr_can_view).map(documentMetadata);
}

// --- V2.1 Phase A: withdrawal and the recycle bin ------------------------------
// HR-confidential document types (hr_can_view = false) stay CEO-only here,
// matching the reports and bulk-export rule.
function canAdministerDocumentType(actor, hrCanView) {
  return hrCanView || actor.role === "CEO";
}

export async function withdrawDocument(actor, documentId, { reason }) {
  const document = await findActiveDocument(documentId);
  const employee = await getEmployee(actor, document.employee_id);
  assertEmployeeManageable(actor, employee, "employee_documents.withdraw");
  if (!canAdministerDocumentType(actor, document.hr_can_view)) throw new ForbiddenError();

  return withTransaction(async (client) => {
    const withdrawn = await client.query(
      `UPDATE employee_documents SET withdrawn_at = now(), withdrawn_by_user_id = $2, withdrawal_reason = $3
        WHERE id = $1 AND withdrawn_at IS NULL RETURNING id`,
      [document.id, actor.id, reason],
    );
    if (!withdrawn.rowCount) throw new ConflictError("This document has already been withdrawn.");
    const summary = {
      documentTypeName: document.document_type_name, version: document.version,
      originalFilename: document.original_filename, uploadedAt: document.uploaded_at,
    };
    const item = await client.query(
      `INSERT INTO recycle_bin_items (entity_type, entity_id, employee_id, site_id, summary, reason, deleted_by_user_id)
       VALUES ('EMPLOYEE_DOCUMENT', $1, $2, $3, $4, $5, $6) RETURNING id, deleted_at`,
      [document.id, employee.id, employee.primary_site_id, summary, reason, actor.id],
    );
    const audit = { documentId: document.id, recycleBinItemId: item.rows[0].id, reason, ...summary };
    await recordHistory(client, { employeeId: employee.id, eventType: "DOCUMENT_WITHDRAWN", summary: audit, actorUserId: actor.id });
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: employee.id, action: "DOCUMENT_WITHDRAWN", metadata: audit });
    return { id: document.id, recycleBinItemId: item.rows[0].id, withdrawnAt: item.rows[0].deleted_at };
  });
}

export async function listRecycleBin(actor) {
  if (!actor.permissions.has("employee_documents.withdraw")) throw new ForbiddenError();
  const result = await pool.query(
    `SELECT r.id, r.entity_type, r.entity_id, r.summary, r.reason, r.deleted_at,
            u.full_name AS deleted_by_name, e.id AS employee_id, e.employee_code, e.full_legal_name
       FROM recycle_bin_items r
       JOIN employees e ON e.id = r.employee_id
       JOIN employee_documents d ON d.id = r.entity_id
       JOIN employee_document_types dt ON dt.id = d.document_type_id
       JOIN users u ON u.id = r.deleted_by_user_id
      WHERE r.restored_at IS NULL AND r.entity_type = 'EMPLOYEE_DOCUMENT'
        AND ($1::uuid IS NULL OR e.primary_site_id = $1)
        AND ($2::boolean OR dt.hr_can_view)
      ORDER BY r.deleted_at DESC
      LIMIT 500`,
    [employeeSiteFilter(actor), actor.role === "CEO"],
  );
  return result.rows;
}

export async function restoreRecycleBinItem(actor, itemId) {
  const found = await pool.query("SELECT employee_id FROM recycle_bin_items WHERE id = $1 AND entity_type = 'EMPLOYEE_DOCUMENT'", [itemId]);
  if (!found.rowCount) throw new NotFoundError("Recycle bin item not found.");
  const employee = await getEmployee(actor, found.rows[0].employee_id);
  assertEmployeeManageable(actor, employee, "employee_documents.withdraw");

  return withTransaction(async (client) => {
    const locked = await client.query(
      `SELECT r.id, r.entity_id, r.restored_at, dt.hr_can_view, dt.name AS document_type_name, d.version
         FROM recycle_bin_items r
         JOIN employee_documents d ON d.id = r.entity_id
         JOIN employee_document_types dt ON dt.id = d.document_type_id
        WHERE r.id = $1 FOR UPDATE OF r, d`,
      [itemId],
    );
    const item = locked.rows[0];
    if (!item) throw new NotFoundError("Recycle bin item not found.");
    if (!canAdministerDocumentType(actor, item.hr_can_view)) throw new ForbiddenError();
    if (item.restored_at) throw new ConflictError("This item has already been restored.");
    await client.query(
      "UPDATE employee_documents SET withdrawn_at = NULL, withdrawn_by_user_id = NULL, withdrawal_reason = NULL WHERE id = $1",
      [item.entity_id],
    );
    await client.query("UPDATE recycle_bin_items SET restored_at = now(), restored_by_user_id = $2 WHERE id = $1", [item.id, actor.id]);
    const audit = { documentId: item.entity_id, recycleBinItemId: item.id, documentTypeName: item.document_type_name, version: item.version };
    await recordHistory(client, { employeeId: employee.id, eventType: "DOCUMENT_RESTORED", summary: audit, actorUserId: actor.id });
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: employee.id, action: "DOCUMENT_RESTORED", metadata: audit });
    return { id: item.entity_id, restored: true };
  });
}
