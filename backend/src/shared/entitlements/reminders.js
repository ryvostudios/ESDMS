import pool from "../../config/database.js";
import { withTransaction } from "../db/with-transaction.js";
import { notifyUsers } from "../notifications/notify.js";
import { addDays } from "./ledger.js";

// Expiry reminders (docs/v2/ENTITLEMENTS.md §10). For each lot with unused
// days, the nearest configured threshold it has reached (e.g. 30, 7, 1 days
// before expiry) is sent once — the outbox idempotency key records it, so
// retries, restarts and missed runs never duplicate a reminder. This is
// in-process logic; durable schedules: shared/jobs/scheduler.js (Phase 8).
export async function remindExpiring(module, today) {
  const { rows: [settings] } = await pool.query("SELECT expiry_reminder_days FROM entitlement_settings");
  const thresholds = [...(settings?.expiry_reminder_days ?? [])].sort((a, b) => a - b);
  if (!thresholds.length) return 0;
  const { rows } = await pool.query(
    `SELECT l.id, l.expires_on, l.module, lt.name AS leave_type, e.user_id, e.primary_site_id,
            l.amount_units - COALESCE((SELECT sum(amount_units) FROM entitlement_allocations a WHERE a.lot_id = l.id AND a.state = 'ACTIVE'), 0) AS remaining
       FROM entitlement_lots l JOIN employees e ON e.id = l.employee_id LEFT JOIN leave_types lt ON lt.id = l.leave_type_id
      WHERE l.module = $1 AND l.reversed_at IS NULL AND e.user_id IS NOT NULL AND e.status = 'ACTIVE'
        AND l.expires_on > $2 AND l.expires_on <= $3`,
    [module, today, addDays(today, thresholds.at(-1))]);
  let sent = 0;
  await withTransaction(async (client) => {
    for (const lot of rows) {
      if (lot.remaining <= 0) continue;
      const daysLeft = (Date.parse(`${lot.expires_on}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
      const threshold = thresholds.find((t) => daysLeft <= t);
      sent += await notifyUsers(client, [lot.user_id], {
        eventType: "ENTITLEMENT_EXPIRING", entityType: module === "ROTATION" ? "ROTATION_ENTITLEMENT" : "LEAVE_ENTITLEMENT", entityId: lot.id,
        siteId: lot.primary_site_id, key: `expiry:${lot.id}:${threshold}`,
        payload: { module, leaveType: lot.leave_type, days: lot.remaining / 100, expiresOn: lot.expires_on, threshold },
      });
    }
  });
  return sent;
}
