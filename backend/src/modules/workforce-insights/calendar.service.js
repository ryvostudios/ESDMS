import { z } from "zod";
import { ValidationError } from "../../shared/errors/app-error.js";
import { finalizedBetween, holidays } from "../attendance/attendance.read-model.js";
import { approvedLeave, pendingAbsence } from "../leave/leave.read-model.js";
import { employeesInScope } from "../workforce/workforce.read-model.js";
import { DATE, addDays, daysBetween, parse, siteScope, sources, timezone, today } from "./insights.scope.js";
import { thresholdsFor } from "./staffing.read-model.js";

// Workforce availability calendar (docs/v2/DASHBOARDS.md §Calendar). Shows
// approved absence, expected returns, holidays and — only when the caller is
// separately allowed — pending requests and finalized attendance. Never
// reasons or documents. Department membership is taken as of each period
// start; ranges are capped at 62 days and employees are paged (50).

const schema = z.object({
  from: DATE.optional(), to: DATE.optional(),
  siteId: z.string().uuid().optional(), departmentId: z.string().uuid().optional(), employeeId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
}).strict();
const PAGE = 50;
const ATTENDANCE_VIEW = ["attendance.view_site", "attendance.view_all", "attendance.view_department", "attendance.correct", "attendance.corrections.review", "attendance.audit.view"];
const PENDING_VIEW = ["leave.view", "leave.review", "leave.review_department", "leave.approve", "leave.review_transferred"];

// `all` (exports only): every employee in scope instead of one page.
export async function calendar(actor, query, { all = false } = {}) {
  const f = parse(schema, query);
  const siteId = siteScope(actor, "workforce_insights.calendar", f.siteId);
  const from = f.from ?? `${today().slice(0, 7)}-01`;
  const [y, m] = from.split("-").map(Number);
  const to = f.to ?? new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // end of from's month
  if (to < from) throw new ValidationError("The end date must be on or after the start date.");
  if (daysBetween(from, to) > 61) throw new ValidationError("Choose a period of at most 62 days.");
  const src = await sources(siteId);
  const everyone = await employeesInScope({ siteId, departmentId: f.departmentId, employeeId: f.employeeId, date: from }, timezone());
  const ids = everyone.map((e) => e.employee_id);
  const showPending = src.leave && PENDING_VIEW.some((p) => actor.permissions.has(p));
  const showAttendance = src.attendance && ATTENDANCE_VIEW.some((p) => actor.permissions.has(p));
  const [approved, pending, facts, hols, thresholds] = await Promise.all([
    src.leave ? approvedLeave(ids, from, to) : [],
    showPending ? pendingAbsence(ids, from, to) : [],
    showAttendance ? finalizedBetween(ids, from, to) : [],
    src.attendance ? holidays(siteId, from, to) : [],
    siteId ? thresholdsFor(siteId) : [],
  ]);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);

  // Staffing per department per day, over everyone in scope (not just the page).
  const deptOf = new Map(everyone.map((e) => [e.employee_id, e.department_id]));
  const depts = new Map();
  for (const e of everyone) {
    const k = e.department_id ?? "none";
    if (!depts.has(k)) depts.set(k, { departmentId: e.department_id, department: e.department_name ?? "No department", headcount: 0 });
    depts.get(k).headcount += 1;
  }
  const awayBy = new Map();
  for (const a of approved) {
    for (let d = a.start_date < from ? from : a.start_date; d <= a.end_date && d <= to; d = addDays(d, 1)) {
      const k = `${deptOf.get(a.employee_id) ?? "none"}|${d}`;
      awayBy.set(k, (awayBy.get(k) ?? 0) + 1);
    }
  }
  const minFor = (deptId) => thresholds.find((t) => t.department_id === deptId)?.min_available ?? null;
  const staffing = [...depts.values()].sort((a, b) => a.department.localeCompare(b.department)).map((d) => ({
    ...d, minimum: minFor(d.departmentId),
    days: days.map((day) => {
      const away = awayBy.get(`${d.departmentId ?? "none"}|${day}`) ?? 0;
      const available = d.headcount - away;
      return { date: day, away, available, short: minFor(d.departmentId) !== null && available < minFor(d.departmentId) };
    }),
  }));

  const page = all ? everyone : everyone.slice((f.page - 1) * PAGE, f.page * PAGE);
  const span = (a, status) => ({ kind: a.kind, category: a.leave_type_name, startDate: a.start_date, endDate: a.end_date, returnOn: addDays(a.end_date, 1), status });
  return {
    from, to, days, siteId,
    sources: src, showsPending: showPending, showsAttendance: showAttendance,
    holidays: hols.map((h) => ({ date: h.holiday_date, name: h.name })),
    total: everyone.length, page: f.page, pageSize: PAGE,
    employees: page.map((e) => ({
      employeeId: e.employee_id, employeeCode: e.employee_code, name: e.full_legal_name, department: e.department_name,
      absences: [
        ...approved.filter((a) => a.employee_id === e.employee_id).map((a) => span(a, "APPROVED")),
        ...pending.filter((a) => a.employee_id === e.employee_id).map((a) => span(a, "PENDING")),
      ],
      attendance: showAttendance ? Object.fromEntries(facts.filter((x) => x.employee_id === e.employee_id).map((x) => [x.attendance_date, x.category])) : null,
    })),
    staffing,
  };
}
