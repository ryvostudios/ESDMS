import { VERIFIED_FULL_POINT_SQL } from "./recovery-point.js";
import pool from "../../config/database.js";
import { notifyCapability } from "../../shared/notifications/notify.js";

// Backup jobs for the scheduler. They only ENQUEUE work for the backup
// worker (never generate backups in the API process). The schedule slot is
// the idempotency key, so duplicate or overlapping ticks enqueue once.
export function enqueue(kind) {
  return async ({ slot, trigger = "SCHEDULE" }) => {
    const key = `schedule:${kind}:${slot ?? new Date().toISOString().slice(0, 16)}`;
    const { rows } = await pool.query(
      `INSERT INTO backup_runs (kind, trigger, idempotency_key) VALUES ($1, $2, $3) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [kind, trigger === "SCHEDULE" ? "SCHEDULE" : "MANUAL", key]);
    return { enqueued: rows.length, kind };
  };
}

// No verified full backup within 8 days → IT and recovery staff are told.
export async function overdueCheck({ today }) {
  const { rows: [r] } = await pool.query(
    `SELECT max(verified_at) AS last FROM backup_runs WHERE ${VERIFIED_FULL_POINT_SQL}`);
  const overdue = !r.last || Date.now() - new Date(r.last).getTime() > 8 * 86_400_000;
  if (!overdue) return { overdue: false };
  const client = await pool.connect();
  try {
    const { rows: sites } = await client.query("SELECT DISTINCT site_id FROM users WHERE is_active");
    for (const { site_id: siteId } of sites) {
      await notifyCapability(client, "backup.view", siteId, { eventType: "BACKUP_OVERDUE", entityType: "BACKUP_RUN", entityId: "00000000-0000-0000-0000-000000000000",
        payload: { lastVerified: r.last ? new Date(r.last).toISOString().slice(0, 10) : null }, key: `backup-overdue:${today}` });
    }
  } finally { client.release(); }
  return { overdue: true };
}
