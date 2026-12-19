import { z } from "zod";
import { ValidationError } from "../errors/app-error.js";
import { addDays } from "../entitlements/ledger.js";
import { currentDateInAppTimezone } from "../time/app-timezone.js";

// Shared report filters (docs/v2/REPORTS.md §3). Each report declares the
// filters it supports; anything else is rejected, never silently ignored.
// Periods are calendar dates in the company timezone.

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "Invalid date");
const UUID = z.string().uuid();

export const PRESETS = Object.freeze({
  TODAY: "Today", YESTERDAY: "Yesterday", CURRENT_WEEK: "This week", PREVIOUS_WEEK: "Last week",
  CURRENT_MONTH: "This month", PREVIOUS_MONTH: "Last month", CURRENT_YEAR: "This year", PREVIOUS_YEAR: "Last year",
  NEXT_30_DAYS: "Next 30 days", NEXT_90_DAYS: "Next 90 days", CUSTOM: "Custom dates", ALL: "All records",
});

const monthStart = (d) => `${d.slice(0, 7)}-01`;
const monthEnd = (d) => addDays(`${new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 1)).toISOString().slice(0, 7)}-01`, -1);
// Weeks start on Monday.
const weekStart = (d) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

export function resolvePeriod(preset, today = currentDateInAppTimezone()) {
  switch (preset) {
    case "TODAY": return { from: today, to: today };
    case "YESTERDAY": return { from: addDays(today, -1), to: addDays(today, -1) };
    case "CURRENT_WEEK": return { from: weekStart(today), to: addDays(weekStart(today), 6) };
    case "PREVIOUS_WEEK": return { from: addDays(weekStart(today), -7), to: addDays(weekStart(today), -1) };
    case "CURRENT_MONTH": return { from: monthStart(today), to: monthEnd(today) };
    case "PREVIOUS_MONTH": { const last = addDays(monthStart(today), -1); return { from: monthStart(last), to: last }; }
    case "CURRENT_YEAR": return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    case "PREVIOUS_YEAR": { const y = Number(today.slice(0, 4)) - 1; return { from: `${y}-01-01`, to: `${y}-12-31` }; }
    case "NEXT_30_DAYS": return { from: today, to: addDays(today, 30) };
    case "NEXT_90_DAYS": return { from: today, to: addDays(today, 90) };
    case "ALL": return { from: null, to: null };
    default: return null;
  }
}

const daysInclusive = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

// Filter kinds a report may declare: { siteId: { required? }, departmentId,
// employeeId, employmentTypeId, leaveTypeId, rotationPolicyId, status: { values },
// kind: { values }, date: { required? }, period: { default, presets?, maxDays?, allowAll? } }.
const KIND = {
  siteId: () => UUID, departmentId: () => UUID, employeeId: () => UUID, employmentTypeId: () => UUID,
  leaveTypeId: () => UUID, rotationPolicyId: () => UUID, categoryId: () => UUID,
  status: (d) => z.enum(d.values), kind: (d) => z.enum(d.values), date: () => DATE,
  search: () => z.string().trim().min(1).max(80),
};
export const FILTER_KINDS = Object.freeze([...Object.keys(KIND), "period"]);

export function validateDeclaration(filters = {}) {
  for (const [key, def] of Object.entries(filters)) {
    if (!FILTER_KINDS.includes(key)) throw new Error(`Unknown filter "${key}"`);
    if (["status", "kind"].includes(key) && !(Array.isArray(def.values) && def.values.length)) throw new Error(`Filter "${key}" needs values`);
    if (key === "period" && def.default && !PRESETS[def.default]) throw new Error(`Unknown period preset ${def.default}`);
  }
}

// Returns { from, to, period, ...ids } or throws ValidationError naming the
// problem. `input.period` is a preset name; CUSTOM needs from and to.
export function parseFilters(declared = {}, input = {}, today = currentDateInAppTimezone()) {
  const shape = {};
  for (const [key, def] of Object.entries(declared)) {
    if (key === "period") continue;
    shape[key] = def.required ? KIND[key](def) : KIND[key](def).optional();
  }
  if (declared.period) {
    shape.period = z.enum(Object.keys(PRESETS)).optional();
    shape.from = DATE.optional();
    shape.to = DATE.optional();
  }
  const r = z.object(shape).strict().safeParse(Object.fromEntries(Object.entries(input ?? {}).filter(([, v]) => v !== "" && v !== null && v !== undefined)));
  if (!r.success) {
    const unknown = r.error.issues.find((i) => i.code === "unrecognized_keys");
    const LABEL = { siteId: "a site", departmentId: "a department", employeeId: "an employee", employmentTypeId: "an employment type", leaveTypeId: "a leave category",
      rotationPolicyId: "a rotation policy", categoryId: "a category", status: "a status", kind: "a type", date: "a date", from: "a start date", to: "an end date", period: "a period", search: "a search text" };
    const missing = r.error.issues.find((i) => i.code === "invalid_type" && i.input === undefined);
    const wrong = r.error.issues[0]?.path?.[0];
    const message = unknown ? `This report doesn't support the filter(s): ${unknown.keys.join(", ")}.`
      : missing ? `Choose ${LABEL[missing.path[0]] ?? missing.path[0]}.` : `Check ${LABEL[wrong] ?? "the filters"}: the value isn't valid.`;
    throw new ValidationError(message, z.flattenError(r.error));
  }
  const out = { ...r.data };
  if (declared.period) {
    const p = declared.period;
    const preset = out.period ?? (out.from || out.to ? "CUSTOM" : p.default ?? "CURRENT_MONTH");
    if (p.presets && !p.presets.includes(preset)) throw new ValidationError(`This report doesn't offer the period "${PRESETS[preset]}".`);
    let period;
    if (preset === "CUSTOM") {
      if (!out.from || !out.to) throw new ValidationError("Choose both a start and an end date.");
      period = { from: out.from, to: out.to };
    } else {
      if (out.from || out.to) throw new ValidationError("Choose either a preset period or custom dates, not both.");
      if (preset === "ALL" && !p.allowAll) throw new ValidationError("This report needs a bounded period.");
      period = resolvePeriod(preset, today);
    }
    if (period.from && period.to) {
      if (period.from > period.to) throw new ValidationError("The start date must be on or before the end date.");
      const max = p.maxDays ?? 366;
      if (daysInclusive(period.from, period.to) > max) throw new ValidationError(`Choose a period of at most ${max} days for this report.`);
    }
    Object.assign(out, period, { period: preset });
  }
  return out;
}

// Human-readable description of applied filters for workbooks and history.
export function describeFilters(f, labels = {}) {
  const parts = [];
  if (f.period) parts.push(`Period: ${f.from && f.to ? `${f.from} to ${f.to}` : PRESETS[f.period]}${f.period !== "CUSTOM" && f.period !== "ALL" ? ` (${PRESETS[f.period]})` : ""}`);
  if (f.date) parts.push(`Date: ${f.date}`);
  for (const [key, name] of [["siteId", "Site"], ["departmentId", "Department"], ["employeeId", "Employee"], ["employmentTypeId", "Employment type"], ["leaveTypeId", "Leave category"], ["rotationPolicyId", "Rotation policy"], ["categoryId", "Category"]]) {
    if (f[key]) parts.push(`${name}: ${labels[f[key]] ?? f[key]}`);
  }
  if (f.status) parts.push(`Status: ${f.status}`);
  if (f.kind) parts.push(`Type: ${f.kind}`);
  if (f.search) parts.push(`Search: ${f.search}`);
  return parts.length ? parts.join(" · ") : "No filters";
}

// Passes a module only the filters it understands (module query schemas are
// strict); `period` is the center's own field.
export const pick = (filters, keys) => Object.fromEntries(keys.filter((k) => filters[k] !== undefined && filters[k] !== null).map((k) => [k, filters[k]]));

// Providers fetch at most MAX_ROWS + 1 rows; one more than the cap means
// the request is too broad, never a silently truncated file.
export const MAX_ROWS = 50_000;
export function assertRowLimit(rows) {
  if (rows.length > MAX_ROWS) throw new ValidationError(`This report matches more than ${MAX_ROWS.toLocaleString("en-US")} rows. Narrow the filters and try again.`);
}
