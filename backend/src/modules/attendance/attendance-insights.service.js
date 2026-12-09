import { z } from "zod";
import pool from "../../config/database.js";
import { effectiveStates } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { ForbiddenError, ValidationError } from "../../shared/errors/app-error.js";
import { approvedLeave } from "../leave/leave.read-model.js";
import { readScope } from "./attendance.authorization.js";
import { DATE, addDays, holidays, parse, today } from "./attendance.policy.js";
import { roster } from "./attendance-sheet.service.js";

// Employee calendar and management overview. Only recorded facts are
// counted; scheduled leave is shown separately and never as attendance.

const MONTH = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const monthSchema = z.object({ month: MONTH }).strict();
export const overviewSchema = z.object({ siteId: z.string().uuid(), date: DATE, month: MONTH }).strict();

export function monthRange(month) {
  const from = `${month}-01`;
  const next = new Date(`${from}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  next.setUTCDate(0);
  return { from, to: next.toISOString().slice(0, 10), days: next.getUTCDate() };
}

async function leaveOn(siteId) {
  const state = effectiveStates(await restrictedStateRows(), siteId).leave;
  return state === "ENABLED" || state === "READ_ONLY";
}

export async function myAttendance(actor, query) {
  if (!actor.permissions.has("attendance.self.view")) throw new ForbiddenError();
  if (!actor.employeeId) throw new ValidationError("Your login isn't linked to an employee record.");
  const { month } = parse(monthSchema, query);
  const { from, to } = monthRange(month);
  const [records, corrections, holidayRows, withLeave] = await Promise.all([
    pool.query(
      `SELECT r.id, r.attendance_date, r.remarks, r.revision, s.status AS session_status, st.id AS status_id, st.label, st.category, st.short_code,
              si.name AS site_name
         FROM attendance_records r JOIN attendance_sessions s ON s.id = r.session_id JOIN sites si ON si.id = r.site_id
         LEFT JOIN attendance_statuses st ON st.id = r.status_id
        WHERE r.employee_id = $1 AND r.attendance_date BETWEEN $2::date AND $3::date ORDER BY r.attendance_date`,
      [actor.employeeId, from, to],
    ),
    pool.query(
      `SELECT c.id, r.attendance_date, c.status, c.explanation, c.review_remarks, c.created_at, c.decided_at,
              cs.label AS current_status, rs.label AS requested_status
         FROM attendance_correction_requests c JOIN attendance_records r ON r.id = c.record_id
         LEFT JOIN attendance_statuses cs ON cs.id = c.current_status_id JOIN attendance_statuses rs ON rs.id = c.requested_status_id
        WHERE c.employee_id = $1 ORDER BY c.created_at DESC LIMIT 100`,
      [actor.employeeId],
    ),
    holidays(actor.siteId, from, to),
    leaveOn(actor.siteId),
  ]);
  const leave = withLeave ? await approvedLeave([actor.employeeId], from, to) : [];
  const days = records.rows.map((row) => ({
    date: row.attendance_date,
    recordId: row.id,
    // A draft isn't the employee's attendance yet: shown as pending.
    finalized: row.session_status === "FINALIZED",
    status: row.session_status === "FINALIZED" ? { id: row.status_id, label: row.label, category: row.category, shortCode: row.short_code } : null,
    remarks: row.session_status === "FINALIZED" ? row.remarks : null,
    siteName: row.site_name,
  }));
  const summary = {};
  for (const day of days) if (day.status) summary[day.status.category] = (summary[day.status.category] ?? 0) + 1;
  return {
    month, from, to, today: today(), days, summary,
    holidays: holidayRows,
    plannedLeave: leave.map((row) => ({ from: row.start_date, to: row.end_date, leaveTypeName: row.leave_type_name })),
    leaveInformation: withLeave ? "available" : "unavailable",
    corrections: corrections.rows,
  };
}

export async function overview(actor, query) {
  const { siteId, date, month } = parse(overviewSchema, query);
  const scope = readScope(actor, siteId);
  const { from, to } = monthRange(month);
  const dept = scope.departmentId;
  const expected = await roster(siteId, date, dept);
  const [sessionRow, dayRows, pending, trend, sessions] = await Promise.all([
    pool.query("SELECT status, finalized_at FROM attendance_sessions WHERE site_id = $1 AND attendance_date = $2", [siteId, date]),
    pool.query(
      `SELECT r.employee_id, r.department_id, d.name AS department_name, COALESCE(st.category, 'UNMARKED') AS category
         FROM attendance_records r LEFT JOIN attendance_statuses st ON st.id = r.status_id LEFT JOIN departments d ON d.id = r.department_id
        WHERE r.site_id = $1 AND r.attendance_date = $2 AND ($3::uuid IS NULL OR r.department_id = $3)`,
      [siteId, date, dept],
    ),
    pool.query(
      `SELECT count(*)::int AS n FROM attendance_correction_requests c JOIN attendance_records r ON r.id = c.record_id
        WHERE c.status = 'PENDING' AND r.site_id = $1 AND ($2::uuid IS NULL OR r.department_id = $2)`,
      [siteId, dept],
    ),
    pool.query(
      `SELECT r.attendance_date, st.category, count(*)::int AS n
         FROM attendance_records r JOIN attendance_sessions s ON s.id = r.session_id AND s.status = 'FINALIZED'
         JOIN attendance_statuses st ON st.id = r.status_id
        WHERE r.site_id = $1 AND r.attendance_date BETWEEN $2::date AND $3::date AND ($4::uuid IS NULL OR r.department_id = $4)
        GROUP BY r.attendance_date, st.category ORDER BY r.attendance_date`,
      [siteId, from, to, dept],
    ),
    pool.query("SELECT attendance_date, status FROM attendance_sessions WHERE site_id = $1 AND attendance_date BETWEEN $2::date AND $3::date", [siteId, from, to]),
  ]);

  // Today's picture: everyone expected, by recorded category (unmarked when
  // there is no record or no status yet).
  const recorded = new Map(dayRows.rows.map((row) => [row.employee_id, row]));
  const counts = { UNMARKED: 0 };
  const departments = new Map();
  for (const employee of expected) {
    const category = recorded.get(employee.employee_id)?.category ?? "UNMARKED";
    counts[category] = (counts[category] ?? 0) + 1;
    const key = employee.department_name ?? "No department";
    if (!departments.has(key)) departments.set(key, { department: key, total: 0, counts: {} });
    const entry = departments.get(key);
    entry.total += 1;
    entry.counts[category] = (entry.counts[category] ?? 0) + 1;
  }
  const withLeave = await leaveOn(siteId);
  const scheduledLeave = withLeave ? (await approvedLeave(expected.map((e) => e.employee_id), date, date)).length : null;

  // Missing submissions: past days this month (up to the selected date) with
  // anyone expected but no finalized sheet.
  const finalized = new Set(sessions.rows.filter((s) => s.status === "FINALIZED").map((s) => s.attendance_date));
  const drafts = new Set(sessions.rows.filter((s) => s.status === "DRAFT").map((s) => s.attendance_date));
  const missing = [];
  const last = [to, today(), date].sort()[0];
  for (let day = from; day <= last; day = addDays(day, 1)) {
    if (finalized.has(day)) continue;
    const people = (await roster(siteId, day, dept)).length;
    if (people) missing.push({ date: day, expected: people, state: drafts.has(day) ? "draft" : "not started" });
  }

  const trendByDay = new Map();
  for (const row of trend.rows) {
    if (!trendByDay.has(row.attendance_date)) trendByDay.set(row.attendance_date, { date: row.attendance_date, counts: {} });
    trendByDay.get(row.attendance_date).counts[row.category] = row.n;
  }
  return {
    siteId, date, month, departmentScope: dept,
    session: sessionRow.rows[0] ?? null,
    expected: expected.length, counts,
    scheduledLeave, leaveInformation: withLeave ? "available" : "unavailable",
    pendingCorrections: pending.rows[0].n,
    departments: [...departments.values()].sort((a, b) => a.department.localeCompare(b.department)),
    trend: [...trendByDay.values()],
    missing,
  };
}
