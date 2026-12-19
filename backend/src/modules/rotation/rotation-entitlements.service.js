import { runBulk } from "../../shared/entitlements/bulk.js";
import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { adjust, addDays, balance, ledgerHistory, lockLedger, recordOpeningLots, toDays, toUnits } from "../../shared/entitlements/ledger.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { notifyUsers } from "../../shared/notifications/notify.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";
import { finalizedAttendance } from "../attendance/attendance.read-model.js";
import { getEmployee } from "../employees/employees.service.js";
import { employeesByCode, flagDuplicates, parseOpeningWorkbook, template } from "../../shared/entitlements/opening-import.js";
import { recordHistory } from "../workforce/business-history.repository.js";
import { assertEmployeeManageable, employeeSiteFilter } from "../workforce/workforce.authorization.js";
import { accrualState, lastAccrualRun, recomputeEmployee, versionsFor } from "./rotation.accrual.js";
import { DATE, cyclesFrom, parse, simulate, simulateSchema, toVersionRow, versionOn, versionSchema } from "./rotation.policy.js";
import * as legacy from "./rotation.repository.js";

// Rotation policies, enrollment, opening balances, adjustments and balances
// (docs/v2/ENTITLEMENTS.md). Amounts cross the API as days (2 decimals);
// everything inside is integer centi-days.

const today = () => currentDateInAppTimezone();
const isSelf = (actor, employeeId) => Boolean(actor.employeeId) && actor.employeeId === employeeId;
const reason = z.string().trim().min(3).max(500);

function versionView(v) {
  if (!v) return null;
  return {
    id: v.id, version: v.version, effectiveFrom: v.effective_from, method: v.method,
    requiredDays: toDays(v.required_units), earnedDays: toDays(v.earned_units),
    categoryCredits: Object.fromEntries(Object.entries(v.category_credits).map(([k, n]) => [k, toDays(n)])),
    expiryMonths: v.expiry_months, maxBalanceDays: v.max_balance_units === null ? null : toDays(v.max_balance_units),
    notes: v.notes, createdAt: v.created_at,
  };
}

async function auditConfig(client, actor, metadata) {
  await recordGovernanceAudit(client, { actorUserId: actor.id, action: "ENTITLEMENT_CONFIGURATION_CHANGED", metadata: { module: "rotation", ...metadata } });
}

// ── Policies ────────────────────────────────────────────────────────────────

export async function listPolicies() {
  const { rows: policies } = await pool.query(
    `SELECT p.id, p.name, p.description, p.work_days, p.off_days, p.is_active, p.approaching_percent, p.settings_revision,
            (SELECT count(*)::int FROM rotation_enrollments re WHERE re.policy_id = p.id AND re.ended_on IS NULL) AS enrolled
       FROM rotation_policies p ORDER BY p.is_active DESC, p.name`);
  const { rows: versions } = await pool.query("SELECT * FROM rotation_policy_versions ORDER BY policy_id, effective_from");
  const d = today();
  return policies.map((p) => {
    const own = versions.filter((v) => v.policy_id === p.id);
    return { ...p, versions: own.map(versionView), currentVersion: versionView(versionOn(own, d) ?? own[0] ?? null) };
  });
}

const policySchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).optional(),
  workDays: z.number().int().min(1).max(366),
  offDays: z.number().int().min(0).max(366),
  version: z.unknown().optional(),
}).strict();

async function insertVersion(client, policyId, input, actor) {
  const row = toVersionRow(parse(versionSchema, input));
  // Versions are never backdated: earned entitlement and processed history
  // always keep the rules that applied (no silent reinterpretation).
  if (row.effectiveFrom < today()) throw new ValidationError("A policy version can't take effect in the past. Choose today or a later date.");
  const { rows: [{ next }] } = await client.query("SELECT COALESCE(max(version), 0) + 1 AS next FROM rotation_policy_versions WHERE policy_id = $1", [policyId]);
  const { rows: [v] } = await client.query(
    `INSERT INTO rotation_policy_versions (policy_id, version, effective_from, method, required_units, earned_units, category_credits,
        expiry_months, max_balance_units, notes, created_by_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (policy_id, effective_from) DO NOTHING RETURNING *`,
    [policyId, next, row.effectiveFrom, row.method, row.requiredUnits, row.earnedUnits, JSON.stringify(row.categoryCredits),
      row.expiryMonths, row.maxBalanceUnits, row.notes, actor.id]);
  if (!v) throw new ConflictError("This policy already has a version starting on that date.");
  return v;
}

export async function createPolicy(actor, body) {
  const input = parse(policySchema, body);
  return withTransaction(async (client) => {
    const { rows: [policy] } = await client.query(
      "INSERT INTO rotation_policies (name, description, work_days, off_days) VALUES ($1,$2,$3,$4) RETURNING *",
      [input.name, input.description ?? null, input.workDays, input.offDays]).catch((e) => {
      if (e.code === "23505") throw new ConflictError("A rotation policy with this name already exists.");
      throw e;
    });
    const version = input.version ? await insertVersion(client, policy.id, input.version, actor) : null;
    await auditConfig(client, actor, { operation: "policy.create", policyId: policy.id, name: policy.name, version: versionView(version) });
    return { ...policy, currentVersion: versionView(version) };
  });
}

export async function addVersion(actor, policyId, body) {
  return withTransaction(async (client) => {
    const policy = (await client.query("SELECT * FROM rotation_policies WHERE id = $1 FOR UPDATE", [policyId])).rows[0];
    if (!policy) throw new NotFoundError("Rotation policy not found.");
    if (!policy.is_active) throw new ConflictError("Restore this policy before adding a version.");
    const version = await insertVersion(client, policyId, body, actor);
    await auditConfig(client, actor, { operation: "policy.version", policyId, version: versionView(version) });
    return versionView(version);
  });
}

const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  isActive: z.boolean().optional(),
  approachingPercent: z.number().int().min(1).max(100).optional(),
  settingsRevision: z.number().int().positive().optional(),
}).strict().refine(v => v.approachingPercent === undefined || v.settingsRevision !== undefined, "Reload the current settings revision before changing the threshold.");

export async function updatePolicy(actor, policyId, body) {
  if (!actor.permissions.has("rotation.manage")) throw new ForbiddenError();
  const input = parse(updateSchema, body);
  return withTransaction(async (client) => {
    const policy = (await client.query("SELECT * FROM rotation_policies WHERE id = $1 FOR UPDATE", [policyId])).rows[0];
    if (!policy) throw new NotFoundError("Rotation policy not found.");
    if (input.approachingPercent !== undefined && input.settingsRevision !== policy.settings_revision) throw new ConflictError("This policy setting changed. Reload it before saving.");
    if (input.isActive === false) {
      const { rows: [{ n }] } = await client.query("SELECT count(*)::int AS n FROM rotation_enrollments WHERE policy_id = $1 AND ended_on IS NULL", [policyId]);
      if (n > 0 || (await legacy.policyInUse(policyId))) throw new ConflictError("Cannot archive a rotation policy with active employees assigned.");
    }
    const { rows: [updated] } = await client.query(
      `UPDATE rotation_policies SET name = COALESCE($2, name), description = CASE WHEN $4 THEN $3 ELSE description END,
              is_active = COALESCE($5, is_active), approaching_percent = COALESCE($6, approaching_percent),
              settings_revision = settings_revision + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`,
      [policyId, input.name ?? null, input.description ?? null, "description" in input, input.isActive ?? null, input.approachingPercent ?? null]);
    await auditConfig(client, actor, { operation: "policy.update", policyId, before: { name: policy.name, isActive: policy.is_active, approachingPercent: policy.approaching_percent }, after: { name: updated.name, isActive: updated.is_active, approachingPercent: updated.approaching_percent }, settingsRevision: updated.settings_revision });
    return updated;
  });
}

export function simulatePolicy(body) {
  const input = simulateSchema.safeParse(body ?? {});
  if (!input.success) throw new ValidationError("Invalid simulation.", z.flattenError(input.error));
  const row = toVersionRow(parse(versionSchema, { effectiveFrom: today(), ...input.data.version }));
  const r = simulate(row, input.data.counts);
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k.replace(/Units$/, "Days"), k.endsWith("Units") ? toDays(v) : v]));
}

// ── Employee status ─────────────────────────────────────────────────────────

async function employeeFor(actor, employeeId, managePermission = null) {
  const employee = await getEmployee(actor, employeeId);
  if (managePermission) {
    // Administering your own entitlement is never allowed, whatever you hold.
    if (isSelf(actor, employee.id)) throw new ForbiddenError("You can't administer your own rotation entitlement.");
    assertEmployeeManageable(actor, employee, managePermission);
  }
  else if (isSelf(actor, employee.id)) {
    if (!actor.permissions.has("rotation.self.view")) throw new ForbiddenError();
  } else assertEmployeeManageable(actor, employee, "rotation.view");
  return employee;
}

const days = (b) => Object.fromEntries(Object.entries(b).filter(([, v]) => typeof v === "number").map(([k, v]) => [k, toDays(v)]));

async function entitlementStatus(employee) {
  const d = today();
  const { rows: enrollments } = await pool.query(
    `SELECT re.*, p.name AS policy_name FROM rotation_enrollments re JOIN rotation_policies p ON p.id = re.policy_id
      WHERE re.employee_id = $1 ORDER BY re.accrual_from DESC`, [employee.id]);
  const current = enrollments.find((e) => e.ended_on === null) ?? null;
  const legacyBalance = await legacy.getBalance(employee.id);
  const { rows: [{ n: legacyEntries }] } = await pool.query("SELECT count(*)::int AS n FROM employee_rotation_ledger WHERE employee_id = $1", [employee.id]);
  const confirmed = Boolean(current?.opening_confirmed_at);
  const out = {
    setup: !current ? "NOT_ENROLLED" : confirmed ? "ACTIVE" : "OPENING_PENDING",
    enrollment: current && { id: current.id, policyId: current.policy_id, policyName: current.policy_name, accrualFrom: current.accrual_from,
      openingConfirmedAt: current.opening_confirmed_at },
    history: enrollments.map((e) => ({ id: e.id, policyName: e.policy_name, accrualFrom: e.accrual_from, endedOn: e.ended_on, reason: e.reason })),
    legacy: { balanceDays: legacyBalance, entries: legacyEntries, needsReconciliation: legacyEntries > 0 && !confirmed },
  };
  if (!current) return out;
  const versions = await versionsFor(pool, current.policy_id);
  const version = versionOn(versions, d) ?? versions[0] ?? null;
  out.version = versionView(version);
  if (!confirmed) return out;
  const b = await balance(pool, { employeeId: employee.id, module: "ROTATION", today: d });
  out.balance = { ...days(b), nextExpiry: b.nextExpiry && { date: b.nextExpiry.date, days: toDays(b.nextExpiry.units) }, needsReconciliation: b.needsReconciliation };
  const run = await lastAccrualRun();
  out.accrual = { state: await accrualState(employee), lastRunAt: run?.updated_at ?? null };
  // While accrual is paused, attendance may contain cycles not yet credited:
  // showing progress from it would contradict the balance, so it's withheld.
  if (out.accrual.state !== "ACTIVE") { out.progress = null; return out; }
  const yesterday = addDays(d, -1);
  const facts = yesterday >= current.accrual_from ? await finalizedAttendance(employee.id, current.accrual_from, yesterday) : [];
  const progress = cyclesFrom(facts, versions);
  out.progress = version && {
    completedCycles: progress.cycles.length, creditedDays: toDays(progress.credited), progressDays: toDays(progress.progress),
    requiredDays: toDays(version.required_units), remainingDays: toDays(Math.max(0, version.required_units - progress.progress)),
    lastFinalizedDate: facts.at(-1)?.attendance_date ?? null,
  };
  return out;
}

export async function status(actor, employeeId) {
  const employee = await employeeFor(actor, employeeId);
  // Legacy fields kept for existing clients.
  const [policy, legacyBalance, ledger] = await Promise.all([
    legacy.getCurrentPolicyForEmployee(employee.id), legacy.getBalance(employee.id), legacy.listLedger(employee.id)]);
  return { policy, balance: legacyBalance, ledger, entitlement: await entitlementStatus(employee) };
}

export async function ledger(actor, employeeId) {
  const employee = await employeeFor(actor, employeeId);
  const h = await ledgerHistory(pool, { employeeId: employee.id, module: "ROTATION" });
  const self = isSelf(actor, employee.id);
  return {
    lots: h.lots.map((l) => ({
      id: l.id, sourceType: l.source_type, days: toDays(l.amount_units), remainingDays: toDays(l.remaining_units), earnedOn: l.earned_on,
      expiresOn: l.expires_on, cycleNumber: l.cycle_number, reason: l.reason, sourceReference: self ? undefined : l.source_reference,
      reversedAt: l.reversed_at, reversalReason: l.reversal_reason, needsReconciliation: l.needs_reconciliation && !l.reconciliation_resolved_at,
      reconciliationNote: l.reconciliation_note, policyVersionId: l.rotation_policy_version_id,
    })),
    consumption: h.allocations.map((a) => ({ id: a.id, lotId: a.lot_id, days: toDays(a.amount_units), absenceDate: a.absence_date,
      requestId: a.request_id, adjustmentId: a.adjustment_id, state: a.state, createdAt: a.created_at, releasedAt: a.released_at })),
    adjustments: h.adjustments.map((a) => ({ id: a.id, direction: a.direction, days: toDays(a.amount_units), effectiveDate: a.effective_date,
      reason: a.reason, balanceBeforeDays: toDays(a.balance_before_units), balanceAfterDays: toDays(a.balance_after_units),
      actorName: self ? undefined : a.actor_name, createdAt: a.created_at })),
  };
}

// ── Enrollment and opening balance ──────────────────────────────────────────

const enrollSchema = z.object({ policyId: z.string().uuid(), accrualFrom: DATE, reason }).strict();

export async function enroll(actor, employeeId, body) {
  const input = parse(enrollSchema, body);
  const employee = await employeeFor(actor, employeeId, "rotation.assign");
  return withTransaction(async (client) => {
    await lockLedger(client, employee.id, "ROTATION");
    const policy = (await client.query("SELECT * FROM rotation_policies WHERE id = $1", [input.policyId])).rows[0];
    if (!policy?.is_active) throw new ValidationError("Choose an active rotation policy.");
    if (!(await versionsFor(client, policy.id)).length) throw new ValidationError("This policy has no entitlement rules yet. Add a version first.");
    const open = (await client.query("SELECT * FROM rotation_enrollments WHERE employee_id = $1 AND ended_on IS NULL FOR UPDATE", [employee.id])).rows[0];
    if (open) {
      if (input.accrualFrom <= open.accrual_from) throw new ValidationError("The new policy must start after the current one started.");
      // Accrued history belongs to the policy it was earned under: a change
      // for a confirmed employee can't be backdated over credited attendance.
      if (open.opening_confirmed_at && input.accrualFrom < today()) {
        throw new ValidationError("A policy change can start today at the earliest. Entitlement already earned under the current policy is kept.");
      }
      await client.query("UPDATE rotation_enrollments SET ended_on = $2, revision = revision + 1 WHERE id = $1", [open.id, addDays(input.accrualFrom, -1)]);
    }
    // The opening balance is confirmed once per employee; a policy change
    // keeps it (and the employee's earned entitlement).
    const confirmed = (await client.query(
      "SELECT opening_confirmed_at, opening_confirmed_by_user_id FROM rotation_enrollments WHERE employee_id = $1 AND opening_confirmed_at IS NOT NULL LIMIT 1",
      [employee.id])).rows[0];
    const { rows: [row] } = await client.query(
      `INSERT INTO rotation_enrollments (employee_id, policy_id, accrual_from, reason, created_by_user_id, opening_confirmed_at, opening_confirmed_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [employee.id, policy.id, input.accrualFrom, input.reason, actor.id, confirmed?.opening_confirmed_at ?? null, confirmed?.opening_confirmed_by_user_id ?? null]);
    await recordHistory(client, { employeeId: employee.id, eventType: "ROTATION_POLICY_ASSIGNED", actorUserId: actor.id,
      summary: { policyId: policy.id, policyName: policy.name, accrualFrom: input.accrualFrom, previousEnrollmentEnded: Boolean(open) } });
    if (row.opening_confirmed_at) await recomputeEmployee(employee.id, { client });
    return row;
  });
}

const openingSchema = z.object({
  lots: z.array(z.object({
    days: z.number().positive().max(3660),
    earnedOn: DATE,
    expiresOn: DATE.nullable(),
    source: z.string().trim().min(2).max(200),
    reason,
  }).strict()).max(50),
  confirm: z.literal(true),
}).strict();

// Records the opening lots (possibly none) and confirms the opening balance,
// which is what switches automatic accrual on.
export async function confirmOpening(actor, employeeId, body) {
  const input = parse(openingSchema, body);
  const employee = await employeeFor(actor, employeeId, "rotation.opening_balance.manage");
  return withTransaction(async (client) => {
    await lockLedger(client, employee.id, "ROTATION");
    const open = (await client.query("SELECT * FROM rotation_enrollments WHERE employee_id = $1 AND ended_on IS NULL FOR UPDATE", [employee.id])).rows[0];
    if (!open) throw new ConflictError("Assign a rotation policy before recording the opening balance.");
    if (open.opening_confirmed_at) throw new ConflictError("The opening balance is already confirmed. Use an audited adjustment to correct it.");
    await recordOpeningLots(client, { actorId: actor.id, employeeId: employee.id, module: "ROTATION", lots: input.lots });
    await client.query("UPDATE rotation_enrollments SET opening_confirmed_at = CURRENT_TIMESTAMP, opening_confirmed_by_user_id = $2, revision = revision + 1 WHERE employee_id = $1",
      [employee.id, actor.id]);
    const total = input.lots.reduce((s, l) => s + toUnits(l.days), 0);
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: employee.id, action: "ENTITLEMENT_BALANCE_CHANGED",
      metadata: { module: "rotation", operation: "opening.confirm", lots: input.lots.length, days: toDays(total) } });
    await recordHistory(client, { employeeId: employee.id, eventType: "ROTATION_OPENING_CONFIRMED", actorUserId: actor.id,
      summary: { lots: input.lots.length, days: toDays(total) } });
    const accrual = await recomputeEmployee(employee.id, { client });
    return { confirmed: true, openingDays: toDays(total), accrual };
  });
}

// ── Adjustments and reconciliation ──────────────────────────────────────────

const adjustSchema = z.object({
  days: z.number().refine((n) => n !== 0, "Adjustment cannot be zero.").refine((n) => Math.abs(n) <= 3660),
  reason: z.string().trim().max(500),
  effectiveDate: DATE,
  expiresOn: DATE.nullable().optional(),
}).strict();

export async function adjustBalance(actor, employeeId, body) {
  const input = parse(adjustSchema, body);
  const employee = await employeeFor(actor, employeeId, "rotation.adjust");
  return withTransaction((client) => applyRotationAdjustment(client, actor, employee, input));
}

async function applyRotationAdjustment(client, actor, employee, input) {
    const confirmed = (await client.query("SELECT 1 FROM rotation_enrollments WHERE employee_id = $1 AND opening_confirmed_at IS NOT NULL LIMIT 1", [employee.id])).rowCount > 0;
    if (!confirmed) {
      // Before the opening balance is confirmed, the pre-V2 ledger keeps
      // working exactly as before (legacy entries need reconciliation).
      const entry = await legacy.insertLedgerEntry(client, { employeeId: employee.id, entryType: "ADJUSTMENT", days: input.days,
        reason: input.reason, effectiveDate: input.effectiveDate, createdByUserId: actor.id });
      await recordHistory(client, { employeeId: employee.id, eventType: "ROTATION_ADJUSTED", summary: { days: input.days, reason: input.reason || null }, actorUserId: actor.id });
      return entry;
    }
    if (input.reason.length < 3) throw new ValidationError("A reason is required for a manual adjustment.");
    const adjustment = await adjust(client, { employeeId: employee.id, module: "ROTATION", direction: input.days > 0 ? "CREDIT" : "DEBIT",
      amountUnits: toUnits(Math.abs(input.days)), effectiveDate: input.effectiveDate, reason: input.reason, expiresOn: input.expiresOn ?? null,
      actorId: actor.id, today: today() });
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: employee.id, action: "ENTITLEMENT_BALANCE_CHANGED",
      metadata: { module: "rotation", operation: "adjust", adjustmentId: adjustment.id, days: input.days } });
    await recordHistory(client, { employeeId: employee.id, eventType: "ROTATION_ADJUSTED", actorUserId: actor.id,
      summary: { days: input.days, reason: input.reason, balanceBefore: toDays(adjustment.balance_before_units), balanceAfter: toDays(adjustment.balance_after_units) } });
    await notifyUsers(client, [employee.user_id], { eventType: "ENTITLEMENT_ADJUSTED", entityType: "ROTATION_ENTITLEMENT", entityId: adjustment.id,
      siteId: employee.primary_site_id, key: `rotation-adjusted:${adjustment.id}`, payload: { days: input.days } });
    return { id: adjustment.id, direction: adjustment.direction, days: toDays(adjustment.amount_units),
      balanceBeforeDays: toDays(adjustment.balance_before_units), balanceAfterDays: toDays(adjustment.balance_after_units) };
}

// V2.1 Phase D: the same adjustment for many employees (preview, then apply).
// Bulk requires confirmed opening balances (the V2 ledger); legacy entries
// need reconciliation one by one.
const bulkAdjustSchema = z.object({
  employeeIds: z.array(z.string().uuid()).min(1).max(200),
  days: z.number().refine((n) => n !== 0, "Adjustment cannot be zero.").refine((n) => Math.abs(n) <= 3660),
  reason: z.string().trim().min(3).max(500),
  effectiveDate: DATE,
  expiresOn: DATE.nullable().optional(),
  apply: z.boolean().default(false),
}).strict();

export async function bulkAdjust(actor, body) {
  const input = parse(bulkAdjustSchema, body);
  return runBulk([...new Set(input.employeeIds)], async (client, employeeId) => {
    const employee = await employeeFor(actor, employeeId, "rotation.adjust");
    const confirmed = (await client.query("SELECT 1 FROM rotation_enrollments WHERE employee_id = $1 AND opening_confirmed_at IS NOT NULL LIMIT 1", [employee.id])).rowCount > 0;
    if (!confirmed) throw new ValidationError("Opening balance not confirmed yet; adjust this employee individually.");
    const result = await applyRotationAdjustment(client, actor, employee, input);
    return { employeeId, name: employee.full_legal_name, balanceBeforeDays: result.balanceBeforeDays, balanceAfterDays: result.balanceAfterDays };
  }, { apply: input.apply });
}

export async function resolveReconciliation(actor, lotId, body) {
  const input = parse(z.object({ note: reason }).strict(), body);
  return withTransaction(async (client) => {
    const lot = (await client.query("SELECT * FROM entitlement_lots WHERE id = $1 AND module = 'ROTATION' FOR UPDATE", [lotId])).rows[0];
    if (!lot) throw new NotFoundError("Entitlement not found.");
    await employeeFor(actor, lot.employee_id, "rotation.adjust");
    if (!lot.needs_reconciliation || lot.reconciliation_resolved_at) throw new ConflictError("This entitlement doesn't need reconciliation.");
    await client.query(
      `UPDATE entitlement_lots SET reconciliation_resolved_at = CURRENT_TIMESTAMP, reconciliation_resolved_by_user_id = $2,
              reconciliation_note = reconciliation_note || E'\\nResolved: ' || $3 WHERE id = $1`, [lotId, actor.id, input.note]);
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: lot.employee_id, action: "ENTITLEMENT_BALANCE_CHANGED",
      metadata: { module: "rotation", operation: "reconciliation.resolve", lotId, note: input.note } });
    return { resolved: true };
  });
}

// ── HR workspace ────────────────────────────────────────────────────────────

export async function balances(actor, query) {
  const input = parse(z.object({ siteId: z.string().uuid().optional(), search: z.string().trim().max(100).optional(),
    setup: z.enum(["NOT_ENROLLED", "OPENING_PENDING", "ACTIVE", "RECONCILIATION"]).optional() }).strict(), query);
  if (!actor.permissions.has("rotation.view")) throw new ForbiddenError();
  const scope = employeeSiteFilter(actor);
  const siteId = scope ?? input.siteId ?? null;
  if (scope && input.siteId && input.siteId !== scope) throw new ForbiddenError("Rotation balances are limited to your assigned site.");
  const d = today();
  const { rows } = await pool.query(
    `SELECT e.id, e.employee_code, e.full_legal_name, e.primary_site_id, s.name AS site_name, re.id AS enrollment_id, p.name AS policy_name,
            re.accrual_from, re.opening_confirmed_at,
            COALESCE(b.earned, 0)::int AS earned, COALESCE(b.available, 0)::int AS available, COALESCE(b.expired, 0)::int AS expired,
            COALESCE(b.flags, 0)::int AS flags, b.next_expiry,
            (SELECT COALESCE(sum(days), 0) FROM employee_rotation_ledger l WHERE l.employee_id = e.id) AS legacy_days
       FROM employees e
       LEFT JOIN sites s ON s.id = e.primary_site_id
       LEFT JOIN rotation_enrollments re ON re.employee_id = e.id AND re.ended_on IS NULL
       LEFT JOIN rotation_policies p ON p.id = re.policy_id
       LEFT JOIN LATERAL (
         SELECT sum(l.amount_units) FILTER (WHERE l.reversed_at IS NULL) AS earned,
                sum(l.amount_units - COALESCE(a.used, 0)) FILTER (WHERE l.reversed_at IS NULL AND l.earned_on <= $2 AND (l.expires_on IS NULL OR l.expires_on > $2)) AS available,
                sum(l.amount_units - COALESCE(a.used, 0)) FILTER (WHERE l.reversed_at IS NULL AND l.expires_on <= $2) AS expired,
                count(*) FILTER (WHERE l.needs_reconciliation AND l.reconciliation_resolved_at IS NULL) AS flags,
                min(l.expires_on) FILTER (WHERE l.reversed_at IS NULL AND l.expires_on > $2 AND l.amount_units > COALESCE(a.used, 0)) AS next_expiry
           FROM entitlement_lots l
           LEFT JOIN LATERAL (SELECT sum(amount_units) AS used FROM entitlement_allocations WHERE lot_id = l.id AND state = 'ACTIVE') a ON true
          WHERE l.employee_id = e.id AND l.module = 'ROTATION') b ON true
      WHERE e.status = 'ACTIVE' AND ($1::uuid IS NULL OR e.primary_site_id = $1)
        AND ($3::text IS NULL OR e.full_legal_name ILIKE '%' || $3 || '%' OR e.employee_code ILIKE '%' || $3 || '%')
      ORDER BY e.full_legal_name LIMIT 500`,
    [siteId, d, input.search ?? null]);
  const setupOf = (r) => (!r.enrollment_id ? "NOT_ENROLLED" : !r.opening_confirmed_at ? "OPENING_PENDING" : "ACTIVE");
  return rows
    .map((r) => ({ employeeId: r.id, employeeCode: r.employee_code, name: r.full_legal_name, siteName: r.site_name, policyName: r.policy_name,
      accrualFrom: r.accrual_from, setup: setupOf(r), earnedDays: toDays(r.earned), availableDays: toDays(r.available),
      expiredDays: toDays(r.expired), reconciliationFlags: r.flags, nextExpiry: r.next_expiry, legacyDays: Number(r.legacy_days) }))
    .filter((r) => !input.setup || (input.setup === "RECONCILIATION" ? r.reconciliationFlags > 0 || (r.legacyDays !== 0 && r.setup !== "ACTIVE") : r.setup === input.setup));
}

export async function runAccrualFor(actor, employeeId) {
  const employee = await employeeFor(actor, employeeId, "rotation.assign");
  if ((await accrualState(employee)) !== "ACTIVE") throw new ConflictError("Attendance-based accrual is paused: Attendance isn't available for this employee's site.");
  return recomputeEmployee(employee.id);
}

// ── Opening balance import (preview, then apply atomically) ─────────────────

export const openingTemplate = () => template("Leave blank or write 'Rotation'.");

export async function importOpening(actor, buffer, { apply }) {
  if (!actor.permissions.has("rotation.opening_balance.manage")) throw new ForbiddenError();
  const rows = await parseOpeningWorkbook(buffer);
  const employees = await employeesByCode([...new Set(rows.map((r) => r.employeeCode))], employeeSiteFilter(actor));
  const { rows: enrollments } = await pool.query(
    "SELECT employee_id, opening_confirmed_at FROM rotation_enrollments WHERE ended_on IS NULL AND employee_id = ANY($1::uuid[])",
    [[...employees.values()].map((e) => e.id)]);
  const open = new Map(enrollments.map((e) => [e.employee_id, e]));
  flagDuplicates(rows, (r) => `${r.employeeCode}|${r.days}|${r.earnedOn}|${r.expiresOn}`);
  for (const r of rows) {
    const employee = employees.get(r.employeeCode);
    r.name = employee?.full_legal_name ?? null;
    if (r.category && r.category.toLowerCase() !== "rotation") r.errors.push("Category must be blank or 'Rotation' in a rotation import.");
    if (!employee) { r.errors.push("Unknown Employee ID (or outside your site)."); continue; }
    if (employee.id === actor.employeeId) r.errors.push("You can't record your own opening balance.");
    const enrollment = open.get(employee.id);
    if (!enrollment) r.errors.push("Assign a rotation policy to this employee first.");
    else if (enrollment.opening_confirmed_at) r.errors.push("Opening balance already confirmed; use an adjustment.");
  }
  const valid = rows.every((r) => r.errors.length === 0);
  const preview = { valid, rows: rows.map(({ rowNumber, employeeCode, name, days, earnedOn, expiresOn, source, errors }) =>
    ({ rowNumber, employeeCode, name, days, earnedOn, expiresOn, source, errors })),
  employees: new Set(rows.map((r) => r.employeeCode)).size, totalDays: rows.reduce((s, r) => s + (Number.isFinite(r.days) ? r.days : 0), 0) };
  if (!apply) return preview;
  if (!valid) throw new ValidationError("Fix the highlighted rows before importing.", preview);
  return withTransaction(async (client) => {
    const byEmployee = Map.groupBy(rows, (r) => r.employeeCode);
    for (const [code, group] of byEmployee) {
      const employee = employees.get(code);
      await lockLedger(client, employee.id, "ROTATION");
      const current = (await client.query("SELECT opening_confirmed_at FROM rotation_enrollments WHERE employee_id = $1 AND ended_on IS NULL FOR UPDATE", [employee.id])).rows[0];
      if (!current || current.opening_confirmed_at) throw new ConflictError(`Employee ${code} changed since the preview. Preview again.`);
      await recordOpeningLots(client, { actorId: actor.id, employeeId: employee.id, module: "ROTATION",
        lots: group.filter((r) => r.days > 0).map((r) => ({ days: r.days, earnedOn: r.earnedOn, expiresOn: r.expiresOn, source: r.source, reason: r.reason })) });
      await client.query("UPDATE rotation_enrollments SET opening_confirmed_at = CURRENT_TIMESTAMP, opening_confirmed_by_user_id = $2, revision = revision + 1 WHERE employee_id = $1", [employee.id, actor.id]);
      await recordHistory(client, { employeeId: employee.id, eventType: "ROTATION_OPENING_CONFIRMED", actorUserId: actor.id,
        summary: { lots: group.length, days: group.reduce((s, r) => s + r.days, 0), imported: true } });
      await recomputeEmployee(employee.id, { client });
    }
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "ENTITLEMENT_BALANCE_CHANGED",
      metadata: { module: "rotation", operation: "opening.import", rows: rows.length, employees: byEmployee.size } });
    return { imported: rows.length, employees: byEmployee.size };
  });
}

export async function thresholdHistory(actor, policyId) {
  if (!actor.permissions.has("rotation.manage")) throw new ForbiddenError();
  const { rows } = await pool.query(`SELECT a.created_at, u.full_name AS actor,
      a.metadata->'before'->>'approachingPercent' AS before,
      a.metadata->'after'->>'approachingPercent' AS after
    FROM governance_audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.action = 'ENTITLEMENT_CONFIGURATION_CHANGED'
      AND a.metadata->>'module' = 'rotation' AND a.metadata->>'policyId' = $1
      AND a.metadata->'after' ? 'approachingPercent'
    ORDER BY a.created_at DESC, a.id DESC LIMIT 100`, [policyId]);
  return rows;
}
