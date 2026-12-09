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
