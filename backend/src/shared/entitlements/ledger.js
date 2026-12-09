import { ConflictError, ValidationError } from "../errors/app-error.js";

// Shared entitlement accounting (docs/v2/ENTITLEMENTS.md §3–4). Infrastructure
// used by the Rotation and Leave modules, like audit: integer centi-days
// (100 = one day), immutable lots, per-day allocations, and balances derived
// at read time so expiry is correct without any scheduler having run.

export const UNITS_PER_DAY = 100;
export const toUnits = (days) => Math.round(Number(days) * UNITS_PER_DAY);
export const toDays = (units) => units / UNITS_PER_DAY;

export function addDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

// Calendar-month arithmetic with PostgreSQL semantics: the day is clamped to
// the target month's last day. 2028-02-29 + 12 months = 2029-02-28.
export function addMonths(date, months) {
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

export const expiryFor = (earnedOn, expiryMonths) => (expiryMonths ? addMonths(earnedOn, expiryMonths) : null);

// A lot covers absence day d when earned_on <= d < expires_on.
export const lotValidOn = (lot, date) => lot.earned_on <= date && (lot.expires_on === null || date < lot.expires_on);

// Serializes every balance-changing operation for one employee's module
// ledger (approve, cancel, accrual, adjustment, opening balance).
export async function lockLedger(client, employeeId, module) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('entitlement:' || $1 || ':' || $2))", [module, employeeId]);
}

const scopeFilter = "l.employee_id = $1 AND l.module = $2 AND l.leave_type_id IS NOT DISTINCT FROM $3::uuid";

export async function lots(executor, { employeeId, module, leaveTypeId = null }) {
  const { rows } = await executor.query(
    `SELECT l.*, COALESCE(a.allocated, 0)::int AS allocated_units,
            CASE WHEN l.reversed_at IS NULL THEN l.amount_units - COALESCE(a.allocated, 0) ELSE 0 END::int AS remaining_units
       FROM entitlement_lots l
       LEFT JOIN LATERAL (SELECT sum(amount_units) AS allocated FROM entitlement_allocations
                           WHERE lot_id = l.id AND state = 'ACTIVE') a ON true
      WHERE ${scopeFilter}
      ORDER BY l.earned_on, l.created_at, l.id`,
    [employeeId, module, leaveTypeId],
  );
  return rows;
}

// Every figure the employee and HR see, as of `today`. Pending demand is the
// caller's (it lives with requests) and is never deducted here.
export async function balance(executor, { employeeId, module, leaveTypeId = null, today }) {
  const all = await lots(executor, { employeeId, module, leaveTypeId });
  const { rows: allocs } = await executor.query(
    `SELECT a.amount_units, a.absence_date FROM entitlement_allocations a JOIN entitlement_lots l ON l.id = a.lot_id
      WHERE ${scopeFilter} AND a.state = 'ACTIVE' AND l.reversed_at IS NULL`,
    [employeeId, module, leaveTypeId],
  );
  const out = { earned: 0, available: 0, reserved: 0, used: 0, expired: 0, notYetEarned: 0, needsReconciliation: 0 };
  for (const lot of all) {
    if (lot.needs_reconciliation && !lot.reconciliation_resolved_at) out.needsReconciliation += 1;
    if (lot.reversed_at) continue;
    out.earned += lot.amount_units;
    if (lot.expires_on !== null && lot.expires_on <= today) out.expired += lot.remaining_units;
    else if (lot.earned_on > today) out.notYetEarned += lot.remaining_units;
    else out.available += lot.remaining_units;
  }
  for (const a of allocs) {
    if (a.absence_date !== null && a.absence_date >= today) out.reserved += a.amount_units;
    else out.used += a.amount_units;
  }
  const upcoming = all
    .filter((l) => !l.reversed_at && l.remaining_units > 0 && l.expires_on !== null && l.expires_on > today && l.earned_on <= today)
    .sort((a, b) => (a.expires_on < b.expires_on ? -1 : 1))[0];
  out.nextExpiry = upcoming ? { date: upcoming.expires_on, units: upcoming.remaining_units } : null;
  return { ...out, lots: all };
}

export async function insertLot(client, lot) {
  const { rows } = await client.query(
    `INSERT INTO entitlement_lots (employee_id, module, leave_type_id, amount_units, earned_on, expires_on, source_type, source_key,
        source_reference, rotation_policy_version_id, leave_type_version_id, enrollment_id, adjustment_id, cycle_number, reason, created_by_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     ON CONFLICT (source_key) DO NOTHING RETURNING *`,
    [lot.employeeId, lot.module, lot.leaveTypeId ?? null, lot.amountUnits, lot.earnedOn, lot.expiresOn ?? null, lot.sourceType,
      lot.sourceKey ?? null, lot.sourceReference ?? null, lot.rotationPolicyVersionId ?? null, lot.leaveTypeVersionId ?? null,
      lot.enrollmentId ?? null, lot.adjustmentId ?? null, lot.cycleNumber ?? null, lot.reason ?? null, lot.actorId ?? null],
  );
  return rows[0] ?? null;
}

// Plan per-day allocations: for each day, lots valid that day, soonest
// expiry first (no expiry last), then oldest earned. Pure; throws when any
// day cannot be fully covered.
export function planAllocations(available, days) {
  const pool_ = available
    .filter((l) => !l.reversed_at && l.remaining_units > 0)
    .map((l) => ({ ...l, left: l.remaining_units }))
    .sort((a, b) => (a.expires_on ?? "9999-12-31").localeCompare(b.expires_on ?? "9999-12-31")
      || a.earned_on.localeCompare(b.earned_on) || a.id.localeCompare(b.id));
  const plan = [];
  for (const { date, units } of days) {
    let need = units;
    for (const lot of pool_) {
      if (need === 0) break;
      if (lot.left === 0 || (date !== null && !lotValidOn(lot, date))) continue;
      const take = Math.min(lot.left, need);
      lot.left -= take;
      need -= take;
      plan.push({ lotId: lot.id, date, units: take });
    }
    if (need > 0) {
      const error = new ConflictError(date
        ? `Not enough valid entitlement for ${date}: ${toDays(need)} day(s) short.`
        : `Not enough available entitlement: ${toDays(need)} day(s) short.`);
      error.details = { date, shortUnits: need };
      throw error;
    }
  }
  return plan;
}

// Caller holds lockLedger(). `days`: [{ date, units }], date NULL for an
// administrative deduction (then only lots valid on `today` are used).
export async function allocate(client, { employeeId, module, leaveTypeId = null, days, requestId = null, adjustmentId = null, actorId, today }) {
  const current = await lots(client, { employeeId, module, leaveTypeId });
  const usable = days.some((d) => d.date === null) ? current.filter((l) => lotValidOn(l, today)) : current;
  const plan = planAllocations(usable, days);
  for (const p of plan) {
    await client.query(
      `INSERT INTO entitlement_allocations (lot_id, employee_id, amount_units, absence_date, request_id, adjustment_id, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [p.lotId, employeeId, p.units, p.date, requestId, adjustmentId, actorId ?? null],
    );
  }
  return plan;
}

// Release a request's allocations for absence days on or after `fromDate`
// (past days stay used). Returns units released.
export async function releaseRequest(client, { requestId, fromDate = null, actorId }) {
  const { rows } = await client.query(
    `UPDATE entitlement_allocations SET state = 'RELEASED', released_at = CURRENT_TIMESTAMP, released_by_user_id = $3
      WHERE request_id = $1 AND state = 'ACTIVE' AND ($2::date IS NULL OR absence_date >= $2::date)
      RETURNING amount_units`,
    [requestId, fromDate, actorId ?? null],
  );
  return rows.reduce((sum, r) => sum + r.amount_units, 0);
}

// Reverse a lot that should no longer exist. Untouched → reversed. Any part
// already allocated → flagged for HR, never silently erased or made negative.
export async function reverseOrFlag(client, lot, { reason, actorId }) {
  if (lot.reversed_at) return "ALREADY_REVERSED";
  if (lot.allocated_units === 0) {
    await client.query(
      "UPDATE entitlement_lots SET reversed_at = CURRENT_TIMESTAMP, reversed_by_user_id = $2, reversal_reason = $3 WHERE id = $1",
      [lot.id, actorId ?? null, reason],
    );
    return "REVERSED";
  }
  if (!lot.needs_reconciliation) {
    await client.query("UPDATE entitlement_lots SET needs_reconciliation = true, reconciliation_note = $2 WHERE id = $1", [lot.id, reason]);
  }
  return "FLAGGED";
}

// Audited manual adjustment. CREDIT → a new lot; DEBIT → allocations from
// lots available today (refused rather than going negative).
export async function adjust(client, { employeeId, module, leaveTypeId = null, direction, amountUnits, effectiveDate, reason, expiresOn = null, actorId, today }) {
  if (!Number.isInteger(amountUnits) || amountUnits <= 0) throw new ValidationError("Adjustment must be a positive amount.");
  await lockLedger(client, employeeId, module);
  const before = await balance(client, { employeeId, module, leaveTypeId, today });
  if (direction === "DEBIT" && amountUnits > before.available) {
    throw new ConflictError(`Only ${toDays(before.available)} day(s) are available; a deduction can't make the balance negative.`);
  }
  const after = before.available + (direction === "CREDIT" ? amountUnits : -amountUnits);
  const { rows: [adjustment] } = await client.query(
    `INSERT INTO entitlement_adjustments (employee_id, module, leave_type_id, direction, amount_units, effective_date, reason,
        balance_before_units, balance_after_units, created_by_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [employeeId, module, leaveTypeId, direction, amountUnits, effectiveDate, reason, before.available, after, actorId],
  );
  if (direction === "CREDIT") {
    await insertLot(client, { employeeId, module, leaveTypeId, amountUnits, earnedOn: effectiveDate, expiresOn, sourceType: "ADJUSTMENT", adjustmentId: adjustment.id, reason, actorId });
  } else {
    await allocate(client, { employeeId, module, leaveTypeId, days: [{ date: null, units: amountUnits }], adjustmentId: adjustment.id, actorId, today });
  }
  return adjustment;
}

export async function ledgerHistory(executor, { employeeId, module, leaveTypeId = null }) {
  const [lotRows, allocRows, adjRows] = await Promise.all([
    lots(executor, { employeeId, module, leaveTypeId }),
    executor.query(
      `SELECT a.id, a.lot_id, a.amount_units, a.absence_date, a.request_id, a.adjustment_id, a.state, a.created_at, a.released_at
         FROM entitlement_allocations a JOIN entitlement_lots l ON l.id = a.lot_id WHERE ${scopeFilter} ORDER BY a.created_at, a.absence_date`,
      [employeeId, module, leaveTypeId]).then((r) => r.rows),
    executor.query(
      `SELECT a.*, u.full_name AS actor_name FROM entitlement_adjustments a LEFT JOIN users u ON u.id = a.created_by_user_id
        WHERE a.employee_id = $1 AND a.module = $2 AND a.leave_type_id IS NOT DISTINCT FROM $3::uuid ORDER BY a.created_at`,
      [employeeId, module, leaveTypeId]).then((r) => r.rows),
  ]);
  return { lots: lotRows, allocations: allocRows, adjustments: adjRows };
}

// Opening balances: one OPENING_BALANCE lot each, with HR-entered earned and
// expiry dates (never invented). Identical lots are refused as duplicates.
export async function recordOpeningLots(client, { actorId, employeeId, module, leaveTypeId = null, lots: input }) {
  for (const lot of input) {
    if (lot.expiresOn !== null && lot.expiresOn <= lot.earnedOn) throw new ValidationError("Expiry must be after the earned date.");
    const units = toUnits(lot.days);
    const inserted = await insertLot(client, {
      employeeId, module, leaveTypeId, amountUnits: units, earnedOn: lot.earnedOn, expiresOn: lot.expiresOn,
      sourceType: "OPENING_BALANCE", sourceKey: `open:${module}:${employeeId}:${leaveTypeId ?? "-"}:${lot.earnedOn}:${units}:${lot.expiresOn ?? "-"}`,
      sourceReference: lot.source, reason: lot.reason, actorId,
    });
    if (!inserted) throw new ConflictError(`An identical opening balance (${lot.days} day(s) earned ${lot.earnedOn}) is already recorded.`);
  }
}
