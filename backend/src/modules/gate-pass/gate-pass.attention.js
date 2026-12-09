import pool from "../../config/database.js";

// Attention counters (shared/dashboard/attention.js). Site-scoped like every
// Gate Pass action.
export const counters = [
  { id: "gate_pass.approvals", module: "gate_pass", label: "Gate passes awaiting approval", to: "/approvals",
    permissions: ["gate_pass.approve"],
    count: async (actor) => (await pool.query("SELECT count(*)::int AS n FROM gate_passes WHERE status = 'PENDING_APPROVAL' AND site_id = $1", [actor.siteId])).rows[0].n },
];
