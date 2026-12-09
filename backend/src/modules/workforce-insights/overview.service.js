import { z } from "zod";
import pool from "../../config/database.js";
import { attendanceOn, enrolledOn, finalizedBetween, pendingCorrections, submissionStatus } from "../attendance/attendance.read-model.js";
import { approvedLeave, expiringLeave, requestCounts } from "../leave/leave.read-model.js";
import { rotationSummary } from "../rotation/rotation.read-model.js";
import { employeesInScope } from "../workforce/workforce.read-model.js";
import { DATE, addDays, parse, siteScope, sources, timezone, today } from "./insights.scope.js";
import { thresholdsFor } from "./staffing.read-model.js";

// Combined workforce overview (docs/v2/DASHBOARDS.md §Overview). Every
// employee in scope is classified exactly once for the reporting date, in
// this order: confirmed (finalized) attendance → approved absence → enrolled
// but not yet marked → not enrolled in attendance. Every chart, count and
// drill-down uses this one classification, so they always agree.

export const BUCKETS = ["present", "absent", "on_leave", "on_rotation", "off_duty", "other", "planned_leave", "planned_rotation", "unmarked", "not_enrolled", "unknown"];
export const DEFINITIONS = {
  present: "Finalized attendance: present or half day.",
  absent: "Finalized attendance: absent.",
  on_leave: "Finalized attendance: on leave.",
  on_rotation: "Finalized attendance: on rotation.",
  off_duty: "Finalized attendance: off duty or public holiday.",
  other: "Finalized attendance with a company-defined status in the Other category.",
  planned_leave: "No finalized attendance yet; approved leave covers the date.",
  planned_rotation: "No finalized attendance yet; approved rotation covers the date.",
  unmarked: "Takes part in on-site attendance, but the day isn't finalized (includes drafts) and no absence is approved.",
  not_enrolled: "Not enrolled in on-site attendance on this date and no approved absence.",
  unknown: "Attendance information unavailable (the Attendance module is off) and no approved absence.",
  expected_available: "Everyone not confirmed or planned away: present + unmarked + not enrolled + other + unknown.",
};
const CONFIRMED = { PRESENT: "present", HALF_DAY: "present", ABSENT: "absent", LEAVE: "on_leave", ROTATION: "on_rotation", OFF_DUTY: "off_duty", PUBLIC_HOLIDAY: "off_duty", OTHER: "other" };
const AWAY = new Set(["absent", "on_leave", "on_rotation", "off_duty", "planned_leave", "planned_rotation"]);
const PERIOD_DAYS = { TODAY: 0, "7D": 6, "30D": 29, "90D": 89 };

export const filterSchema = z.object({
  siteId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  employmentTypeId: z.string().uuid().optional(),
  employeeId: z.string().uuid().optional(),
  leaveTypeId: z.string().uuid().optional(),
  date: DATE.optional(),
  period: z.enum(["TODAY", "7D", "30D", "90D"]).default("30D"),
  bucket: z.enum([...BUCKETS, "expected_available", "away"]).optional(),
}).strict();

// Shared by the overview, drill-downs and exports.
export async function classify(actor, query, permission = "workforce_insights.overview") {
  const f = parse(filterSchema, query);
  const siteId = siteScope(actor, permission, f.siteId);
  const date = f.date ?? today();
  const src = await sources(siteId);
  const employees = await employeesInScope({ siteId, departmentId: f.departmentId, employmentTypeId: f.employmentTypeId, employeeId: f.employeeId, date }, timezone());
  const ids = employees.map((e) => e.employee_id);
  const [records, enrolled, absences] = await Promise.all([
    src.attendance ? attendanceOn(ids, date) : [],
    src.attendance ? enrolledOn(ids, date) : new Set(),
    src.leave ? approvedLeave(ids, date, date) : [],
  ]);
  const recordBy = new Map(records.map((r) => [r.employee_id, r]));
  const absenceBy = new Map(absences.map((a) => [a.employee_id, a]));
  const people = employees.map((e) => {
    const record = recordBy.get(e.employee_id);
    const absence = absenceBy.get(e.employee_id) ?? null;
    let bucket;
    if (record?.finalized && record.category) bucket = CONFIRMED[record.category] ?? "other";
    else if (absence) bucket = absence.kind === "ROTATION" ? "planned_rotation" : "planned_leave";
    else if (!src.attendance) bucket = "unknown";
    else bucket = enrolled.has(e.employee_id) ? "unmarked" : "not_enrolled";
    return { ...e, bucket, enrolled: enrolled.has(e.employee_id), draft: Boolean(record && !record.finalized), absence };
  });
  return { f, siteId, date, src, people };
}

const count = (people, pred) => people.filter(pred).length;

export async function overview(actor, query) {
  const { f, siteId, date, src, people } = await classify(actor, query);
  const ids = people.map((p) => p.employee_id);
  const distribution = Object.fromEntries(BUCKETS.map((b) => [b, count(people, (p) => p.bucket === b)]));
  const expectedAvailable = count(people, (p) => !AWAY.has(p.bucket));
  const thresholds = siteId ? await thresholdsFor(siteId) : [];
  const minFor = (departmentId) => thresholds.find((t) => t.department_id === departmentId)?.min_available ?? null;

  const byDept = new Map();
  for (const p of people) {
    const key = p.department_id ?? "none";
    if (!byDept.has(key)) byDept.set(key, { departmentId: p.department_id, department: p.department_name ?? "No department", total: 0, available: 0, away: 0, unmarked: 0, present: 0 });
    const d = byDept.get(key);
    d.total += 1;
    if (AWAY.has(p.bucket)) d.away += 1; else d.available += 1;
    if (p.bucket === "unmarked") d.unmarked += 1;
    if (p.bucket === "present") d.present += 1;
  }
  const departments = [...byDept.values()].map((d) => ({ ...d, minimum: siteId ? minFor(d.departmentId) : null, shortage: siteId && minFor(d.departmentId) !== null ? d.available < minFor(d.departmentId) : false }))
    .sort((a, b) => a.department.localeCompare(b.department));
  const siteMinimum = siteId ? minFor(null) : null;

  const out = {
    filters: { ...f, siteId, date }, generatedAt: new Date().toISOString(), definitions: DEFINITIONS,
    sources: src,
    summary: {
      totalActive: people.length,
      attendanceEligible: src.attendance ? count(people, (p) => p.enrolled) : null,
      confirmedPresent: distribution.present,
      confirmedAbsent: distribution.absent,
      onApprovedLeave: src.leave ? count(people, (p) => p.absence?.kind === "LEAVE") : null,
      onScheduledRotation: src.leave ? count(people, (p) => p.absence?.kind === "ROTATION") : null,
      offDuty: distribution.off_duty,
      unmarked: distribution.unmarked,
      notEnrolled: distribution.not_enrolled,
      expectedAvailable,
      siteMinimum, siteShortage: siteMinimum !== null && expectedAvailable < siteMinimum,
    },
    distribution, departments,
  };

  const periodFrom = addDays(date, -PERIOD_DAYS[f.period]);
  if (src.leave) {
    const horizon = addDays(date, 30);
    const [counts, upcoming, expiring] = await Promise.all([
      requestCounts(ids),
      approvedLeave(ids, addDays(date, 1), horizon),
      expiringLeave(ids, date, horizon),
    ]);
    const nameOf = new Map(people.map((p) => [p.employee_id, p]));
    const onLeaveToday = people.filter((p) => p.absence?.kind === "LEAVE" && (!f.leaveTypeId || p.absence.leave_type_id === f.leaveTypeId));
    const byCategory = new Map();
    for (const p of onLeaveToday) byCategory.set(p.absence.leave_type_name, (byCategory.get(p.absence.leave_type_name) ?? 0) + 1);
    out.leave = {
      onLeaveToday: onLeaveToday.length,
      byCategory: [...byCategory].map(([category, n]) => ({ category, employees: n })).sort((a, b) => b.employees - a.employees),
      requests: counts,
      upcoming: upcoming.filter((u) => u.start_date > date && (!f.leaveTypeId || u.leave_type_id === f.leaveTypeId)).sort((a, b) => a.start_date.localeCompare(b.start_date)).slice(0, 50)
        .map((u) => ({ employeeId: u.employee_id, name: nameOf.get(u.employee_id)?.full_legal_name, kind: u.kind, category: u.leave_type_name, startDate: u.start_date, endDate: u.end_date, returnOn: addDays(u.end_date, 1) })),
      expiringEmployees: new Set(expiring.map((x) => x.employee_id)).size,
      expiringDays: expiring.reduce((s, x) => s + x.remaining_units, 0) / 100,
      returningSoon: people.filter((p) => p.absence).map((p) => ({ employeeId: p.employee_id, name: p.full_legal_name, kind: p.absence.kind, category: p.absence.leave_type_name, returnOn: addDays(p.absence.end_date, 1) }))
        .sort((a, b) => a.returnOn.localeCompare(b.returnOn)).slice(0, 50),
    };
  }
  if (src.rotation) {
    const summary = await rotationSummary(ids, date, addDays(date, 30));
    const upcoming = src.leave ? (await approvedLeave(ids, addDays(date, 1), addDays(date, 30))).filter((a) => a.kind === "ROTATION") : [];
    const active = summary.filter((s) => s.setup === "ACTIVE");
    const approaching = active.filter((s) => s.remaining_to_next_units !== null && s.required_units && s.remaining_to_next_units <= s.required_units * 0.25);
    const byWeek = new Map();
    for (const u of upcoming) {
      const k = u.start_date.slice(0, 10);
      const week = addDays(k, -((new Date(`${k}T00:00:00Z`).getUTCDay() + 6) % 7));
      byWeek.set(week, (byWeek.get(week) ?? 0) + 1);
    }
    out.rotation = {
      onRotationToday: count(people, (p) => p.absence?.kind === "ROTATION" || p.bucket === "on_rotation"),
      upcoming: upcoming.length,
      upcomingByWeek: [...byWeek].sort().map(([weekOf, starts]) => ({ weekOf, starts })),
      approachingEligibility: approaching.length,
      withAccumulated: active.filter((s) => s.available_units > 0).length,
      accumulatedDays: active.reduce((s, x) => s + x.available_units, 0) / 100,
      reservedDays: active.reduce((s, x) => s + x.reserved_units, 0) / 100,
      expiringEmployees: active.filter((s) => s.expiring_units > 0).length,
      expiringDays: active.reduce((s, x) => s + x.expiring_units, 0) / 100,
      awaitingPolicy: summary.filter((s) => s.setup === "NOT_ENROLLED").length,
      awaitingOpening: summary.filter((s) => s.setup === "OPENING_PENDING").length,
      reconciliation: summary.filter((s) => s.flags > 0 || (s.legacy_entries > 0 && s.setup !== "ACTIVE")).length,
      accrualPaused: src.attendance ? 0 : active.length,
    };
  }
  if (src.attendance) {
    const [corrections, trendRows] = await Promise.all([
      pendingCorrections(siteId, f.departmentId ?? null),
      finalizedBetween(ids, periodFrom, date),
    ]);
    const trend = new Map();
    for (const r of trendRows) {
      if (!trend.has(r.attendance_date)) trend.set(r.attendance_date, { date: r.attendance_date, present: 0, absent: 0, leave: 0, rotation: 0, other: 0 });
      const t = trend.get(r.attendance_date);
      const k = { PRESENT: "present", HALF_DAY: "present", ABSENT: "absent", LEAVE: "leave", ROTATION: "rotation" }[r.category] ?? "other";
      t[k] += 1;
    }
    // Sheet submission: one site at a time (bounded to 14 days).
    const submissions = siteId ? await submissionStatus(siteId, addDays(date, -13), date, f.departmentId ?? null) : null;
    out.attendance = {
      pendingCorrections: corrections,
      drafts: count(people, (p) => p.draft),
      trend: [...trend.values()].sort((a, b) => a.date.localeCompare(b.date)),
      periodFrom,
      today: submissions?.find((s) => s.date === date) ?? null,
      missing: submissions ? submissions.filter((s) => s.state !== "finalized" && s.date < date) : null,
    };
  }
  return out;
}

// Drill-down: the people behind one bucket (names and dates only).
export async function people(actor, query) {
  const { f, date, people: all } = await classify(actor, query);
  const rows = all.filter((p) => !f.bucket || (f.bucket === "away" ? AWAY.has(p.bucket) : f.bucket === "expected_available" ? !AWAY.has(p.bucket) : p.bucket === f.bucket));
  return {
    date, bucket: f.bucket ?? null, total: rows.length,
    people: rows.slice(0, 500).map((p) => ({ employeeId: p.employee_id, employeeCode: p.employee_code, name: p.full_legal_name, department: p.department_name, site: p.site_name,
      bucket: p.bucket, draft: p.draft, absence: p.absence && { kind: p.absence.kind, category: p.absence.leave_type_name, startDate: p.absence.start_date, endDate: p.absence.end_date, returnOn: addDays(p.absence.end_date, 1) } })),
  };
}

// Filter options within the caller's scope.
export async function filterOptions(actor) {
  const siteId = siteScope(actor, "workforce_insights.overview", null);
  const [sites, departments, types, leaveTypes] = await Promise.all([
    pool.query("SELECT id, name FROM sites WHERE is_active AND ($1::uuid IS NULL OR id = $1) ORDER BY name", [siteId]),
    pool.query("SELECT id, name, site_id FROM departments WHERE is_active AND ($1::uuid IS NULL OR site_id = $1) ORDER BY name", [siteId]),
    pool.query("SELECT id, name FROM employment_types WHERE is_active ORDER BY name"),
    pool.query("SELECT id, name FROM leave_types WHERE is_active ORDER BY name"),
  ]);
  return { lockedSiteId: siteId, sites: sites.rows, departments: departments.rows, employmentTypes: types.rows, leaveTypes: leaveTypes.rows };
}
