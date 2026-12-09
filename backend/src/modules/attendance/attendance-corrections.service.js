import { z } from "zod";
import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { assertActAtSite, assertNotOwnRecord, hasCompanyWideAttendance } from "./attendance.authorization.js";
import { DATE, effectivePolicy, isLocked, listStatuses, parse } from "./attendance.policy.js";
import { notifyCapability, notifyUsers } from "../../shared/notifications/notify.js";

// Corrections and amendments of FINALIZED attendance (docs/v2/ATTENDANCE.md
// §Corrections). Every change is an append-only amendment row; the original
// status is always recoverable.

export const requestSchema = z.object({
  date: DATE,
  requestedStatusId: z.string().uuid(),
  explanation: z.string().trim().min(3).max(1000),
  evidenceNote: z.string().trim().max(500).optional(),
}).strict();
export const decisionSchema = z.object({ decision: z.enum(["APPROVE", "REJECT"]), remarks: z.string().trim().max(500).optional() }).strict();
export const amendSchema = z.object({
  statusId: z.string().uuid(),
  remarks: z.string().trim().max(300).nullable().optional(),
  reason: z.string().trim().min(3).max(500),
  revision: z.number().int().min(1),
}).strict();
export const listSchema = z.object({ status: z.enum(["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"]).optional(), siteId: z.string().uuid().optional() }).strict();

async function lockFinalizedRecord(client, where, params) {
  const { rows } = await client.query(
    `SELECT r.*, s.status AS session_status, st.category AS current_category
       FROM attendance_records r JOIN attendance_sessions s ON s.id = r.session_id
       LEFT JOIN attendance_statuses st ON st.id = r.status_id
      WHERE ${where} FOR UPDATE OF r`,
    params,
  );
  return rows[0] ?? null;
}

async function assertUsableStatus(client, siteId, statusId) {
  const status = (await listStatuses(client)).find((s) => s.id === statusId);
  if (!status || !status.is_active) throw new ValidationError("Choose an active attendance status.");
  const policy = await effectivePolicy(siteId, client);
  if (status.category === "HALF_DAY" && !policy.halfDayEnabled) throw new ValidationError("Half-day attendance isn't enabled for this site.");
  return { status, policy };
}

// Applies one change to a locked finalized record: amendment history,
// record revision, rotation event and audit.
async function applyAmendment(client, actor, record, { statusId, remarks, reason, correctionRequestId = null }) {
  const nextRemarks = remarks === undefined ? record.remarks : remarks;
  await client.query(
    `INSERT INTO attendance_amendments (record_id, from_status_id, to_status_id, from_remarks, to_remarks, reason, correction_request_id, amended_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [record.id, record.status_id, statusId, record.remarks, nextRemarks, reason, correctionRequestId, actor.id],
  );
  const { rows } = await client.query(
    `UPDATE attendance_records SET status_id = $2, remarks = $3, revision = revision + 1, marked_by_user_id = $4, marked_at = CURRENT_TIMESTAMP
      WHERE id = $1 RETURNING revision`,
    [record.id, statusId, nextRemarks, actor.id],
  );
  const status = (await client.query("SELECT category, credit FROM attendance_statuses WHERE id = $1", [statusId])).rows[0];
  await client.query(
    `INSERT INTO attendance_events (record_id, employee_id, attendance_date, record_revision, event_type, category, credit)
     VALUES ($1, $2, $3, $4, 'AMENDED', $5, $6) ON CONFLICT (record_id, record_revision) DO NOTHING`,
    [record.id, record.employee_id, record.attendance_date, rows[0].revision, status.category, status.credit],
  );
  await recordGovernanceAudit(client, {
    actorUserId: actor.id, targetEmployeeId: record.employee_id, action: "ATTENDANCE_AMENDED",
    metadata: { siteId: record.site_id, recordId: record.id, date: record.attendance_date, fromStatusId: record.status_id, toStatusId: statusId, reason, correctionRequestId },
  });
  return rows[0].revision;
}

// ── Employee self-service ────────────────────────────────────────────────
export async function requestCorrection(actor, body) {
  const input = parse(requestSchema, body);
  if (!actor.employeeId) throw new ForbiddenError("Your login isn't linked to an employee record.");
  return withTransaction(async (client) => {
    const record = await lockFinalizedRecord(client, "r.employee_id = $1 AND r.attendance_date = $2", [actor.employeeId, input.date]);
    if (!record || record.session_status !== "FINALIZED") throw new ValidationError("Only finalized attendance can be corrected. Ask your attendance lead if this day isn't recorded yet.");
    if (record.status_id === input.requestedStatusId) throw new ValidationError("That is already the recorded status.");
    const { policy } = await assertUsableStatus(client, record.site_id, input.requestedStatusId);
    if (isLocked(policy, record.attendance_date)) throw new ConflictError("This date is outside the correction window and is locked.");
    const { rows } = await client.query(
      `INSERT INTO attendance_correction_requests (record_id, employee_id, requested_by_user_id, current_status_id, requested_status_id, explanation, evidence_note)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [record.id, record.employee_id, actor.id, record.status_id, input.requestedStatusId, input.explanation, input.evidenceNote ?? null],
    ).catch((error) => {
      if (error.code === "23505") throw new ConflictError("You already have a pending correction for this date.");
      throw error;
    });
    await notifyCapability(client, "attendance.corrections.review", record.site_id, {
      eventType: "ATTENDANCE_CORRECTION_REQUESTED", entityType: "ATTENDANCE_CORRECTION", entityId: rows[0].id,
      payload: { date: input.date, employeeName: actor.fullName }, key: `attendance-correction:${rows[0].id}:requested`,
    });
    return { id: rows[0].id, status: "PENDING" };
  });
}

export async function withdrawCorrection(actor, id) {
  return withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM attendance_correction_requests WHERE id = $1 FOR UPDATE", [id]);
    const request = rows[0];
    if (!request || request.requested_by_user_id !== actor.id) throw new NotFoundError("Correction request not found.");
    if (request.status !== "PENDING") throw new ConflictError("This request has already been decided.");
    await client.query("UPDATE attendance_correction_requests SET status = 'WITHDRAWN', decided_at = CURRENT_TIMESTAMP WHERE id = $1", [id]);
    return { id, status: "WITHDRAWN" };
  });
}

// ── Review ───────────────────────────────────────────────────────────────
export async function listCorrections(actor, query) {
  const input = parse(listSchema, query);
  if (!actor.permissions.has("attendance.corrections.review") && !actor.permissions.has("attendance.audit.view")) throw new ForbiddenError();
  const siteId = hasCompanyWideAttendance(actor) ? (input.siteId ?? null) : actor.siteId;
  const { rows } = await pool.query(
    `SELECT c.id, c.status, c.explanation, c.evidence_note, c.review_remarks, c.created_at, c.decided_at,
            r.attendance_date, r.site_id, si.name AS site_name, e.id AS employee_id, e.employee_code, e.full_legal_name,
            cs.label AS current_status, rs.label AS requested_status, ru.full_name AS reviewed_by
       FROM attendance_correction_requests c
       JOIN attendance_records r ON r.id = c.record_id JOIN sites si ON si.id = r.site_id
       JOIN employees e ON e.id = c.employee_id
       LEFT JOIN attendance_statuses cs ON cs.id = c.current_status_id
       JOIN attendance_statuses rs ON rs.id = c.requested_status_id
       LEFT JOIN users ru ON ru.id = c.reviewed_by_user_id
      WHERE ($1::uuid IS NULL OR r.site_id = $1) AND ($2::text IS NULL OR c.status = $2)
      ORDER BY (c.status = 'PENDING') DESC, c.created_at DESC LIMIT 200`,
    [siteId, input.status ?? null],
  );
  return rows;
}

// Exactly one decision per request: the row lock plus the PENDING check
// make a concurrent second decision fail instead of applying twice.
export async function decideCorrection(actor, id, body) {
  const input = parse(decisionSchema, body);
  return withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM attendance_correction_requests WHERE id = $1 FOR UPDATE", [id]);
    const request = rows[0];
    if (!request) throw new NotFoundError("Correction request not found.");
    const record = await lockFinalizedRecord(client, "r.id = $1", [request.record_id]);
    assertActAtSite(actor, record.site_id, "attendance.corrections.review");
    if (request.requested_by_user_id === actor.id) throw new ForbiddenError("You can't decide your own correction request.");
    assertNotOwnRecord(actor, record.employee_id);
    if (request.status !== "PENDING") throw new ConflictError("This request has already been decided.");
    if (input.decision === "APPROVE") {
      const { policy } = await assertUsableStatus(client, record.site_id, request.requested_status_id);
      if (isLocked(policy, record.attendance_date)) throw new ConflictError("This date is outside the correction window and is locked.");
      if (record.status_id !== request.current_status_id) throw new ConflictError("The recorded status changed after this request was made. Reject it and ask for a new request.");
      await applyAmendment(client, actor, record, {
        statusId: request.requested_status_id, reason: `Correction request approved${input.remarks ? `: ${input.remarks}` : ""}`, correctionRequestId: id,
      });
    }
    const status = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";
    await client.query(
      "UPDATE attendance_correction_requests SET status = $2, reviewed_by_user_id = $3, review_remarks = $4, decided_at = CURRENT_TIMESTAMP WHERE id = $1",
      [id, status, actor.id, input.remarks ?? null],
    );
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, targetEmployeeId: record.employee_id, action: "ATTENDANCE_CORRECTION_DECIDED",
      metadata: { siteId: record.site_id, requestId: id, decision: status, date: record.attendance_date },
    });
    await notifyUsers(client, [request.requested_by_user_id], {
      eventType: status === "APPROVED" ? "ATTENDANCE_CORRECTION_APPROVED" : "ATTENDANCE_CORRECTION_REJECTED",
      entityType: "ATTENDANCE_CORRECTION", entityId: id, siteId: record.site_id,
      payload: { date: record.attendance_date, remarks: input.remarks ?? null }, key: `attendance-correction:${id}:decided`,
    });
    return { id, status };
  });
}

// Direct, reasoned amendment by authorized staff (never of your own record).
export async function amendRecord(actor, recordId, body) {
  const input = parse(amendSchema, body);
  return withTransaction(async (client) => {
    const record = await lockFinalizedRecord(client, "r.id = $1", [recordId]);
    if (!record) throw new NotFoundError("Attendance record not found.");
    assertActAtSite(actor, record.site_id, "attendance.correct");
    assertNotOwnRecord(actor, record.employee_id);
    if (record.session_status !== "FINALIZED") throw new ConflictError("Draft attendance is edited on the daily sheet.");
    if (record.revision !== input.revision) throw new ConflictError("This record changed since you opened it. Reload and try again.");
    const { policy } = await assertUsableStatus(client, record.site_id, input.statusId);
    if (isLocked(policy, record.attendance_date)) throw new ConflictError("This date is outside the correction window and is locked.");
    if (record.status_id === input.statusId && (input.remarks === undefined || input.remarks === record.remarks)) {
      throw new ValidationError("Nothing to change.");
    }
    const revision = await applyAmendment(client, actor, record, input);
    const owner = (await client.query("SELECT user_id FROM employees WHERE id = $1", [record.employee_id])).rows[0]?.user_id;
    await notifyUsers(client, [owner], {
      eventType: "ATTENDANCE_AMENDED", entityType: "ATTENDANCE_SESSION", entityId: record.session_id, siteId: record.site_id,
      payload: { date: record.attendance_date }, key: `attendance-amended:${record.id}:${revision}`,
    });
    return { id: record.id, revision };
  });
}

export async function recordHistory(actor, recordId) {
  if (!actor.permissions.has("attendance.audit.view") && !actor.permissions.has("attendance.correct")) throw new ForbiddenError();
  const { rows } = await pool.query("SELECT site_id FROM attendance_records WHERE id = $1", [recordId]);
  if (!rows[0]) throw new NotFoundError("Attendance record not found.");
  if (!hasCompanyWideAttendance(actor) && rows[0].site_id !== actor.siteId) throw new NotFoundError("Attendance record not found.");
  const history = await pool.query(
    `SELECT a.created_at, a.reason, fs.label AS from_status, ts.label AS to_status, a.from_remarks, a.to_remarks, u.full_name AS amended_by
       FROM attendance_amendments a LEFT JOIN attendance_statuses fs ON fs.id = a.from_status_id
       JOIN attendance_statuses ts ON ts.id = a.to_status_id JOIN users u ON u.id = a.amended_by_user_id
      WHERE a.record_id = $1 ORDER BY a.created_at`,
    [recordId],
  );
  return history.rows;
}
