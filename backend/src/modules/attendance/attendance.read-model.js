import pool from "../../config/database.js";

// Documented read interface for the Rotation module (Phase 4) and any other
// consumer (docs/v2/ATTENDANCE.md §Integration contract).
//
// 1. finalizedAttendance(): the current finalized facts for an employee and
//    date range — category and credit per day. Drafts are never included.
// 2. eventsAfter(): an append-only change feed, one event per finalized
//    record version (FINALIZED, then AMENDED…). Ordered by (created_at, id).
//    Consumers keep a cursor, re-read with a small overlap window (events
//    are written inside their transaction, so commit order can differ from
//    created_at slightly), and stay idempotent by (recordId, recordRevision).
//    The latest revision per record is the truth.

export async function finalizedAttendance(employeeId, from, to, executor = pool) {
  const { rows } = await executor.query(
    `SELECT r.id AS record_id, r.attendance_date, r.revision, st.category, st.credit::float AS credit, st.code AS status_code
       FROM attendance_records r
       JOIN attendance_sessions s ON s.id = r.session_id AND s.status = 'FINALIZED'
       JOIN attendance_statuses st ON st.id = r.status_id
      WHERE r.employee_id = $1 AND r.attendance_date BETWEEN $2::date AND $3::date
      ORDER BY r.attendance_date`,
    [employeeId, from, to],
  );
  return rows;
}

// Preserve PostgreSQL microseconds for paging; JavaScript Date truncates to milliseconds.
export async function eventsAfter(cursor = null, limit = 500, executor = pool) {
  const { rows } = await executor.query(
    `SELECT id, record_id, employee_id, attendance_date, record_revision, event_type, category, credit::float AS credit, created_at, created_at::text AS cursor_created_at
       FROM attendance_events
      WHERE $1::timestamptz IS NULL OR (created_at, id) > ($1::timestamptz, $2::uuid)
      ORDER BY created_at, id LIMIT $3`,
    [cursor?.createdAt ?? null, cursor?.id ?? "00000000-0000-0000-0000-000000000000", Math.min(limit, 5000)],
  );
  return rows;
}

// Recorded attendance for employees on one date: category and whether the
// sheet is finalized (drafts are reported as such, never as confirmed).
export async function attendanceOn(employeeIds, date, executor = pool) {
  if (!employeeIds.length) return [];
  const { rows } = await executor.query(
    `SELECT r.employee_id, st.category, s.status = 'FINALIZED' AS finalized
       FROM attendance_records r JOIN attendance_sessions s ON s.id = r.session_id
       LEFT JOIN attendance_statuses st ON st.id = r.status_id
      WHERE r.attendance_date = $2 AND r.employee_id = ANY($1::uuid[])`,
    [employeeIds, date]);
  return rows;
}

// Finalized categories for employees over a range (calendar, trends).
export async function finalizedBetween(employeeIds, from, to, executor = pool) {
  if (!employeeIds.length) return [];
  const { rows } = await executor.query(
    `SELECT r.employee_id, r.attendance_date, st.category
       FROM attendance_records r JOIN attendance_sessions s ON s.id = r.session_id AND s.status = 'FINALIZED'
       JOIN attendance_statuses st ON st.id = r.status_id
      WHERE r.employee_id = ANY($1::uuid[]) AND r.attendance_date BETWEEN $2::date AND $3::date`,
    [employeeIds, from, to]);
  return rows;
}

// Which of these employees take part in on-site attendance on `date`.
export { enrolledOn } from "./attendance.policy.js";
// Public holidays (company-wide plus the site's), from Attendance's calendar.
export { holidays } from "./attendance.policy.js";

// Daily sheet state for sites over a range, and missing finalized sheets
// (days with expected people and no finalized sheet), as Attendance's own
// overview defines them. Range is capped by the caller.
export async function submissionStatus(siteId, from, to, departmentId = null) {
  const { roster } = await import("./attendance-sheet.service.js");
  const { rows } = await pool.query("SELECT attendance_date, status FROM attendance_sessions WHERE site_id = $1 AND attendance_date BETWEEN $2 AND $3", [siteId, from, to]);
  const state = new Map(rows.map((r) => [r.attendance_date, r.status]));
  const days = [];
  for (let d = from; d <= to; d = addDaysUtc(d, 1)) {
    const expected = (await roster(siteId, d, departmentId)).length;
    if (expected) days.push({ date: d, expected, state: state.get(d) === "FINALIZED" ? "finalized" : state.get(d) === "DRAFT" ? "draft" : "not started" });
  }
  return days;
}

export async function pendingCorrections(siteId = null, departmentId = null, executor = pool) {
  const { rows } = await executor.query(
    `SELECT count(*)::int AS n FROM attendance_correction_requests c JOIN attendance_records r ON r.id = c.record_id
      WHERE c.status = 'PENDING' AND ($1::uuid IS NULL OR r.site_id = $1) AND ($2::uuid IS NULL OR r.department_id = $2)`,
    [siteId, departmentId]);
  return rows[0].n;
}

function addDaysUtc(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
