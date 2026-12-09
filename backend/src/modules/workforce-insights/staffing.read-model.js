import pool from "../../config/database.js";

// Documented read interface: advisory minimum staffing for a site (department
// NULL = whole site). Leave uses it to warn reviewers; nothing is enforced.
export async function thresholdsFor(siteId, executor = pool) {
  const { rows } = await executor.query(
    "SELECT id, site_id, department_id, min_available, revision FROM staffing_thresholds WHERE site_id = $1 AND is_active", [siteId]);
  return rows;
}
