import pool from "../../config/database.js";

// Documented read interface (docs/v2/ATTENDANCE.md): APPROVED leave covering
// dates, for attendance rosters and calendars. Returns plain facts; the
// caller decides how to show them. Callers must not use this when the Leave
// module is disabled (they show "leave information unavailable" instead).
export async function approvedLeave(employeeIds, from, to, executor = pool) {
  if (!employeeIds.length) return [];
  const { rows } = await executor.query(
    `SELECT lr.employee_id, lr.start_date, lr.end_date, lr.leave_type_id, lt.name AS leave_type_name
       FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE lr.status = 'APPROVED' AND lr.employee_id = ANY($1::uuid[])
        AND lr.start_date <= $3::date AND lr.end_date >= $2::date`,
    [employeeIds, from, to],
  );
  return rows;
}
