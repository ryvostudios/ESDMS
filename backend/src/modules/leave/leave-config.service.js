import { runBulk } from "../../shared/entitlements/bulk.js";
import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { adjust, balance, insertLot, ledgerHistory, lockLedger, recordOpeningLots, toDays, toUnits } from "../../shared/entitlements/ledger.js";
import { employeesByCode, flagDuplicates, parseOpeningWorkbook, template } from "../../shared/entitlements/opening-import.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { notifyUsers } from "../../shared/notifications/notify.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";
import { getEmployee } from "../employees/employees.service.js";
import { recordHistory } from "../workforce/business-history.repository.js";
import { assertEmployeeManageable, employeeSiteFilter } from "../workforce/workforce.authorization.js";
import { DATE, allocationPeriod, parse, toVersionRow, versionOn, versionSchema, versionView } from "./leave.policy.js";

// Leave categories, their versioned rules, allocation, opening balances,
// adjustments and balances (docs/v2/ENTITLEMENTS.md §6, §9).

const today = () => currentDateInAppTimezone();
const isSelf = (actor, employeeId) => Boolean(actor.employeeId) && actor.employeeId === employeeId;
const reason = z.string().trim().min(3).max(500);
export const VIEW = ["leave.view", "leave.review", "leave.review_department", "leave.approve", "leave.manage"];

export async function typeVersions(executor, typeId) {
  return (await executor.query("SELECT * FROM leave_type_versions WHERE leave_type_id = $1 ORDER BY effective_from", [typeId])).rows;
}

// ── Leave types ─────────────────────────────────────────────────────────────

export async function listTypes(actor) {
  const manage = actor.permissions.has("leave.manage");
  const { rows: types } = await pool.query(
    `SELECT id, name, requires_document, tracks_balance, description, is_active FROM leave_types
      ${manage ? "" : "WHERE is_active"} ORDER BY name`);
  const { rows: versions } = await pool.query("SELECT * FROM leave_type_versions ORDER BY leave_type_id, effective_from");
  const d = today();
  return types.map((t) => {
    const own = versions.filter((v) => v.leave_type_id === t.id);
    return { ...t, currentVersion: versionView(versionOn(own, d) ?? own[0] ?? null), versions: manage ? own.map(versionView) : undefined };
  });
}

async function insertVersion(client, typeId, input, actor) {
  const v = toVersionRow(parse(versionSchema, input, "Invalid leave category rules."));
  if (v.effectiveFrom < today()) throw new ValidationError("Rules can't take effect in the past. Choose today or a later date.");
  const { rows: [{ next }] } = await client.query("SELECT COALESCE(max(version), 0) + 1 AS next FROM leave_type_versions WHERE leave_type_id = $1", [typeId]);
  const { rows: [row] } = await client.query(
    `INSERT INTO leave_type_versions (leave_type_id, version, effective_from, metered, annual_allowance_units, allocation_basis, day_counting,
        weekly_off_days, exclude_public_holidays, half_day_allowed, paid, requires_document, requires_reason, employment_type_ids,
        carry_forward, expiry_months, notes, created_by_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     ON CONFLICT (leave_type_id, effective_from) DO NOTHING RETURNING *`,
    [typeId, next, v.effectiveFrom, v.metered, v.annualAllowanceUnits, v.allocationBasis, v.dayCounting, v.weeklyOffDays,
      v.excludePublicHolidays, v.halfDayAllowed, v.paid, v.requiresDocument, v.requiresReason, v.employmentTypeIds,
      v.carryForward, v.expiryMonths, v.notes ?? null, actor.id]);
  if (!row) throw new ConflictError("This category already has rules starting on that date.");
  // Keep the legacy flags in step for older screens.
  await client.query("UPDATE leave_types SET requires_document = $2, tracks_balance = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
    [typeId, v.requiresDocument, v.metered]);
  return row;
}

const audit = (client, actor, metadata) => recordGovernanceAudit(client, { actorUserId: actor.id, action: "ENTITLEMENT_CONFIGURATION_CHANGED", metadata: { module: "leave", ...metadata } });

const typeSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).optional(),
  requiresDocument: z.boolean().optional(),
  tracksBalance: z.boolean().optional(),
  version: z.unknown().optional(),
}).strict();

export async function createType(actor, body) {
  const input = parse(typeSchema, body, "Invalid leave category.");
  return withTransaction(async (client) => {
    const { rows: [type] } = await client.query(
      "INSERT INTO leave_types (name, requires_document, tracks_balance, description) VALUES ($1,$2,$3,$4) RETURNING id, name, requires_document, tracks_balance, description, is_active",
      [input.name, input.requiresDocument ?? false, input.tracksBalance ?? false, input.description ?? null]).catch((e) => {
      if (e.code === "23505") throw new ConflictError("A leave category with this name already exists.");
      throw e;
    });
    const version = input.version ? await insertVersion(client, type.id, input.version, actor) : null;
    await audit(client, actor, { operation: "type.create", leaveTypeId: type.id, name: type.name, version: versionView(version) });
    return { ...type, currentVersion: versionView(version) };
  });
}

export async function addVersion(actor, typeId, body) {
  return withTransaction(async (client) => {
    const type = (await client.query("SELECT * FROM leave_types WHERE id = $1 FOR UPDATE", [typeId])).rows[0];
    if (!type) throw new NotFoundError("Leave category not found.");
    if (!type.is_active) throw new ConflictError("Restore this category before changing its rules.");
    const version = await insertVersion(client, typeId, body, actor);
    await audit(client, actor, { operation: "type.version", leaveTypeId: typeId, version: versionView(version) });
    return versionView(version);
  });
}

const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  isActive: z.boolean().optional(),
}).strict();

// Archiving keeps every submitted and approved request, and every balance.
export async function updateType(actor, typeId, body) {
  const input = parse(updateSchema, body, "Invalid leave category.");
  return withTransaction(async (client) => {
    const type = (await client.query("SELECT * FROM leave_types WHERE id = $1 FOR UPDATE", [typeId])).rows[0];
    if (!type) throw new NotFoundError("Leave type not found.");
    const { rows: [updated] } = await client.query(
      `UPDATE leave_types SET name = COALESCE($2, name), description = CASE WHEN $4 THEN $3 ELSE description END,
              is_active = COALESCE($5, is_active), updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 RETURNING id, name, requires_document, tracks_balance, description, is_active`,
      [typeId, input.name ?? null, input.description ?? null, "description" in input, input.isActive ?? null]);
    await audit(client, actor, { operation: "type.update", leaveTypeId: typeId, before: { name: type.name, isActive: type.is_active }, after: { name: updated.name, isActive: updated.is_active } });
    return updated;
  });
}

// ── Allocation (preview, then apply; idempotent per employee and period) ────

const allocationSchema = z.object({
  leaveTypeId: z.string().uuid(),
  periodDate: DATE,
  employeeIds: z.array(z.string().uuid()).max(2000).optional(),
  siteId: z.string().uuid().optional(),
}).strict();

const currentEmploymentType = `(SELECT ea.employment_type_id FROM employment_assignments ea WHERE ea.employee_id = e.id AND ea.effective_date <= $2
   ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1)`;

export async function allocate(actor, body, { apply }) {
  const input = parse(allocationSchema, body, "Invalid allocation.");
  if (!actor.permissions.has("leave.allocate")) throw new ForbiddenError();
  const scope = employeeSiteFilter(actor);
  if (scope && input.siteId && input.siteId !== scope) throw new ForbiddenError("Allocation is limited to your assigned site.");
  const versions = await typeVersions(pool, input.leaveTypeId);
  const version = versionOn(versions, input.periodDate);
  if (!version) throw new ValidationError("This category has no rules in force on that date. Configure its rules first.");
  if (!version.metered) throw new ValidationError("This category isn't limited-balance, so it has nothing to allocate.");
  const { rows: employees } = await pool.query(
    `SELECT e.id, e.employee_code, e.full_legal_name, e.joining_date, e.user_id, e.primary_site_id, ${currentEmploymentType} AS employment_type_id
       FROM employees e WHERE e.status = 'ACTIVE' AND ($1::uuid IS NULL OR e.primary_site_id = $1)
        AND ($3::uuid[] IS NULL OR e.id = ANY($3)) ORDER BY e.full_legal_name`,
    [scope ?? input.siteId ?? null, input.periodDate, input.employeeIds ?? null]);
  const rows = employees.map((e) => {
    const period = allocationPeriod(version, input.periodDate, e.joining_date);
    const key = `alloc:${input.leaveTypeId}:${e.id}:${period.start}`;
    let issue = null;
    if (e.id === actor.employeeId) issue = "You can't allocate your own entitlement.";
    else if (version.employment_type_ids && !version.employment_type_ids.includes(e.employment_type_id)) issue = "Not eligible (employment type).";
    else if (e.joining_date > period.next) issue = "Joins after this period.";
    return { employee: e, period, key, issue };
  });
  const { rows: existing } = await pool.query("SELECT source_key FROM entitlement_lots WHERE source_key = ANY($1)", [rows.map((r) => r.key)]);
  const done = new Set(existing.map((r) => r.source_key));
  const preview = rows.map((r) => ({
    employeeId: r.employee.id, employeeCode: r.employee.employee_code, name: r.employee.full_legal_name,
    periodStart: r.period.start, expiresOn: r.period.expiresOn, days: version.annual_allowance_units / 100,
    status: r.issue ? "SKIPPED" : done.has(r.key) ? "ALREADY_ALLOCATED" : version.annual_allowance_units === 0 ? "ZERO_ALLOWANCE" : "WILL_ALLOCATE",
    note: r.issue,
  }));
  if (!apply) return { version: versionView(version), rows: preview };
  return withTransaction(async (client) => {
    let created = 0;
    for (const r of rows) {
      if (r.issue || done.has(r.key) || version.annual_allowance_units === 0) continue;
      await lockLedger(client, r.employee.id, "LEAVE");
      const lot = await insertLot(client, {
        employeeId: r.employee.id, module: "LEAVE", leaveTypeId: input.leaveTypeId, amountUnits: version.annual_allowance_units,
        earnedOn: r.period.start, expiresOn: r.period.expiresOn, sourceType: "ALLOCATION", sourceKey: r.key,
        leaveTypeVersionId: version.id, reason: `Allocation for the period starting ${r.period.start}.`, actorId: actor.id,
      });
      if (!lot) continue;
      created += 1;
      await notifyUsers(client, [r.employee.user_id], { eventType: "LEAVE_ENTITLEMENT_ALLOCATED", entityType: "LEAVE_ENTITLEMENT", entityId: lot.id,
        siteId: r.employee.primary_site_id, key: `leave-allocated:${lot.id}`, payload: { days: lot.amount_units / 100, earnedOn: lot.earned_on, expiresOn: lot.expires_on } });
    }
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "ENTITLEMENT_BALANCE_CHANGED",
      metadata: { module: "leave", operation: "allocate", leaveTypeId: input.leaveTypeId, periodDate: input.periodDate, created } });
    return { created, rows: preview };
  });
}

// ── Balances ────────────────────────────────────────────────────────────────

async function employeeFor(actor, employeeId, managePermission = null) {
  const employee = await getEmployee(actor, employeeId);
  if (managePermission) {
    if (isSelf(actor, employee.id)) throw new ForbiddenError("You can't administer your own leave entitlement.");
    assertEmployeeManageable(actor, employee, managePermission);
  } else if (isSelf(actor, employee.id)) {
    if (!actor.permissions.has("leave.self.view")) throw new ForbiddenError();
  } else {
    if (!VIEW.some((p) => actor.permissions.has(p))) throw new ForbiddenError();
    const scope = employeeSiteFilter(actor);
    if (scope && scope !== employee.primary_site_id) throw new NotFoundError("Employee not found.");
  }
  return employee;
}

export async function balances(actor, employeeId) {
  const employee = await employeeFor(actor, employeeId);
  const d = today();
  const types = await listTypes({ permissions: new Set() });
  const { rows: pending } = await pool.query(
    `SELECT leave_type_id, sum(duration_units)::int AS units FROM leave_requests
      WHERE employee_id = $1 AND kind = 'LEAVE' AND status IN ('SUBMITTED','INFO_REQUESTED') GROUP BY leave_type_id`, [employee.id]);
  const pendingBy = new Map(pending.map((p) => [p.leave_type_id, p.units]));
  const out = [];
  for (const t of types) {
    const v = t.currentVersion;
    const b = await balance(pool, { employeeId: employee.id, module: "LEAVE", leaveTypeId: t.id, today: d });
    const row = { leaveTypeId: t.id, name: t.name, description: t.description, rules: v, pendingDays: toDays(pendingBy.get(t.id) ?? 0) };
    if (!v) row.setup = "NOT_CONFIGURED";
    else if (!v.metered) row.setup = "UNMETERED";
    else if (!b.lots.length) row.setup = "NO_ENTITLEMENT_YET";
    else row.setup = "ACTIVE";
    if (b.lots.length) {
      Object.assign(row, { earnedDays: toDays(b.earned), availableDays: toDays(b.available), reservedDays: toDays(b.reserved), usedDays: toDays(b.used),
        expiredDays: toDays(b.expired), nextExpiry: b.nextExpiry && { date: b.nextExpiry.date, days: toDays(b.nextExpiry.units) }, needsReconciliation: b.needsReconciliation });
    }
    out.push(row);
  }
  return out;
}

export async function ledger(actor, employeeId, leaveTypeId) {
  const employee = await employeeFor(actor, employeeId);
  if (!z.string().uuid().safeParse(leaveTypeId).success) throw new ValidationError("Choose a leave category.");
  const h = await ledgerHistory(pool, { employeeId: employee.id, module: "LEAVE", leaveTypeId });
  const self = isSelf(actor, employee.id);
  return {
    lots: h.lots.map((l) => ({ id: l.id, sourceType: l.source_type, days: toDays(l.amount_units), remainingDays: toDays(l.remaining_units),
      earnedOn: l.earned_on, expiresOn: l.expires_on, reason: l.reason, sourceReference: self ? undefined : l.source_reference, reversedAt: l.reversed_at })),
    consumption: h.allocations.map((a) => ({ id: a.id, lotId: a.lot_id, days: toDays(a.amount_units), absenceDate: a.absence_date, requestId: a.request_id,
      adjustmentId: a.adjustment_id, state: a.state, releasedAt: a.released_at })),
    adjustments: h.adjustments.map((a) => ({ id: a.id, direction: a.direction, days: toDays(a.amount_units), effectiveDate: a.effective_date, reason: a.reason,
      balanceBeforeDays: toDays(a.balance_before_units), balanceAfterDays: toDays(a.balance_after_units), actorName: self ? undefined : a.actor_name, createdAt: a.created_at })),
  };
}

// ── Opening balances and adjustments ────────────────────────────────────────

const openingSchema = z.object({
  leaveTypeId: z.string().uuid(),
  lots: z.array(z.object({ days: z.number().positive().max(3660), earnedOn: DATE, expiresOn: DATE.nullable(), source: z.string().trim().min(2).max(200), reason }).strict()).min(1).max(50),
}).strict();

async function meteredType(executor, leaveTypeId) {
  const type = (await executor.query("SELECT * FROM leave_types WHERE id = $1", [leaveTypeId])).rows[0];
  if (!type) throw new ValidationError("Choose a leave category.");
  const v = versionOn(await typeVersions(executor, leaveTypeId), today());
  if (!v?.metered) throw new ValidationError("Balances only apply to limited-balance categories with configured rules.");
  return type;
}

export async function recordOpening(actor, employeeId, body) {
  const input = parse(openingSchema, body, "Invalid opening balance.");
  const employee = await employeeFor(actor, employeeId, "leave.opening_balance.manage");
  return withTransaction(async (client) => {
    await meteredType(client, input.leaveTypeId);
    await lockLedger(client, employee.id, "LEAVE");
    await recordOpeningLots(client, { actorId: actor.id, employeeId: employee.id, module: "LEAVE", leaveTypeId: input.leaveTypeId, lots: input.lots });
    const total = input.lots.reduce((s, l) => s + toUnits(l.days), 0);
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: employee.id, action: "ENTITLEMENT_BALANCE_CHANGED",
      metadata: { module: "leave", operation: "opening", leaveTypeId: input.leaveTypeId, lots: input.lots.length, days: toDays(total) } });
    await recordHistory(client, { employeeId: employee.id, eventType: "LEAVE_OPENING_RECORDED", actorUserId: actor.id,
      summary: { leaveTypeId: input.leaveTypeId, days: toDays(total) } });
    return { recorded: input.lots.length, days: toDays(total) };
  });
}

const adjustSchema = z.object({
  leaveTypeId: z.string().uuid(),
  days: z.number().refine((n) => n !== 0 && Math.abs(n) <= 3660, "Adjustment cannot be zero."),
  reason,
  effectiveDate: DATE,
  expiresOn: DATE.nullable().optional(),
}).strict();

export async function adjustBalance(actor, employeeId, body) {
  const input = parse(adjustSchema, body, "Invalid adjustment.");
  const employee = await employeeFor(actor, employeeId, "leave.adjust");
  return withTransaction((client) => applyLeaveAdjustment(client, actor, employee, input));
}

async function applyLeaveAdjustment(client, actor, employee, input) {
    await meteredType(client, input.leaveTypeId);
    const a = await adjust(client, { employeeId: employee.id, module: "LEAVE", leaveTypeId: input.leaveTypeId, direction: input.days > 0 ? "CREDIT" : "DEBIT",
      amountUnits: toUnits(Math.abs(input.days)), effectiveDate: input.effectiveDate, reason: input.reason, expiresOn: input.expiresOn ?? null, actorId: actor.id, today: today() });
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetEmployeeId: employee.id, action: "ENTITLEMENT_BALANCE_CHANGED",
      metadata: { module: "leave", operation: "adjust", leaveTypeId: input.leaveTypeId, adjustmentId: a.id, days: input.days } });
    await recordHistory(client, { employeeId: employee.id, eventType: "LEAVE_BALANCE_ADJUSTED", actorUserId: actor.id,
      summary: { leaveTypeId: input.leaveTypeId, days: input.days, reason: input.reason, balanceBefore: toDays(a.balance_before_units), balanceAfter: toDays(a.balance_after_units) } });
    await notifyUsers(client, [employee.user_id], { eventType: "ENTITLEMENT_ADJUSTED", entityType: "LEAVE_ENTITLEMENT", entityId: a.id,
      siteId: employee.primary_site_id, key: `leave-adjusted:${a.id}`, payload: { days: input.days } });
    return { id: a.id, direction: a.direction, days: toDays(a.amount_units), balanceBeforeDays: toDays(a.balance_before_units), balanceAfterDays: toDays(a.balance_after_units) };
}

// V2.1 Phase D: the same adjustment for many employees (preview, then apply).
const bulkAdjustSchema = z.object({
  employeeIds: z.array(z.string().uuid()).min(1).max(200),
  leaveTypeId: z.string().uuid(),
  days: z.number().refine((n) => n !== 0 && Math.abs(n) <= 3660, "Adjustment cannot be zero."),
  reason,
  effectiveDate: DATE,
  expiresOn: DATE.nullable().optional(),
  apply: z.boolean().default(false),
}).strict();

export async function bulkAdjust(actor, body) {
  const input = parse(bulkAdjustSchema, body, "Invalid bulk adjustment.");
  const unique = [...new Set(input.employeeIds)];
  return runBulk(unique, async (client, employeeId) => {
    const employee = await employeeFor(actor, employeeId, "leave.adjust");
    const result = await applyLeaveAdjustment(client, actor, employee, input);
    return { employeeId, name: employee.full_legal_name, balanceBeforeDays: result.balanceBeforeDays, balanceAfterDays: result.balanceAfterDays };
  }, { apply: input.apply });
}

export const openingTemplate = () => template("The leave category name exactly as it appears in D-SET (limited-balance categories only).");

export async function importOpening(actor, buffer, { apply }) {
  if (!actor.permissions.has("leave.opening_balance.manage")) throw new ForbiddenError();
  const rows = await parseOpeningWorkbook(buffer);
  const employees = await employeesByCode([...new Set(rows.map((r) => r.employeeCode))], employeeSiteFilter(actor));
  const types = new Map((await listTypes({ permissions: new Set() })).filter((t) => t.currentVersion?.metered).map((t) => [t.name.toLowerCase(), t]));
  const { rows: existing } = await pool.query("SELECT source_key FROM entitlement_lots WHERE source_type = 'OPENING_BALANCE' AND module = 'LEAVE'");
  const already = new Set(existing.map((r) => r.source_key));
  flagDuplicates(rows, (r) => `${r.employeeCode}|${r.category.toLowerCase()}|${r.days}|${r.earnedOn}|${r.expiresOn}`);
  for (const r of rows) {
    const employee = employees.get(r.employeeCode);
    const type = types.get(r.category.toLowerCase());
    r.name = employee?.full_legal_name ?? null;
    if (!employee) r.errors.push("Unknown Employee ID (or outside your site).");
    else if (employee.id === actor.employeeId) r.errors.push("You can't record your own opening balance.");
    if (!type) r.errors.push("Unknown or unlimited leave category.");
    if (r.days === 0) r.errors.push("Leave opening balances must be more than 0 days.");
    if (employee && type && Number.isFinite(r.days)) {
      r.key = `open:LEAVE:${employee.id}:${type.id}:${r.earnedOn}:${toUnits(r.days)}:${r.expiresOn ?? "-"}`;
      if (already.has(r.key)) r.errors.push("Already recorded.");
    }
    r.type = type;
    r.employee = employee;
  }
  const valid = rows.every((r) => r.errors.length === 0);
  const preview = { valid, rows: rows.map(({ rowNumber, employeeCode, name, category, days, earnedOn, expiresOn, source, errors }) => ({ rowNumber, employeeCode, name, category, days, earnedOn, expiresOn, source, errors })) };
  if (!apply) return preview;
  if (!valid) throw new ValidationError("Fix the highlighted rows before importing.", preview);
  return withTransaction(async (client) => {
    for (const r of rows) {
      await lockLedger(client, r.employee.id, "LEAVE");
      await recordOpeningLots(client, { actorId: actor.id, employeeId: r.employee.id, module: "LEAVE", leaveTypeId: r.type.id,
        lots: [{ days: r.days, earnedOn: r.earnedOn, expiresOn: r.expiresOn, source: r.source, reason: r.reason }] });
    }
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "ENTITLEMENT_BALANCE_CHANGED", metadata: { module: "leave", operation: "opening.import", rows: rows.length } });
    return { imported: rows.length };
  });
}

// HR overview of leave balances for one category.
export async function balanceList(actor, query) {
  const input = parse(z.object({ leaveTypeId: z.string().uuid(), siteId: z.string().uuid().optional(), search: z.string().trim().max(100).optional() }).strict(), query, "Invalid filters.");
  if (!["leave.view", "leave.review", "leave.approve", "leave.allocate"].some((p) => actor.permissions.has(p))) throw new ForbiddenError();
  const scope = employeeSiteFilter(actor);
  if (scope && input.siteId && input.siteId !== scope) throw new ForbiddenError("Balances are limited to your assigned site.");
  const d = today();
  const { rows } = await pool.query(
    `SELECT e.id, e.employee_code, e.full_legal_name,
            COALESCE(sum(l.amount_units) FILTER (WHERE l.reversed_at IS NULL), 0)::int AS earned,
            COALESCE(sum(l.amount_units - COALESCE(a.used, 0)) FILTER (WHERE l.reversed_at IS NULL AND l.earned_on <= $3 AND (l.expires_on IS NULL OR l.expires_on > $3)), 0)::int AS available,
            COALESCE(sum(l.amount_units - COALESCE(a.used, 0)) FILTER (WHERE l.reversed_at IS NULL AND l.expires_on <= $3), 0)::int AS expired,
            min(l.expires_on) FILTER (WHERE l.reversed_at IS NULL AND l.expires_on > $3 AND l.amount_units > COALESCE(a.used, 0)) AS next_expiry,
            (SELECT COALESCE(sum(duration_units), 0)::int FROM leave_requests r WHERE r.employee_id = e.id AND r.leave_type_id = $2 AND r.status IN ('SUBMITTED','INFO_REQUESTED')) AS pending
       FROM employees e
       LEFT JOIN entitlement_lots l ON l.employee_id = e.id AND l.module = 'LEAVE' AND l.leave_type_id = $2
       LEFT JOIN LATERAL (SELECT sum(amount_units) AS used FROM entitlement_allocations WHERE lot_id = l.id AND state = 'ACTIVE') a ON true
      WHERE e.status = 'ACTIVE' AND ($1::uuid IS NULL OR e.primary_site_id = $1)
        AND ($4::text IS NULL OR e.full_legal_name ILIKE '%' || $4 || '%' OR e.employee_code ILIKE '%' || $4 || '%')
      GROUP BY e.id ORDER BY e.full_legal_name LIMIT 500`,
    [scope ?? input.siteId ?? null, input.leaveTypeId, d, input.search ?? null]);
  return rows.map((r) => ({ employeeId: r.id, employeeCode: r.employee_code, name: r.full_legal_name, earnedDays: toDays(r.earned),
    availableDays: toDays(r.available), expiredDays: toDays(r.expired), pendingDays: toDays(r.pending), nextExpiry: r.next_expiry }));
}

// Reminder thresholds (days before expiry) — HR-configurable.
export async function getSettings() {
  const row = (await pool.query("SELECT expiry_reminder_days, upcoming_absence_reminders, revision FROM entitlement_settings")).rows[0];
  return { expiryReminderDays: row.expiry_reminder_days, upcomingAbsenceReminders: row.upcoming_absence_reminders, revision: row.revision };
}

export async function updateSettings(actor, body) {
  const input = parse(z.object({ expiryReminderDays: z.array(z.number().int().min(1).max(365)).max(5), upcomingAbsenceReminders: z.boolean(), revision: z.number().int().min(1) }).strict(), body, "Invalid settings.");
  return withTransaction(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE entitlement_settings SET expiry_reminder_days = $1, upcoming_absence_reminders = $2, revision = revision + 1,
              updated_by_user_id = $3, updated_at = CURRENT_TIMESTAMP WHERE revision = $4`,
      [[...new Set(input.expiryReminderDays)].sort((a, b) => b - a), input.upcomingAbsenceReminders, actor.id, input.revision]);
    if (!rowCount) throw new ConflictError("Someone else changed these settings. Reload and try again.");
    await audit(client, actor, { operation: "settings", ...input });
    return getSettings();
  });
}
