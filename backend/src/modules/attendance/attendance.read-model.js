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

export async function eventsAfter(cursor = null, limit = 500, executor = pool) {
  const { rows } = await executor.query(
    `SELECT id, record_id, employee_id, attendance_date, record_revision, event_type, category, credit::float AS credit, created_at
       FROM attendance_events
      WHERE $1::timestamptz IS NULL OR (created_at, id) > ($1::timestamptz, $2::uuid)
      ORDER BY created_at, id LIMIT $3`,
    [cursor?.createdAt ?? null, cursor?.id ?? "00000000-0000-0000-0000-000000000000", Math.min(limit, 5000)],
  );
  return rows;
}
