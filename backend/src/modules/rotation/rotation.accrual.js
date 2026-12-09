import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { addDays, balance, expiryFor, insertLot, lockLedger, lots, reverseOrFlag } from "../../shared/entitlements/ledger.js";
import { remindExpiring } from "../../shared/entitlements/reminders.js";
import { logServerError } from "../../shared/logging/safe-logger.js";
import { effectiveStates } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { notifyUsers } from "../../shared/notifications/notify.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";
import { eventsAfter, finalizedAttendance } from "../attendance/attendance.read-model.js";
import { cyclesFrom } from "./rotation.policy.js";

// Attendance-driven rotation accrual (docs/v2/ENTITLEMENTS.md §5).
// Deterministic recomputation from current finalized facts: duplicate,
// late or out-of-order attendance events can't double-count, and a
// correction that undoes a completed cycle reverses its unused entitlement
// or flags it for HR — never silently erases what was already taken.

export const CONSUMER = "rotation.attendance";
const OVERLAP_MS = 10 * 60_000;
const unavailable = (state) => state === "DISABLED" || state === "MAINTENANCE";

export async function versionsFor(executor, policyId) {
  const { rows } = await executor.query(
    "SELECT * FROM rotation_policy_versions WHERE policy_id = $1 ORDER BY effective_from", [policyId]);
  return rows;
}

// Is attendance-based accrual possible for this employee right now?
export async function accrualState(employee, states = null) {
  const rows = states ?? await restrictedStateRows();
  const s = effectiveStates(rows, employee.primary_site_id);
  if (unavailable(s.rotation)) return "PAUSED_ROTATION_UNAVAILABLE";
  if (unavailable(s.attendance)) return "PAUSED_ATTENDANCE_UNAVAILABLE";
  return "ACTIVE";
}

// Recompute every confirmed enrollment of one employee. Caller-supplied
// client runs inside its transaction; otherwise opens one.
export async function recomputeEmployee(employeeId, { client = null, today = currentDateInAppTimezone() } = {}) {
  if (!client) return withTransaction((c) => recomputeEmployee(employeeId, { client: c, today }));
  await lockLedger(client, employeeId, "ROTATION");
  const { rows: enrollments } = await client.query(
    `SELECT re.*, e.user_id, e.primary_site_id FROM rotation_enrollments re JOIN employees e ON e.id = re.employee_id
      WHERE re.employee_id = $1 AND re.opening_confirmed_at IS NOT NULL ORDER BY re.accrual_from`, [employeeId]);
  const summary = { created: 0, reversed: 0, flagged: 0 };
  const yesterday = addDays(today, -1);
  for (const enrollment of enrollments) {
    const to = enrollment.ended_on && enrollment.ended_on < yesterday ? enrollment.ended_on : yesterday;
    const versions = await versionsFor(client, enrollment.policy_id);
    const facts = to >= enrollment.accrual_from ? await finalizedAttendance(employeeId, enrollment.accrual_from, to, client) : [];
    const { cycles, progress } = cyclesFrom(facts, versions);
    // Progress snapshot for dashboards (never used for accounting).
    if (enrollment.ended_on === null) {
      await client.query("UPDATE rotation_enrollments SET progress_units = $2, progress_as_of = $3 WHERE id = $1", [enrollment.id, progress, to]);
    }

    const existing = (await lots(client, { employeeId, module: "ROTATION" }))
      .filter((l) => l.enrollment_id === enrollment.id && l.source_type === "ACCRUAL");
    const active = new Map(existing.filter((l) => !l.reversed_at).map((l) => [l.cycle_number, l]));

    for (const cycle of cycles) {
      if (active.has(cycle.number)) continue; // already earned: never re-dated, expiry never moves
      const v = cycle.version;
      let amount = v.earned_units;
      let reason = `Completed ${v.required_units / 100} eligible day(s) — cycle ${cycle.number}.`;
      if (v.max_balance_units !== null) {
        const room = Math.max(0, v.max_balance_units - (await balance(client, { employeeId, module: "ROTATION", today })).available);
        if (room < amount) {
          reason += ` Capped by the policy's maximum balance: ${room / 100} of ${amount / 100} day(s) credited.`;
          amount = room;
        }
      }
      const generation = existing.filter((l) => l.cycle_number === cycle.number).length;
      const lot = await insertLot(client, {
        employeeId, module: "ROTATION", amountUnits: amount, earnedOn: cycle.completedOn,
        expiresOn: expiryFor(cycle.completedOn, v.expiry_months), sourceType: "ACCRUAL",
        sourceKey: `rot:${enrollment.id}:${cycle.number}:${generation}`, rotationPolicyVersionId: v.id,
        enrollmentId: enrollment.id, cycleNumber: cycle.number, reason,
      });
      if (!lot) continue;
      summary.created += 1;
      if (amount > 0) {
        await notifyUsers(client, [enrollment.user_id], {
          eventType: "ROTATION_ENTITLEMENT_EARNED", entityType: "ROTATION_ENTITLEMENT", entityId: lot.id,
          siteId: enrollment.primary_site_id, key: `rotation-earned:${lot.id}`,
          payload: { days: amount / 100, earnedOn: lot.earned_on, expiresOn: lot.expires_on },
        });
      }
    }
    for (const [number, lot] of active) {
      if (number <= cycles.length) continue;
      const outcome = await reverseOrFlag(client, lot, {
        reason: `Attendance correction: cycle ${number} is no longer complete.`, actorId: null });
      if (outcome === "REVERSED") summary.reversed += 1;
      if (outcome === "FLAGGED") summary.flagged += 1;
    }
  }
  return summary;
}

async function readCursor(client) {
  await client.query("INSERT INTO module_event_cursors (consumer) VALUES ($1) ON CONFLICT DO NOTHING", [CONSUMER]);
  return (await client.query("SELECT * FROM module_event_cursors WHERE consumer = $1 FOR UPDATE", [CONSUMER])).rows[0];
}

// One pass over the attendance change feed. Employees whose attendance or
// rotation is unavailable stay pending (persisted) and are reconciled once
// both are available again. Returns what was processed.
export async function runAccrual({ today = currentDateInAppTimezone() } = {}) {
  const states = await restrictedStateRows();
  if (unavailable(effectiveStates(states, null).rotation)) return { skipped: "rotation unavailable" };
  return withTransaction(async (client) => {
    const cursor = await readCursor(client);
    const since = cursor.cursor_created_at ? { createdAt: new Date(cursor.cursor_created_at.getTime() - OVERLAP_MS), id: null } : null;
    const subjects = new Set(cursor.pending_subjects);
    let last = null;
    for (let page = since; ;) {
      const events = await eventsAfter(page, 2000, client);
      for (const e of events) subjects.add(e.employee_id);
      if (events.length) last = events.at(-1);
      if (events.length < 2000) break;
      page = { createdAt: last.created_at, id: last.id };
    }
    const { rows: employees } = subjects.size ? await client.query(
      `SELECT e.id, e.primary_site_id, EXISTS (SELECT 1 FROM rotation_enrollments re WHERE re.employee_id = e.id AND re.opening_confirmed_at IS NOT NULL) AS enrolled
         FROM employees e WHERE e.id = ANY($1::uuid[])`, [[...subjects]]) : { rows: [] };
    const pending = [];
    const result = { processed: 0, pending: 0, created: 0, reversed: 0, flagged: 0 };
    for (const employee of employees) {
      if (!employee.enrolled) continue;
      if ((await accrualState(employee, states)) !== "ACTIVE") { pending.push(employee.id); continue; }
      const s = await recomputeEmployee(employee.id, { client, today });
      result.processed += 1;
      result.created += s.created;
      result.reversed += s.reversed;
      result.flagged += s.flagged;
    }
    result.pending = pending.length;
    await client.query(
      `UPDATE module_event_cursors SET cursor_created_at = COALESCE($2, cursor_created_at), cursor_id = COALESCE($3, cursor_id),
              pending_subjects = $4::uuid[], updated_at = CURRENT_TIMESTAMP WHERE consumer = $1`,
      [CONSUMER, last?.created_at ?? null, last?.id ?? null, pending]);
    return result;
  });
}

export async function lastAccrualRun(executor = pool) {
  const { rows } = await executor.query("SELECT updated_at, cardinality(pending_subjects) AS pending FROM module_event_cursors WHERE consumer = $1", [CONSUMER]);
  return rows[0] ?? null;
}

export function startRotationJobs(intervalMs = 5 * 60_000) {
  const run = async () => {
    try {
      const result = await runAccrual();
      if (!result.skipped) await remindExpiring("ROTATION", currentDateInAppTimezone());
    } catch (error) {
      logServerError(error, undefined, { operation: "rotation.accrual" });
    }
  };
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
