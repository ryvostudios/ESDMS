import pool from "../../config/database.js";
import { employeeSiteFilter } from "../workforce/workforce.authorization.js";

// Attention counters (shared/dashboard/attention.js).
export const counters = [
  { id: "rotation.reconciliation", module: "rotation", label: "Rotation balances needing reconciliation", to: "/workforce/rotation",
    permissions: ["rotation.adjust"],
    count: async (actor) => (await pool.query(
      `SELECT count(DISTINCT l.employee_id)::int AS n FROM entitlement_lots l JOIN employees e ON e.id = l.employee_id
        WHERE l.module = 'ROTATION' AND l.needs_reconciliation AND l.reconciliation_resolved_at IS NULL AND ($1::uuid IS NULL OR e.primary_site_id = $1)`,
      [employeeSiteFilter(actor)])).rows[0].n },
];
