import { z } from "zod";
import pool from "../../config/database.js";
import config from "../../config/env.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { effectiveStates } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { employeesPlacedAt } from "../workforce/workforce.read-model.js";
import { approvedLeave } from "../leave/leave.read-model.js";
import { assertActAtSite, readScope } from "./attendance.authorization.js";
import { DATE, effectivePolicy, enrolledOn, holidays, isLocked, listStatuses, parse, today } from "./attendance.policy.js";
import { notifyCapability } from "../../shared/notifications/notify.js";

// The daily attendance sheet for one site and one local calendar date
// (docs/v2/ATTENDANCE.md §Daily sheet).

export const sheetQuerySchema = z.object({ siteId: z.string().uuid(), date: DATE }).strict();
export const saveSchema = z.object({
  siteId: z.string().uuid(),
  date: DATE,
  baseRevision: z.number().int().min(0),
  entries: z.array(z.object({
    employeeId: z.string().uuid(),
    statusId: z.string().uuid().nullable(),
    remarks: z.string().trim().max(300).nullable().optional(),
  }).strict()).min(1).max(1000),
}).strict();
export const finalizeSchema = z.object({ siteId: z.string().uuid(), date: DATE, revision: z.number().int().min(1) }).strict();
export const reopenSchema = z.object({ siteId: z.string().uuid(), date: DATE, revision: z.number().int().min(1), reason: z.string().trim().min(5).max(500) }).strict();

async function leaveAvailable(siteId) {
  const state = effectiveStates(await restrictedStateRows(), siteId).leave;
  return state === "ENABLED" || state === "READ_ONLY";
}

// Everyone expected on this sheet: placed at the site, employed and enrolled
// on that date. Optionally limited to one department.
export async function roster(siteId, date, departmentId = null, executor = pool) {
  const placed = await employeesPlacedAt(siteId, date, config.appTimezone, executor);
  const enrolled = await enrolledOn(placed.map((row) => row.employee_id), date, executor);
  return placed.filter((row) => enrolled.has(row.employee_id) && (!departmentId || row.department_id === departmentId));
}

const SESSION_COLUMNS = "id, site_id, attendance_date, status, revision, finalized_at, finalized_by_user_id";

export async function getSheet(actor, query) {
  const { siteId, date } = parse(sheetQuerySchema, query);
  const scope = readScope(actor, siteId);
  const [expected, session, policy, statuses, holiday, withLeave] = await Promise.all([
    roster(siteId, date, scope.departmentId),
    pool.query(`SELECT ${SESSION_COLUMNS} FROM attendance_sessions WHERE site_id = $1 AND attendance_date = $2`, [siteId, date]).then((r) => r.rows[0] ?? null),
    effectivePolicy(siteId),
    listStatuses(),
    holidays(siteId, date, date),
    leaveAvailable(siteId),
  ]);
  const ids = expected.map((row) => row.employee_id);

  // Records on this date: this site's (incl. people no longer expected) and,
  // for expected people, any recorded at another site (transfer day).
  const records = (await pool.query(
    `SELECT r.id, r.employee_id, r.site_id, s.name AS site_name, r.status_id, r.remarks, r.revision, r.session_id, r.department_id,
            e.employee_code, e.full_legal_name
       FROM attendance_records r JOIN sites s ON s.id = r.site_id JOIN employees e ON e.id = r.employee_id
      WHERE r.attendance_date = $2 AND (r.site_id = $1 OR r.employee_id = ANY($3::uuid[]))
        AND ($4::uuid IS NULL OR r.department_id = $4)`,
    [siteId, date, ids, scope.departmentId],
  )).rows;
  const leave = withLeave ? await approvedLeave(ids, date, date) : [];
  const statusById = new Map(statuses.map((s) => [s.id, s]));
  const leaveBy = new Map(leave.map((row) => [row.employee_id, row]));
  const here = new Map(records.filter((r) => r.site_id === siteId).map((r) => [r.employee_id, r]));
  const elsewhere = new Map(records.filter((r) => r.site_id !== siteId).map((r) => [r.employee_id, r]));

  const rows = expected.map((employee) => {
    const record = here.get(employee.employee_id) ?? null;
    const status = record?.status_id ? statusById.get(record.status_id) : null;
    const planned = leaveBy.get(employee.employee_id);
    const flags = [];
    if (planned && status && (status.category === "PRESENT" || status.category === "HALF_DAY")) flags.push("SCHEDULED_LEAVE_MARKED_PRESENT");
    if (elsewhere.has(employee.employee_id)) flags.push("RECORDED_AT_ANOTHER_SITE");
    if (holiday.length && status?.category === "ABSENT") flags.push("ABSENT_ON_PUBLIC_HOLIDAY");
    return {
      employeeId: employee.employee_id, employeeCode: employee.employee_code, name: employee.full_legal_name,
      departmentId: employee.department_id, departmentName: employee.department_name, positionName: employee.position_name,
      hasPhoto: employee.has_photo, temporaryAssignment: employee.temporary_assignment,
      record: record ? { id: record.id, statusId: record.status_id, remarks: record.remarks, revision: record.revision } : null,
      category: status?.category ?? "UNMARKED",
      plannedLeave: planned ? { leaveTypeName: planned.leave_type_name, from: planned.start_date, to: planned.end_date } : null,
      recordedElsewhere: elsewhere.get(employee.employee_id)?.site_name ?? null,
      flags,
    };
  });
  // Records on this sheet for people who are no longer expected (eligibility
  // ended, transferred, separated) stay visible and flagged, never dropped.
  for (const record of here.values()) {
    if (rows.some((row) => row.employeeId === record.employee_id)) continue;
    const status = record.status_id ? statusById.get(record.status_id) : null;
    rows.push({
      employeeId: record.employee_id, employeeCode: record.employee_code, name: record.full_legal_name,
      departmentId: record.department_id, departmentName: null, positionName: null, hasPhoto: false, temporaryAssignment: false,
      record: { id: record.id, statusId: record.status_id, remarks: record.remarks, revision: record.revision },
      category: status?.category ?? "UNMARKED", plannedLeave: null, recordedElsewhere: null, flags: ["NOT_EXPECTED_ON_THIS_SHEET"],
    });
  }

  const counts = {};
  for (const row of rows) counts[row.category] = (counts[row.category] ?? 0) + 1;
  const marked = rows.filter((row) => row.category !== "UNMARKED").length;
  return {
    siteId, date, departmentScope: scope.departmentId, session, policy,
    locked: session?.status === "FINALIZED" && isLocked(policy, date),
    holiday: holiday[0] ?? null,
    leaveInformation: withLeave ? "available" : "unavailable",
    statuses: statuses.filter((s) => s.is_active && (s.category !== "HALF_DAY" || policy.halfDayEnabled)),
    allStatuses: statuses,
    rows, counts, total: rows.length, marked,
    permissions: {
      mark: actor.permissions.has("attendance.mark") && (actor.role === "CEO" || siteId === actor.siteId),
      finalize: actor.permissions.has("attendance.finalize") && (actor.role === "CEO" || siteId === actor.siteId),
      correct: actor.permissions.has("attendance.correct") && (actor.role === "CEO" || siteId === actor.siteId),
    },
  };
}

// Returns the locked session; `created` is true when this call created it
// (a client that saw no sheet yet sends base revision 0).
async function lockSession(client, siteId, date, actor, create) {
  let created = false;
  if (create) {
    const inserted = await client.query(
      "INSERT INTO attendance_sessions (site_id, attendance_date, created_by_user_id) VALUES ($1, $2, $3) ON CONFLICT (site_id, attendance_date) DO NOTHING RETURNING id",
      [siteId, date, actor.id],
    );
    created = inserted.rowCount === 1;
  }
  const { rows } = await client.query(`SELECT ${SESSION_COLUMNS} FROM attendance_sessions WHERE site_id = $1 AND attendance_date = $2 FOR UPDATE`, [siteId, date]);
  return rows[0] ? { ...rows[0], created } : null;
}

// Save a draft. Safe to retry: a replay whose values already match the
// stored sheet succeeds even though the client's base revision is now stale.
export async function saveDraft(actor, body) {
  const input = parse(saveSchema, body);
  assertActAtSite(actor, input.siteId, "attendance.mark");
  if (input.date > today()) throw new ValidationError("Attendance can't be recorded for a future date.");
  return withTransaction(async (client) => {
    const session = await lockSession(client, input.siteId, input.date, actor, true);
    if (session.status === "FINALIZED") throw new ConflictError("This day's attendance is already finalized. Use a correction instead.");
    const expected = new Map((await roster(input.siteId, input.date, null, client)).map((row) => [row.employee_id, row]));
    const policy = await effectivePolicy(input.siteId, client);
    const statuses = new Map((await listStatuses(client)).map((s) => [s.id, s]));
    const existing = new Map((await client.query(
      "SELECT employee_id, status_id, remarks FROM attendance_records WHERE session_id = $1", [session.id],
    )).rows.map((row) => [row.employee_id, row]));

    const changes = [];
    for (const entry of input.entries) {
      if (!expected.has(entry.employeeId)) throw new ValidationError("An entry is for someone who isn't on this attendance sheet.");
      const remarks = entry.remarks ? entry.remarks : null;
      const current = existing.get(entry.employeeId);
      if (current && current.status_id === entry.statusId && (current.remarks ?? null) === remarks) continue;
      if (entry.statusId) {
        const status = statuses.get(entry.statusId);
        if (!status || !status.is_active) throw new ValidationError("Choose an active attendance status.");
        if (status.category === "HALF_DAY" && !policy.halfDayEnabled) throw new ValidationError("Half-day attendance isn't enabled for this site.");
      }
      changes.push({ ...entry, remarks });
    }
    const base = session.created ? 0 : session.revision;
    if (input.baseRevision !== base && changes.length) {
      throw new ConflictError("Someone else saved this attendance sheet. Reload to see their changes.");
    }
    for (const change of changes) {
      const employee = expected.get(change.employeeId);
      const { rowCount } = await client.query(
        `INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id, department_id, status_id, remarks, marked_by_user_id, marked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
         ON CONFLICT (employee_id, attendance_date) DO UPDATE SET status_id = EXCLUDED.status_id, remarks = EXCLUDED.remarks,
           marked_by_user_id = EXCLUDED.marked_by_user_id, marked_at = CURRENT_TIMESTAMP, revision = attendance_records.revision + 1
         WHERE attendance_records.session_id = EXCLUDED.session_id`,
        [session.id, change.employeeId, input.date, input.siteId, employee.department_id, change.statusId, change.remarks, actor.id],
      );
      if (!rowCount) throw new ConflictError(`${employee.full_legal_name} already has attendance recorded at another site on this date.`);
    }
    let revision = session.revision;
    if (changes.length) {
      revision = (await client.query(
        "UPDATE attendance_sessions SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING revision", [session.id],
      )).rows[0].revision;
    }
    return { sessionId: session.id, revision, changed: changes.length };
  });
}

// Finalize: every expected employee must be marked (nothing is ever marked
// automatically). A retry of the same finalization succeeds idempotently.
export async function finalize(actor, body) {
  const input = parse(finalizeSchema, body);
  assertActAtSite(actor, input.siteId, "attendance.finalize");
  return withTransaction(async (client) => {
    const session = await lockSession(client, input.siteId, input.date, actor, false);
    if (!session) throw new NotFoundError("There is no attendance sheet to finalize for this day.");
    if (session.status === "FINALIZED") {
      if (session.revision === input.revision) return { sessionId: session.id, status: "FINALIZED", alreadyFinalized: true };
      throw new ConflictError("This day's attendance has already been finalized.");
    }
    if (session.revision !== input.revision) throw new ConflictError("The sheet changed since you reviewed it. Reload and review again.");
    const expected = await roster(input.siteId, input.date, null, client);
    const { rows: records } = await client.query(
      `SELECT r.id, r.employee_id, r.revision, r.status_id, s.category, s.credit
         FROM attendance_records r LEFT JOIN attendance_statuses s ON s.id = r.status_id WHERE r.session_id = $1`,
      [session.id],
    );
    const markedIds = new Set(records.filter((r) => r.status_id).map((r) => r.employee_id));
    const unmarked = expected.filter((row) => !markedIds.has(row.employee_id));
    if (unmarked.length || records.some((r) => !r.status_id)) {
      throw new ConflictError(`${unmarked.length || records.filter((r) => !r.status_id).length} employee(s) are still unmarked. Mark everyone before finalizing.`, {
        unmarked: unmarked.map((row) => ({ employeeId: row.employee_id, name: row.full_legal_name })),
      });
    }
    await client.query(
      "UPDATE attendance_sessions SET status = 'FINALIZED', finalized_at = CURRENT_TIMESTAMP, finalized_by_user_id = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [session.id, actor.id],
    );
    // V2.1: after a reopen, a record's current revision may already have an
    // event (FINALIZED or REOPENED). Bump it so re-finalizing is announced to
    // consumers (rotation accrual) instead of being swallowed by ON CONFLICT.
    const { rows: bumped } = await client.query(
      `UPDATE attendance_records r SET revision = r.revision + 1
        WHERE r.session_id = $1 AND EXISTS (SELECT 1 FROM attendance_events e WHERE e.record_id = r.id AND e.record_revision = r.revision)
        RETURNING r.id, r.revision`, [session.id]);
    const revisionOf = new Map(bumped.map((row) => [row.id, row.revision]));
    for (const record of records) record.revision = revisionOf.get(record.id) ?? record.revision;
    for (const record of records) {
      await client.query(
        `INSERT INTO attendance_events (record_id, employee_id, attendance_date, record_revision, event_type, category, credit)
         VALUES ($1, $2, $3, $4, 'FINALIZED', $5, $6) ON CONFLICT (record_id, record_revision) DO NOTHING`,
        [record.id, record.employee_id, input.date, record.revision, record.category, record.credit],
      );
    }
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, action: "ATTENDANCE_FINALIZED",
      metadata: { siteId: input.siteId, date: input.date, sessionId: session.id, records: records.length },
    });
    const policy = await effectivePolicy(input.siteId, client);
    if (policy.notifyOnFinalize) {
      await notifyCapability(client, "attendance.corrections.review", input.siteId, {
        eventType: "ATTENDANCE_FINALIZED", entityType: "ATTENDANCE_SESSION", entityId: session.id,
        payload: { date: input.date, records: records.length }, key: `attendance-finalized:${session.id}`,
      });
    }
    return { sessionId: session.id, status: "FINALIZED", records: records.length };
  });
}

// V2.1 Phase D: reopen a finalized day for correction (attendance.reopen).
// The day returns to draft, every record announces REOPENED (so rotation
// accrual stops counting it until it is finalized again), and the reason and
// person are audited. Amendments and events stay as historical evidence.
export async function reopen(actor, body) {
  const input = parse(reopenSchema, body);
  assertActAtSite(actor, input.siteId, "attendance.reopen");
  return withTransaction(async (client) => {
    const session = await lockSession(client, input.siteId, input.date, actor, false);
    if (!session) throw new NotFoundError("There is no attendance sheet for this day.");
    if (session.status !== "FINALIZED") throw new ConflictError("This day is not finalized.");
    if (session.revision !== input.revision) throw new ConflictError("The sheet changed since you reviewed it. Reload and try again.");
    await client.query(
      `UPDATE attendance_sessions SET status = 'DRAFT', finalized_at = NULL, finalized_by_user_id = NULL, revision = revision + 1,
              updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [session.id]);
    const { rows: records } = await client.query(
      `UPDATE attendance_records SET revision = revision + 1 WHERE session_id = $1
        RETURNING id, employee_id, revision`, [session.id]);
    for (const record of records) {
      await client.query(
        `INSERT INTO attendance_events (record_id, employee_id, attendance_date, record_revision, event_type)
         VALUES ($1, $2, $3, $4, 'REOPENED')`, [record.id, record.employee_id, input.date, record.revision]);
    }
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, action: "ATTENDANCE_REOPENED",
      metadata: { siteId: input.siteId, date: input.date, sessionId: session.id, records: records.length, reason: input.reason },
    });
    return { sessionId: session.id, status: "DRAFT", revision: session.revision + 1, records: records.length };
  });
}
