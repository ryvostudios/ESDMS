import { z } from "zod";
import pool from "../../config/database.js";
import { addDays, addMonths, toUnits } from "../../shared/entitlements/ledger.js";
import { ValidationError } from "../../shared/errors/app-error.js";

// Leave category rules (docs/v2/ENTITLEMENTS.md §6). No allowance, statutory
// entitlement or year basis is assumed: every value is HR-configured.

export const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.valueOf()) && d.toISOString().slice(0, 10) === v;
}, "Invalid date.");
const days = (max) => z.number().min(0).max(max).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-9, "Use at most two decimals.");

export const versionSchema = z.object({
  effectiveFrom: DATE,
  metered: z.boolean(),
  annualAllowanceDays: days(366).nullable().default(null),
  allocationBasis: z.enum(["CALENDAR_YEAR", "ANNIVERSARY"]).default("CALENDAR_YEAR"),
  dayCounting: z.enum(["CALENDAR", "WORKING"]).default("CALENDAR"),
  weeklyOffDays: z.array(z.number().int().min(1).max(7)).max(7).default([]),
  excludePublicHolidays: z.boolean().default(false),
  halfDayAllowed: z.boolean().default(false),
  paid: z.boolean().default(true),
  requiresDocument: z.boolean().default(false),
  requiresReason: z.boolean().default(false),
  employmentTypeIds: z.array(z.string().uuid()).max(50).nullable().default(null),
  carryForward: z.boolean().default(true),
  expiryMonths: z.number().int().min(1).max(120).nullable().default(12),
  notes: z.string().trim().max(1000).optional(),
}).strict().refine((v) => !v.metered || v.annualAllowanceDays !== null, { message: "A limited-balance category needs an annual allowance (0 is allowed).", path: ["annualAllowanceDays"] });

export function parse(schema, input, message = "Invalid leave request.") {
  const result = schema.safeParse(input ?? {});
  if (!result.success) throw new ValidationError(message, z.flattenError(result.error));
  return result.data;
}

export function versionOn(versions, date) {
  let found = null;
  for (const v of versions) if (v.effective_from <= date) found = v;
  return found;
}

export function versionView(v) {
  if (!v) return null;
  return {
    id: v.id, version: v.version, effectiveFrom: v.effective_from, metered: v.metered,
    annualAllowanceDays: v.annual_allowance_units === null ? null : v.annual_allowance_units / 100,
    allocationBasis: v.allocation_basis, dayCounting: v.day_counting, weeklyOffDays: v.weekly_off_days,
    excludePublicHolidays: v.exclude_public_holidays, halfDayAllowed: v.half_day_allowed, paid: v.paid,
    requiresDocument: v.requires_document, requiresReason: v.requires_reason, employmentTypeIds: v.employment_type_ids,
    carryForward: v.carry_forward, expiryMonths: v.expiry_months, notes: v.notes,
  };
}

const isoWeekday = (date) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

// Public holidays from the company calendar (kept by Attendance; read as
// reference data, company-wide plus the employee's site).
export async function holidaysBetween(siteId, from, to, executor = pool) {
  const { rows } = await executor.query(
    "SELECT holiday_date FROM public_holidays WHERE is_active AND holiday_date BETWEEN $1 AND $2 AND (site_id IS NULL OR site_id = $3)",
    [from, to, siteId]);
  return new Set(rows.map((r) => r.holiday_date));
}

// The chargeable days of an absence: [{ date, units }]. ROTATION requests
// and CALENDAR counting charge every day; WORKING counting skips configured
// weekly off days and, if set, public holidays.
export async function chargeableDays({ kind, version, startDate, endDate, halfDay, siteId }, executor = pool) {
  if (endDate < startDate) throw new ValidationError("End date must not be before start date.");
  const span = (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000 + 1;
  if (span > 366) throw new ValidationError("A request can cover at most one year.");
  if (halfDay) {
    if (startDate !== endDate) throw new ValidationError("A half day must start and end on the same date.");
    if (kind !== "LEAVE" || !version?.half_day_allowed) throw new ValidationError("Half days aren't allowed for this category.");
  }
  const out = [];
  const holidays = kind === "LEAVE" && version?.day_counting === "WORKING" && version.exclude_public_holidays
    ? await holidaysBetween(siteId, startDate, endDate, executor) : new Set();
  for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
    if (kind === "LEAVE" && version?.day_counting === "WORKING") {
      if (version.weekly_off_days.includes(isoWeekday(d)) || holidays.has(d)) continue;
    }
    out.push({ date: d, units: halfDay ? 50 : 100 });
  }
  if (!out.length) throw new ValidationError("These dates contain no chargeable days for this category.");
  return out;
}

// Entitlement period for an allocation: calendar year, or the employee's
// joining anniversary year, containing `date`.
export function allocationPeriod(version, date, joiningDate) {
  const year = Number(date.slice(0, 4));
  let start;
  if (version.allocation_basis === "ANNIVERSARY") {
    start = addMonths(joiningDate, (year - Number(joiningDate.slice(0, 4))) * 12);
    if (start > date) start = addMonths(joiningDate, (year - 1 - Number(joiningDate.slice(0, 4))) * 12);
  } else start = `${year}-01-01`;
  const next = addMonths(start, 12);
  // Without carry-forward, the allocation ends with its period.
  const expiresOn = !version.carry_forward ? next : version.expiry_months ? addMonths(start, version.expiry_months) : null;
  return { start, next, expiresOn };
}

export const toVersionRow = (v) => ({
  ...v,
  annualAllowanceUnits: v.annualAllowanceDays === null ? null : toUnits(v.annualAllowanceDays),
});
