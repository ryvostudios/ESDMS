import { z } from "zod";
import { ValidationError } from "../../shared/errors/app-error.js";
import { toUnits } from "../../shared/entitlements/ledger.js";

// Rotation policy rules (docs/v2/ENTITLEMENTS.md §5). Pure functions: the
// simulator, the accrual engine and the preview all use exactly this code.

export const CATEGORIES = ["PRESENT", "HALF_DAY", "PUBLIC_HOLIDAY", "LEAVE", "OFF_DUTY", "ROTATION", "ABSENT", "OTHER"];
// Suggested starting credits shown in the editor — not company policy.
export const DEFAULT_CREDITS = Object.freeze({ PRESENT: 100, HALF_DAY: 50, PUBLIC_HOLIDAY: 0, LEAVE: 0, OFF_DUTY: 0, ROTATION: 0, ABSENT: 0, OTHER: 0 });

export const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, "Invalid date.");
const days = (min, max) => z.number().min(min).max(max).refine((n) => Number.isInteger(Math.round(n * 100)) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-9, "Use at most two decimals.");

export const versionSchema = z.object({
  effectiveFrom: DATE,
  method: z.literal("COMPLETED_CYCLE").default("COMPLETED_CYCLE"),
  requiredDays: days(1, 366),
  earnedDays: days(0.5, 366),
  // Days credited (0–1) per finalized day, by attendance category.
  categoryCredits: z.partialRecord(z.enum(CATEGORIES), days(0, 1)).optional(),
  expiryMonths: z.number().int().min(1).max(120).nullable().default(12),
  maxBalanceDays: days(0.5, 3660).nullable().default(null),
  notes: z.string().trim().max(1000).optional(),
}).strict();

export function parse(schema, input) {
  if (input?.method === "PROPORTIONAL") {
    throw new ValidationError("Proportional accrual isn't supported yet: it needs a confirmed rounding rule (OPEN_DECISIONS P-03).");
  }
  const result = schema.safeParse(input ?? {});
  if (!result.success) throw new ValidationError("Invalid rotation policy.", z.flattenError(result.error));
  return result.data;
}

export function toVersionRow(input) {
  const credits = { ...DEFAULT_CREDITS };
  for (const [k, v] of Object.entries(input.categoryCredits ?? {})) credits[k] = toUnits(v);
  return {
    effectiveFrom: input.effectiveFrom,
    method: input.method,
    requiredUnits: toUnits(input.requiredDays),
    earnedUnits: toUnits(input.earnedDays),
    categoryCredits: credits,
    expiryMonths: input.expiryMonths,
    maxBalanceUnits: input.maxBalanceDays === null ? null : toUnits(input.maxBalanceDays),
    notes: input.notes ?? null,
  };
}

// The version in force on `date` (versions sorted by effective_from).
export function versionOn(versions, date) {
  let found = null;
  for (const v of versions) if (v.effective_from <= date) found = v;
  return found;
}

const creditFor = (version, category) => Number(version.category_credits?.[category] ?? 0);

// Walk finalized facts in date order and find completed cycles. Progress
// carries any surplus into the next cycle; the version in force on a day
// sets that day's credit and, on completion, the threshold and amount.
export function cyclesFrom(facts, versions) {
  let progress = 0;
  let credited = 0;
  const cycles = [];
  for (const fact of facts) {
    const version = versionOn(versions, fact.attendance_date);
    if (!version) continue;
    const credit = creditFor(version, fact.category);
    progress += credit;
    credited += credit;
    while (progress >= version.required_units) {
      progress -= version.required_units;
      cycles.push({ number: cycles.length + 1, completedOn: fact.attendance_date, version });
    }
  }
  return { cycles, progress, credited };
}

// Simulator: hypothetical finalized days per category → what the policy
// would credit. Never touches the database.
export function simulate(row, counts) {
  let credited = 0;
  for (const [category, n] of Object.entries(counts)) credited += (row.categoryCredits[category] ?? 0) * n;
  const cycles = Math.floor(credited / row.requiredUnits);
  const uncapped = cycles * row.earnedUnits;
  // Assumes nothing is taken meanwhile, so the cap applies to the total.
  const earned = row.maxBalanceUnits === null ? uncapped : Math.min(uncapped, row.maxBalanceUnits);
  const progress = credited - cycles * row.requiredUnits;
  return { creditedUnits: credited, cyclesCompleted: cycles, earnedUnits: earned, cappedUnits: uncapped - earned,
    progressUnits: progress, remainingUnits: row.requiredUnits - progress };
}

export const simulateSchema = z.object({
  version: z.record(z.string(), z.unknown()),
  counts: z.partialRecord(z.enum(CATEGORIES), z.number().int().min(0).max(3660)),
}).strict();
