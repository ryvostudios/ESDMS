import pool from "../../config/database.js";

// Documented read interface for other modules (docs/v2/ENTITLEMENTS.md §2).
// Leave uses it to decide whether a rotation request can be charged against
// the employee's rotation entitlement; it never reads Rotation's tables.
// NOT_ENROLLED | OPENING_PENDING | ACTIVE
export async function rotationSetup(employeeId, executor = pool) {
  const { rows } = await executor.query(
    "SELECT opening_confirmed_at FROM rotation_enrollments WHERE employee_id = $1 AND ended_on IS NULL", [employeeId]);
  if (!rows.length) return "NOT_ENROLLED";
  return rows[0].opening_confirmed_at ? "ACTIVE" : "OPENING_PENDING";
}
