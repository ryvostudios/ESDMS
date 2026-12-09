import pool from "../../config/database.js";

// Documented read interface for other modules (docs/v2/ATTENDANCE.md).
// Attendance uses this instead of querying Workforce's internal tables
// itself. Read-only; callers do their own authorization.

// Where an employee works on a calendar date: an ACTIVE temporary
// assignment covering the date wins; otherwise the latest effective-dated
// employment assignment on or before it.
const PLACEMENT = `
  LEFT JOIN LATERAL (
    SELECT ta.site_id, ta.department_id, true AS temporary
      FROM temporary_assignments ta
     WHERE ta.employee_id = e.id AND ta.status = 'ACTIVE' AND ta.start_date <= $2::date AND ta.end_date >= $2::date
     ORDER BY ta.start_date DESC, ta.created_at DESC LIMIT 1
  ) temp ON true
  LEFT JOIN LATERAL (
    SELECT ea.site_id, ea.department_id, ea.position_id
      FROM employment_assignments ea
     WHERE ea.employee_id = e.id AND ea.effective_date <= $2::date
     ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1
  ) assign ON true`;

// The date an employee left (resigned/terminated/inactive), from the
// employment history; NULL while active.
const SEPARATION = `
  LEFT JOIN LATERAL (
    SELECT (h.created_at AT TIME ZONE $3)::date AS separated_on
      FROM employee_business_history h
     WHERE h.employee_id = e.id AND h.event_type = 'STATUS_CHANGED' AND NOT h.is_removed
       AND h.summary->>'status' IN ('RESIGNED','TERMINATED','INACTIVE')
     ORDER BY h.created_at DESC LIMIT 1
  ) sep ON e.status <> 'ACTIVE'`;

// Employees placed at a site on a date and employed on that date.
export async function employeesPlacedAt(siteId, date, timezone, executor = pool) {
  const { rows } = await executor.query(
    `SELECT e.id AS employee_id, e.employee_code, e.full_legal_name, e.status, e.joining_date, sep.separated_on,
            COALESCE(temp.department_id, assign.department_id) AS department_id, d.name AS department_name,
            p.name AS position_name, COALESCE(temp.temporary, false) AS temporary_assignment,
            EXISTS (SELECT 1 FROM employee_profile_photos ph WHERE ph.employee_id = e.id) AS has_photo
       FROM employees e
       ${PLACEMENT}
       ${SEPARATION}
       LEFT JOIN departments d ON d.id = COALESCE(temp.department_id, assign.department_id)
       LEFT JOIN positions p ON p.id = assign.position_id
      WHERE COALESCE(temp.site_id, assign.site_id) = $1
        AND e.joining_date <= $2::date
        AND (e.status = 'ACTIVE' OR (sep.separated_on IS NOT NULL AND sep.separated_on > $2::date))
      ORDER BY e.full_legal_name, e.employee_code`,
    [siteId, date, timezone],
  );
  return rows;
}

// One employee's placement and employment state on a date (null if unknown).
export async function employeeOn(employeeId, date, timezone, executor = pool) {
  const { rows } = await executor.query(
    `SELECT e.id AS employee_id, e.employee_code, e.full_legal_name, e.status, e.joining_date, e.primary_site_id, e.user_id,
            sep.separated_on, COALESCE(temp.site_id, assign.site_id) AS site_id,
            COALESCE(temp.department_id, assign.department_id) AS department_id
       FROM employees e ${PLACEMENT} ${SEPARATION}
      WHERE e.id = $1`,
    [employeeId, date, timezone],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    ...row,
    employed: row.joining_date <= date && (row.status === "ACTIVE" || (row.separated_on !== null && row.separated_on > date)),
  };
}

// Active (employed on `date`) employees in a scope, with their placement on
// that date. siteId NULL = every site (callers enforce scope). One query.
export async function employeesInScope({ siteId = null, departmentId = null, employmentTypeId = null, employeeId = null, date }, timezone, executor = pool) {
  const { rows } = await executor.query(
    `SELECT e.id AS employee_id, e.employee_code, e.full_legal_name, e.user_id, e.primary_site_id,
            COALESCE(temp.site_id, assign.site_id) AS site_id, s.name AS site_name,
            COALESCE(temp.department_id, assign.department_id) AS department_id, d.name AS department_name,
            et.employment_type_id
       FROM employees e
       ${PLACEMENT}
       ${SEPARATION}
       LEFT JOIN LATERAL (SELECT ea.employment_type_id FROM employment_assignments ea WHERE ea.employee_id = e.id AND ea.effective_date <= $2::date
                           ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1) et ON true
       LEFT JOIN sites s ON s.id = COALESCE(temp.site_id, assign.site_id)
       LEFT JOIN departments d ON d.id = COALESCE(temp.department_id, assign.department_id)
      WHERE e.joining_date <= $2::date
        AND (e.status = 'ACTIVE' OR (sep.separated_on IS NOT NULL AND sep.separated_on > $2::date))
        AND ($1::uuid IS NULL OR COALESCE(temp.site_id, assign.site_id) = $1)
        AND ($4::uuid IS NULL OR COALESCE(temp.department_id, assign.department_id) = $4)
        AND ($5::uuid IS NULL OR et.employment_type_id = $5)
        AND ($6::uuid IS NULL OR e.id = $6)
      ORDER BY e.full_legal_name, e.employee_code`,
    [siteId, date, timezone, departmentId, employmentTypeId, employeeId],
  );
  return rows;
}
