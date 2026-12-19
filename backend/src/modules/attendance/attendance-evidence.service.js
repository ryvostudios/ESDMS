import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { ConflictError, NotFoundError } from "../../shared/errors/app-error.js";
import { storageService } from "../../shared/storage/storage-service.js";
import { decodeEvidence } from "./attendance-evidence.upload.js";

const MAX_ATTACHMENTS = 3;
const NOT_FOUND = "Correction evidence not found.";

async function correction(executor, actor, id, { change = false, lock = false } = {}) {
  const { rows: [row] } = await executor.query(
    `SELECT c.status, c.employee_id, c.requested_by_user_id, r.site_id
       FROM attendance_correction_requests c JOIN attendance_records r ON r.id = c.record_id
      WHERE c.id = $1 ${lock ? "FOR UPDATE OF c" : ""}`, [id]);
  if (!row) throw new NotFoundError(NOT_FOUND);
  const owner = row.employee_id === actor.employeeId && row.requested_by_user_id === actor.id;
  const reviewer = actor.permissions.has("attendance.corrections.review") && (actor.role === "CEO" || actor.siteId === row.site_id);
  if (change) {
    if (!owner || !actor.permissions.has("attendance.self.correct")) throw new NotFoundError(NOT_FOUND);
    if (row.status !== "PENDING") throw new ConflictError("Evidence can only change while the correction is pending.");
  } else if (!(reviewer || (owner && actor.permissions.has("attendance.self.view")))) {
    throw new NotFoundError(NOT_FOUND);
  }
  return row;
}

const DETAILS = `id, mime_type AS "mimeType", original_filename AS filename, size_bytes AS "sizeBytes",
                 created_at AS "createdAt", removed_at AS "removedAt"`;

export async function listEvidence(actor, id) {
  await correction(pool, actor, id);
  const { rows } = await pool.query(
    `SELECT ${DETAILS} FROM attendance_correction_attachments WHERE correction_id = $1 ORDER BY created_at, id`, [id]);
  return rows;
}

async function audit(client, actor, row, id, attachmentId, action) {
  await recordGovernanceAudit(client, {
    action, actorUserId: actor.id, targetEmployeeId: row.employee_id,
    metadata: { siteId: row.site_id, requestId: id, attachmentId },
  });
}

export async function addEvidence(actor, id, file) {
  await correction(pool, actor, id, { change: true });
  const decoded = await decodeEvidence(file);
  let stored;
  try {
    return await withTransaction(async (client) => {
      const row = await correction(client, actor, id, { change: true, lock: true });
      const { rows: [{ count }] } = await client.query(
        "SELECT count(*)::int AS count FROM attendance_correction_attachments WHERE correction_id = $1", [id]);
      if (count >= MAX_ATTACHMENTS) throw new ConflictError("A correction can have at most three evidence uploads.");
      stored = await storageService.save(decoded.buffer, {
        namespace: "workforce", gatePassId: id, category: "attendance-evidence", extension: decoded.extension,
      });
      const { rows: [added] } = await client.query(
        `INSERT INTO attendance_correction_attachments
          (correction_id, uploaded_by_user_id, mime_type, original_filename, storage_key, checksum_sha256, size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${DETAILS}`,
        [id, actor.id, decoded.mimeType, decoded.filename, stored.storageKey, stored.checksumSha256, stored.sizeBytes]);
      await audit(client, actor, row, id, added.id, "ATTENDANCE_EVIDENCE_ADDED");
      return added;
    });
  } catch (error) {
    if (stored) {
      // A lost connection during COMMIT leaves the result uncertain. Check
      // the reference before cleaning up so a committed upload stays readable.
      const result = await pool.query("SELECT 1 FROM attendance_correction_attachments WHERE storage_key = $1", [stored.storageKey]).catch(() => null);
      if (result?.rowCount === 0) await storageService.remove(stored.storageKey).catch(() => {});
    }
    throw error;
  }
}

export async function readEvidence(actor, id, attachmentId) {
  await correction(pool, actor, id);
  const { rows: [file] } = await pool.query(
    `SELECT storage_key, checksum_sha256, mime_type FROM attendance_correction_attachments
      WHERE correction_id = $1 AND id = $2 AND removed_at IS NULL`, [id, attachmentId]);
  if (!file) throw new NotFoundError(NOT_FOUND);
  const buffer = await storageService.read(file.storage_key);
  if (!storageService.verifyChecksum(buffer, file.checksum_sha256)) throw new ConflictError("The evidence failed its integrity check.");
  return { buffer, mimeType: file.mime_type };
}

export async function removeEvidence(actor, id, attachmentId) {
  return withTransaction(async (client) => {
    const row = await correction(client, actor, id, { change: true, lock: true });
    const { rows: [removed] } = await client.query(
      `UPDATE attendance_correction_attachments SET removed_at = now()
        WHERE correction_id = $1 AND id = $2 AND uploaded_by_user_id = $3 AND removed_at IS NULL
        RETURNING ${DETAILS}`, [id, attachmentId, actor.id]);
    if (!removed) throw new NotFoundError(NOT_FOUND);
    // Retain the immutable private object for audit and consistent snapshots.
    await audit(client, actor, row, id, attachmentId, "ATTENDANCE_EVIDENCE_REMOVED");
    return removed;
  });
}
