import pool from "../../config/database.js";

// Documented read interface (docs/v2/ATTENDANCE.md, docs/v2/ENTITLEMENTS.md):
// approved absence (leave and rotation) covering dates, for attendance
// rosters and calendars. A request whose cancellation is still pending stays
// approved until HR decides. Plain facts; the caller decides how to show
// them. Callers must not use this when the Leave module is disabled (they
// show "leave information unavailable" instead).
export async function approvedLeave(employeeIds, from, to, executor = pool) {
  if (!employeeIds.length) return [];
  const { rows } = await executor.query(
    `SELECT lr.employee_id, lr.start_date, lr.end_date, lr.kind, lr.leave_type_id,
            CASE WHEN lr.kind = 'ROTATION' THEN 'Rotation' ELSE lt.name END AS leave_type_name
       FROM leave_requests lr LEFT JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.status IN ('APPROVED','CANCELLATION_REQUESTED') AND lr.employee_id = ANY($1::uuid[])
        AND lr.start_date <= $3::date AND lr.end_date >= $2::date`,
    [employeeIds, from, to],
  );
  return rows;
}

// Pending (not yet decided) requests overlapping a range — calendar use only
// for callers allowed to see pending leave. Never returns reasons.
export async function pendingAbsence(employeeIds, from, to, executor = pool) {
  if (!employeeIds.length) return [];
  const { rows } = await executor.query(
    `SELECT lr.id, lr.employee_id, lr.start_date, lr.end_date, lr.kind, lr.status,
            CASE WHEN lr.kind = 'ROTATION' THEN 'Rotation' ELSE lt.name END AS leave_type_name
       FROM leave_requests lr LEFT JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.status IN ('SUBMITTED','INFO_REQUESTED') AND lr.employee_id = ANY($1::uuid[])
        AND lr.start_date <= $3::date AND lr.end_date >= $2::date`,
    [employeeIds, from, to]);
  return rows;
}

// Request workload for a set of employees (counts only).
export async function requestCounts(employeeIds, executor = pool) {
  const { rows: [r] } = await executor.query(
    `SELECT count(*) FILTER (WHERE status = 'SUBMITTED' AND review_stage = 'HR')::int AS awaiting_hr,
            count(*) FILTER (WHERE status = 'SUBMITTED' AND review_stage = 'UM')::int AS with_um,
            count(*) FILTER (WHERE status = 'INFO_REQUESTED')::int AS awaiting_employee,
            count(*) FILTER (WHERE status = 'CANCELLATION_REQUESTED')::int AS cancellation_requested,
            count(*) FILTER (WHERE status = 'SUBMITTED' AND kind = 'LEAVE')::int AS pending_leave,
            count(*) FILTER (WHERE status = 'SUBMITTED' AND kind = 'ROTATION')::int AS pending_rotation
       FROM leave_requests WHERE employee_id = ANY($1::uuid[])`,
    [employeeIds]);
  return r;
}

// Leave entitlement with unused days expiring within the window.
export async function expiringLeave(employeeIds, today, until, executor = pool) {
  if (!employeeIds.length) return [];
  const { rows } = await executor.query(
    `SELECT l.employee_id, lt.name AS leave_type_name, l.expires_on,
            l.amount_units - COALESCE((SELECT sum(amount_units) FROM entitlement_allocations a WHERE a.lot_id = l.id AND a.state = 'ACTIVE'), 0) AS remaining_units
       FROM entitlement_lots l JOIN leave_types lt ON lt.id = l.leave_type_id
      WHERE l.module = 'LEAVE' AND l.reversed_at IS NULL AND l.employee_id = ANY($1::uuid[]) AND l.expires_on > $2 AND l.expires_on <= $3`,
    [employeeIds, today, until]);
  return rows.filter((r) => r.remaining_units > 0);
}

// Which employees hold any allocation for limited-balance categories whose
// rules are in force (setup exceptions). Returns employee ids with none.
export async function withoutLeaveAllocation(employeeIds, today, executor = pool) {
  if (!employeeIds.length) return { metered: 0, missing: [] };
  const { rows: types } = await executor.query(
    `SELECT DISTINCT ON (leave_type_id) leave_type_id, metered FROM leave_type_versions v JOIN leave_types t ON t.id = v.leave_type_id AND t.is_active
      WHERE v.effective_from <= $1 ORDER BY leave_type_id, effective_from DESC`, [today]);
  const metered = types.filter((t) => t.metered).map((t) => t.leave_type_id);
  if (!metered.length) return { metered: 0, missing: [] };
  const { rows } = await executor.query(
    `SELECT e AS employee_id FROM unnest($1::uuid[]) e
      WHERE NOT EXISTS (SELECT 1 FROM entitlement_lots l WHERE l.employee_id = e AND l.module = 'LEAVE' AND l.leave_type_id = ANY($2::uuid[]) AND l.reversed_at IS NULL
                          AND (l.expires_on IS NULL OR l.expires_on > $3))`,
    [employeeIds, metered, today]);
  return { metered: metered.length, missing: rows.map((r) => r.employee_id) };
}
