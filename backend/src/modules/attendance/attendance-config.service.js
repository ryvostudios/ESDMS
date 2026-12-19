import { z } from "zod";
import pool from "../../config/database.js";
import config from "../../config/env.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { hasCompanyWideAttendance } from "./attendance.authorization.js";
import { DATE, effectivePolicy, listStatuses, parse } from "./attendance.policy.js";

// HR-managed attendance business configuration: policy, status catalogue,
// public holidays and eligibility. IT controls module availability
// separately (Module Management).

const companyWide = (actor) => actor.role === "CEO" || actor.permissions.has("attendance.view_all");
function scopeSite(actor, siteId) {
  if (siteId === null || siteId === undefined) {
    if (!companyWide(actor)) throw new ForbiddenError("Company-wide attendance settings need company-wide authority.");
    return null;
  }
  if (!companyWide(actor) && siteId !== actor.siteId) throw new ForbiddenError("You can only configure attendance for your assigned site.");
  return siteId;
}

const audit = (client, actor, metadata) =>
  recordGovernanceAudit(client, { actorUserId: actor.id, action: "ATTENDANCE_CONFIGURATION_CHANGED", metadata });

// ── Policy ────────────────────────────────────────────────────────────────
export const policySchema = z.object({
  siteId: z.string().uuid().nullable(),
  halfDayEnabled: z.boolean(),
  correctionWindowDays: z.number().int().min(0).max(366).nullable(),
  notifyOnFinalize: z.boolean(),
  notifyMissingSubmission: z.boolean(),
}).strict();

export async function getPolicy(actor, siteId) {
  const site = siteId ?? actor.siteId;
  return { siteId: site, ...(await effectivePolicy(site)) };
}

export async function updatePolicy(actor, body) {
  const input = parse(policySchema, body);
  const siteId = scopeSite(actor, input.siteId);
  return withTransaction(async (client) => {
    const target = siteId === null ? "((true)) WHERE site_id IS NULL" : "(site_id) WHERE site_id IS NOT NULL";
    await client.query(
      `INSERT INTO attendance_policies (site_id, half_day_enabled, correction_window_days, notify_on_finalize, notify_missing_submission, updated_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT ${target} DO UPDATE SET half_day_enabled = EXCLUDED.half_day_enabled,
         correction_window_days = EXCLUDED.correction_window_days, notify_on_finalize = EXCLUDED.notify_on_finalize,
         notify_missing_submission = EXCLUDED.notify_missing_submission, updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_at = CURRENT_TIMESTAMP, revision = attendance_policies.revision + 1`,
      [siteId, input.halfDayEnabled, input.correctionWindowDays, input.notifyOnFinalize, input.notifyMissingSubmission, actor.id],
    );
    await audit(client, actor, { area: "policy", siteId, ...input });
    return effectivePolicy(siteId ?? actor.siteId, client);
  });
}

// ── Statuses ──────────────────────────────────────────────────────────────
export const statusCreateSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/),
  label: z.string().trim().min(2).max(80),
  category: z.enum(["PRESENT", "ABSENT", "ROTATION", "LEAVE", "OFF_DUTY", "PUBLIC_HOLIDAY", "OTHER"]),
  credit: z.number().min(0).max(1),
  shortCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,4}$/),
  leaveTypeId: z.string().uuid().nullable().optional(),
  sortOrder: z.number().int().min(0).max(1000).default(100),
}).strict();
export const statusUpdateSchema = z.object({
  label: z.string().trim().min(2).max(80),
  credit: z.number().min(0).max(1),
  shortCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,4}$/),
  sortOrder: z.number().int().min(0).max(1000),
  isActive: z.boolean(),
}).strict();

export const statuses = () => listStatuses();

export async function createStatus(actor, body) {
  const input = parse(statusCreateSchema, body);
  if (input.leaveTypeId && input.category !== "LEAVE") throw new ValidationError("Only Leave statuses can link a leave type.");
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO attendance_statuses (code, label, category, credit, short_code, leave_type_id, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [input.code, input.label, input.category, input.credit, input.shortCode, input.leaveTypeId ?? null, input.sortOrder],
    ).catch((error) => {
      if (error.code === "23505") throw new ConflictError("A status with this code already exists.");
      if (error.code === "23503") throw new ValidationError("Unknown leave type.");
      throw error;
    });
    await audit(client, actor, { area: "status", action: "created", siteId: null, code: input.code, category: input.category });
    return { id: rows[0].id };
  });
}

// Core statuses keep their category and can't be archived; any status can be
// relabelled. Archiving keeps every historical record intact.
export async function updateStatus(actor, id, body) {
  const input = parse(statusUpdateSchema, body);
  return withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM attendance_statuses WHERE id = $1 FOR UPDATE", [id]);
    const status = rows[0];
    if (!status) throw new NotFoundError("Status not found.");
    if (status.is_core && !input.isActive) throw new ValidationError("Core statuses can't be archived.");
    if (status.category === "HALF_DAY" && input.credit !== 0.5) throw new ValidationError("Half Day always counts as half.");
    await client.query(
      "UPDATE attendance_statuses SET label = $2, credit = $3, short_code = $4, sort_order = $5, is_active = $6, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [id, input.label, input.credit, input.shortCode, input.sortOrder, input.isActive],
    );
    await audit(client, actor, { area: "status", action: "updated", siteId: null, code: status.code, ...input });
    return { id };
  });
}

// ── Public holidays ───────────────────────────────────────────────────────
export const holidaySchema = z.object({ holidayDate: DATE, name: z.string().trim().min(2).max(120), siteId: z.string().uuid().nullable() }).strict();

export async function listHolidays(actor, year) {
  const { rows } = await pool.query(
    `SELECT h.id, h.holiday_date, h.name, h.site_id, s.name AS site_name FROM public_holidays h LEFT JOIN sites s ON s.id = h.site_id
      WHERE h.is_active AND extract(year FROM h.holiday_date) = $1 AND ($2::uuid IS NULL OR h.site_id IS NULL OR h.site_id = $2)
      ORDER BY h.holiday_date`,
    [year, companyWide(actor) ? null : actor.siteId],
  );
  return rows;
}

export async function addHoliday(actor, body) {
  const input = parse(holidaySchema, body);
  const siteId = scopeSite(actor, input.siteId);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      "INSERT INTO public_holidays (holiday_date, name, site_id, created_by_user_id) VALUES ($1, $2, $3, $4) RETURNING id",
      [input.holidayDate, input.name, siteId, actor.id],
    ).catch((error) => {
      if (error.code === "23505") throw new ConflictError("A holiday already exists on this date.");
      throw error;
    });
    await audit(client, actor, { area: "holiday", action: "added", siteId, date: input.holidayDate, name: input.name });
    return { id: rows[0].id };
  });
}

export async function removeHoliday(actor, id) {
  return withTransaction(async (client) => {
    const { rows } = await client.query("SELECT * FROM public_holidays WHERE id = $1 AND is_active FOR UPDATE", [id]);
    if (!rows[0]) throw new NotFoundError("Holiday not found.");
    scopeSite(actor, rows[0].site_id);
    await client.query("UPDATE public_holidays SET is_active = false WHERE id = $1", [id]);
    await audit(client, actor, { area: "holiday", action: "removed", siteId: rows[0].site_id, date: rows[0].holiday_date });
    return { id };
  });
}

// ── Eligibility ───────────────────────────────────────────────────────────
export const enrollSchema = z.object({ employeeIds: z.array(z.string().uuid()).min(1).max(500), effectiveFrom: DATE, reason: z.string().trim().min(3).max(300) }).strict();
export const endSchema = z.object({ employeeIds: z.array(z.string().uuid()).min(1).max(500), effectiveTo: DATE, reason: z.string().trim().min(3).max(300) }).strict();

// Employees of a site with their current eligibility period, for the
// eligibility screen. Site = primary site (HR's own records scope).
export async function listEligibility(actor, siteId) {
  const site = siteId ?? actor.siteId;
  if (!hasCompanyWideAttendance(actor) && site !== actor.siteId) throw new ForbiddenError("Attendance is limited to your assigned site.");
  const { rows } = await pool.query(
    `SELECT e.id, e.employee_code, e.full_legal_name, e.status, d.name AS department_name,
            el.effective_from, el.effective_to
       FROM employees e
       LEFT JOIN LATERAL (
         SELECT ea.department_id FROM employment_assignments ea
          WHERE ea.employee_id = e.id AND ea.effective_date <= CURRENT_DATE ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1
       ) a ON true
       LEFT JOIN departments d ON d.id = a.department_id
       LEFT JOIN LATERAL (
         SELECT effective_from, effective_to FROM attendance_eligibility x
          WHERE x.employee_id = e.id ORDER BY x.effective_from DESC LIMIT 1
       ) el ON true
      WHERE e.primary_site_id = $1 AND e.status = 'ACTIVE'
      ORDER BY e.full_legal_name`,
    [site],
  );
  return rows;
}

async function lockEmployees(client, actor, ids) {
  const { rows } = await client.query("SELECT id, primary_site_id FROM employees WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [ids]);
  if (rows.length !== new Set(ids).size) throw new NotFoundError("One or more employees were not found.");
  if (!hasCompanyWideAttendance(actor) && rows.some((row) => row.primary_site_id !== actor.siteId)) {
    throw new ForbiddenError("You can only manage attendance eligibility for your assigned site.");
  }
  return rows;
}

export async function enroll(actor, body) {
  const input = parse(enrollSchema, body);
  return withTransaction(async (client) => {
    const employees = await lockEmployees(client, actor, input.employeeIds);
    const skipped = [];
    for (const employee of employees) {
      const overlap = await client.query(
        `SELECT 1 FROM attendance_eligibility WHERE employee_id = $1 AND (effective_to IS NULL OR effective_to >= $2::date)`,
        [employee.id, input.effectiveFrom],
      );
      if (overlap.rowCount) {
        skipped.push(employee.id);
        continue;
      }
      await client.query(
        "INSERT INTO attendance_eligibility (employee_id, effective_from, reason, created_by_user_id) VALUES ($1, $2, $3, $4)",
        [employee.id, input.effectiveFrom, input.reason, actor.id],
      );
    }
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, action: "ATTENDANCE_ELIGIBILITY_CHANGED",
      metadata: { change: "enrolled", effectiveFrom: input.effectiveFrom, count: employees.length - skipped.length, skipped: skipped.length, reason: input.reason },
    });
    return { enrolled: employees.length - skipped.length, alreadyEnrolled: skipped.length };
  });
}

export async function endEligibility(actor, body) {
  const input = parse(endSchema, body);
  return withTransaction(async (client) => {
    await lockEmployees(client, actor, input.employeeIds);
    const { rowCount } = await client.query(
      `UPDATE attendance_eligibility SET effective_to = $2, ended_by_user_id = $3
        WHERE employee_id = ANY($1::uuid[]) AND effective_to IS NULL AND effective_from <= $2::date`,
      [input.employeeIds, input.effectiveTo, actor.id],
    );
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, action: "ATTENDANCE_ELIGIBILITY_CHANGED",
      metadata: { change: "ended", effectiveTo: input.effectiveTo, count: rowCount, reason: input.reason },
    });
    return { ended: rowCount };
  });
}

export const timezone = () => config.appTimezone;
