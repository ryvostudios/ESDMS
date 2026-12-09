import { counters as attendance } from "../../modules/attendance/attendance.attention.js";
import { counters as gatePass } from "../../modules/gate-pass/gate-pass.attention.js";
import { counters as leave } from "../../modules/leave/leave.attention.js";
import { counters as rotation } from "../../modules/rotation/rotation.attention.js";
import { counters as insights } from "../../modules/workforce-insights/insights.attention.js";
import { logServerError } from "../logging/safe-logger.js";
import { effectiveStates } from "../modules/module-registry.js";
import { restrictedStateRows } from "../modules/module-state.repository.js";

// "Needs attention" counts (Phase 6 Action Center preparation). Each module
// registers counters for the action types declared in its manifest; this
// only runs the ones the user may see, for modules available to them, and
// isolates failures so one module can't break the rest.
export const REGISTERED = [...attendance, ...gatePass, ...leave, ...rotation, ...insights];
const UNAVAILABLE = new Set(["DISABLED", "MAINTENANCE"]);

export async function attentionFor(actor) {
  const states = effectiveStates(await restrictedStateRows(), actor.siteId);
  const mine = REGISTERED.filter((c) => !UNAVAILABLE.has(states[c.module])
    && (!c.permissions?.length || c.permissions.some((p) => actor.permissions.has(p))) && (!c.requiresEmployee || actor.employeeId));
  const results = await Promise.allSettled(mine.map((c) => c.count(actor)));
  return mine.map((c, i) => {
    if (results[i].status === "rejected") logServerError(results[i].reason, undefined, { operation: `attention.${c.id}` });
    return { id: c.id, module: c.module, label: c.label, to: c.to,
      count: results[i].status === "fulfilled" ? results[i].value : null, error: results[i].status === "rejected" };
  }).filter((x) => x.error || x.count > 0);
}
