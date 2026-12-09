import pool from "../../config/database.js";
import { logServerError } from "../../shared/logging/safe-logger.js";
import { effectiveStates } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { addDays, effectivePolicy, today } from "./attendance.policy.js";
import { roster } from "./attendance-sheet.service.js";
import { notifyCapability } from "../../shared/notifications/notify.js";

// Missing-sheet reminders (opt-in per site via attendance policy). For
// YESTERDAY's company date: a site with enrolled employees and no finalized
// sheet gets one reminder per attendance marker — idempotent by
// site+date+user, so re-running is harmless and nobody is flooded.
// Skipped while Attendance is unavailable at that site.
export async function remindMissingSubmissions(date = addDays(today(), -1)) {
  const states = await restrictedStateRows();
  const { rows: sites } = await pool.query("SELECT id FROM sites WHERE is_active");
  let reminded = 0;
  for (const { id: siteId } of sites) {
    const state = effectiveStates(states, siteId).attendance;
    if (state === "DISABLED" || state === "MAINTENANCE") continue;
    const policy = await effectivePolicy(siteId);
    if (!policy.notifyMissingSubmission) continue;
    const session = (await pool.query("SELECT id, status FROM attendance_sessions WHERE site_id = $1 AND attendance_date = $2", [siteId, date])).rows[0];
    if (session?.status === "FINALIZED") continue;
    const expected = (await roster(siteId, date)).length;
    if (!expected) continue;
    reminded += await withTransaction((client) => notifyCapability(client, "attendance.mark", siteId, {
      eventType: "ATTENDANCE_SUBMISSION_MISSING", entityType: "ATTENDANCE_SESSION", entityId: session?.id ?? siteId,
      payload: { date, expected, state: session ? "draft" : "not started" }, key: `attendance-missing:${siteId}:${date}`,
    }));
  }
  return reminded;
}

// Best-effort periodic check. Idempotent, so restarts and multiple instances
// can't duplicate reminders; a missed run is caught up on the next one.
export function startAttendanceJobs(intervalMs = 15 * 60_000) {
  const run = () => remindMissingSubmissions().catch((error) => logServerError(error, undefined, { operation: "attendance.reminders" }));
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
