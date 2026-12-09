import { z } from "zod";
import pool from "../../config/database.js";
import { ValidationError } from "../../shared/errors/app-error.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";

export const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, "Invalid date.");

export function parse(schema, input) {
  const result = schema.safeParse(input ?? {});
  if (!result.success) throw new ValidationError("Invalid attendance request.", z.flattenError(result.error));
  return result.data;
}

export const today = () => currentDateInAppTimezone();

export function addDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

// Company policy with the site's override (if any) on top.
export async function effectivePolicy(siteId, executor = pool) {
  const { rows } = await executor.query(
    "SELECT * FROM attendance_policies WHERE site_id IS NULL OR site_id = $1 ORDER BY site_id NULLS FIRST",
    [siteId],
  );
  const policy = rows[rows.length - 1];
  return {
    halfDayEnabled: policy.half_day_enabled,
    correctionWindowDays: policy.correction_window_days,
    notifyOnFinalize: policy.notify_on_finalize,
    notifyMissingSubmission: policy.notify_missing_submission,
    source: policy.site_id ? "site" : "company",
    revision: policy.revision,
  };
}

// Finalized attendance older than the configured window is locked. With no
// window configured, nothing is locked by age (every change is still an
// audited amendment).
export function isLocked(policy, attendanceDate, now = today()) {
  return policy.correctionWindowDays !== null && attendanceDate < addDays(now, -policy.correctionWindowDays);
}

export async function listStatuses(executor = pool, { includeArchived = true } = {}) {
  const { rows } = await executor.query(
    `SELECT s.id, s.code, s.label, s.category, s.credit::float AS credit, s.short_code, s.leave_type_id, lt.name AS leave_type_name,
            s.is_core, s.is_active, s.sort_order
       FROM attendance_statuses s LEFT JOIN leave_types lt ON lt.id = s.leave_type_id
      WHERE $1 OR s.is_active ORDER BY s.sort_order, s.label`,
    [includeArchived],
  );
  return rows;
}

// Holidays that apply at a site in a date range (company-wide + site).
export async function holidays(siteId, from, to, executor = pool) {
  const { rows } = await executor.query(
    `SELECT holiday_date, name, site_id FROM public_holidays
      WHERE is_active AND holiday_date BETWEEN $2::date AND $3::date AND (site_id IS NULL OR site_id = $1)
      ORDER BY holiday_date`,
    [siteId, from, to],
  );
  return rows;
}

// Employees enrolled in on-site attendance on a date.
export async function enrolledOn(employeeIds, date, executor = pool) {
  if (!employeeIds.length) return new Set();
  const { rows } = await executor.query(
    `SELECT DISTINCT employee_id FROM attendance_eligibility
      WHERE employee_id = ANY($1::uuid[]) AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date)`,
    [employeeIds, date],
  );
  return new Set(rows.map((row) => row.employee_id));
}
