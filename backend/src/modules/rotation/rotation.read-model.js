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

// Rotation picture per employee (counts and dates only): setup state,
// available/reserved balance, soonest expiry, progress snapshot from the
// last accrual run, open reconciliation flags and legacy entries, and the
// unused days expiring by `expiringUntil`.
export async function rotationSummary(employeeIds, today, expiringUntil, executor = pool) {
  if (!employeeIds.length) return [];
  const { rows } = await executor.query(
    `SELECT e AS employee_id, re.id IS NOT NULL AS enrolled, re.opening_confirmed_at IS NOT NULL AS confirmed,
            re.progress_units, re.progress_as_of, v.required_units, p.name AS policy_name, p.approaching_percent,
            COALESCE(b.available, 0)::int AS available_units, COALESCE(b.reserved, 0)::int AS reserved_units,
            b.next_expiry, COALESCE(b.expiring_units, 0)::int AS expiring_units, COALESCE(b.flags, 0)::int AS flags,
            (SELECT count(*)::int FROM employee_rotation_ledger g WHERE g.employee_id = e) AS legacy_entries
       FROM unnest($1::uuid[]) e
       LEFT JOIN rotation_enrollments re ON re.employee_id = e AND re.ended_on IS NULL
       LEFT JOIN rotation_policies p ON p.id = re.policy_id
       LEFT JOIN LATERAL (SELECT required_units FROM rotation_policy_versions WHERE policy_id = re.policy_id AND effective_from <= $2
                           ORDER BY effective_from DESC LIMIT 1) v ON true
       LEFT JOIN LATERAL (
         SELECT sum(x.remaining) FILTER (WHERE x.earned_on <= $2 AND (x.expires_on IS NULL OR x.expires_on > $2)) AS available,
                sum(x.reserved) AS reserved,
                min(x.expires_on) FILTER (WHERE x.expires_on > $2 AND x.remaining > 0) AS next_expiry,
                count(*) FILTER (WHERE x.needs_reconciliation AND x.reconciliation_resolved_at IS NULL) AS flags,
                sum(x.remaining) FILTER (WHERE x.expires_on > $2 AND x.expires_on <= $3) AS expiring_units
           FROM (SELECT l.*, l.amount_units - COALESCE(a.active, 0) AS remaining, COALESCE(a.future, 0) AS reserved
                   FROM entitlement_lots l
                   LEFT JOIN LATERAL (SELECT sum(amount_units) AS active, sum(amount_units) FILTER (WHERE absence_date >= $2) AS future
                                        FROM entitlement_allocations WHERE lot_id = l.id AND state = 'ACTIVE') a ON true
                  WHERE l.employee_id = e AND l.module = 'ROTATION' AND l.reversed_at IS NULL) x) b ON true`,
    [employeeIds, today, expiringUntil]);
  return rows.map((r) => ({
    ...r,
    approaching_eligibility: r.enrolled && r.confirmed && r.required_units > 0 && r.progress_units !== null
      && Math.max(0, r.required_units - r.progress_units) * 100 <= r.required_units * r.approaching_percent,
    setup: !r.enrolled ? "NOT_ENROLLED" : r.confirmed ? "ACTIVE" : "OPENING_PENDING",
    remaining_to_next_units: r.required_units !== null && r.progress_units !== null ? Math.max(0, r.required_units - r.progress_units) : null,
  }));
}
