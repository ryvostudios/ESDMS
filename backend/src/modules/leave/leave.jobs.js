import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { addDays } from "../../shared/entitlements/ledger.js";
import { remindExpiring } from "../../shared/entitlements/reminders.js";
import { logServerError } from "../../shared/logging/safe-logger.js";
import { effectiveStates } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { notifyCapability, notifyUsers } from "../../shared/notifications/notify.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";

// Leave reminders: leave entitlement expiry, upcoming approved absence (the
// day before) and expected return (HR, the day after the last day). Each is
// idempotent by key, so a missed or repeated run is caught up safely.
const unavailable = (s) => s === "DISABLED" || s === "MAINTENANCE";

export async function runLeaveReminders(today = currentDateInAppTimezone()) {
  const states = await restrictedStateRows();
  if (unavailable(effectiveStates(states, null).leave)) return { skipped: "leave unavailable" };
  const expiring = await remindExpiring("LEAVE", today);
  const { rows: [settings] } = await pool.query("SELECT upcoming_absence_reminders FROM entitlement_settings");
  let upcoming = 0;
  let returning = 0;
  if (settings?.upcoming_absence_reminders) {
    const { rows } = await pool.query(
      `SELECT r.id, r.kind, r.start_date, r.end_date, lt.name AS leave_type, e.user_id, e.primary_site_id
         FROM leave_requests r JOIN employees e ON e.id = r.employee_id LEFT JOIN leave_types lt ON lt.id = r.leave_type_id
        WHERE r.status = 'APPROVED' AND ((r.start_date BETWEEN $1 AND $2) OR (r.end_date BETWEEN $3 AND $4))`,
      [today, addDays(today, 1), addDays(today, -2), addDays(today, -1)]);
    await withTransaction(async (client) => {
      for (const r of rows) {
        if (unavailable(effectiveStates(states, r.primary_site_id).leave)) continue;
        const payload = { kind: r.kind, leaveType: r.leave_type, startDate: r.start_date, endDate: r.end_date };
        if (r.start_date >= today && r.start_date <= addDays(today, 1)) {
          upcoming += await notifyUsers(client, [r.user_id], { eventType: r.kind === "ROTATION" ? "ROTATION_UPCOMING" : "LEAVE_UPCOMING",
            entityType: "LEAVE_REQUEST", entityId: r.id, siteId: r.primary_site_id, key: `leave-upcoming:${r.id}`, payload });
        }
        if (r.end_date < today) {
          returning += await notifyCapability(client, "leave.review", r.primary_site_id, { eventType: "EMPLOYEE_EXPECTED_RETURN",
            entityType: "LEAVE_REQUEST", entityId: r.id, key: `leave-return:${r.id}`, payload: { ...payload, returnOn: addDays(r.end_date, 1) } });
        }
      }
    });
  }
  return { expiring, upcoming, returning };
}

export function startLeaveJobs(intervalMs = 60 * 60_000) {
  const run = () => runLeaveReminders().catch((error) => logServerError(error, undefined, { operation: "leave.reminders" }));
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
