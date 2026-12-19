import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import ExcelJS from "exceljs";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest } from "./gate-pass-helpers.js";
import { addDays } from "../src/shared/entitlements/ledger.js";
import { PROVIDERS } from "../src/shared/actions/registry.js";
import { currentDateInAppTimezone } from "../src/shared/time/app-timezone.js";
import { isConfidentialDataPermission } from "../src/modules/users/users.authorization.js";

// Phase 5: dashboard registry, Workforce Insights and their security. All
// synthetic. Overview counts run on a dedicated synthetic site and
// department so other suites can't change them.
let server, users, tokens = {}, site, dept, emp = {}, leaveTypeId;
const run = Date.now().toString(36);
const today = currentDateInAppTimezone();
const D = (n) => addDays(today, n);
const STAFFING_START = D(50);
// The calendar test anchors its absences on the 1st of the month containing D(40).
const calendarFixtureWindow = (day) => { const first = `${addDays(day, 40).slice(0, 7)}-01`; return [addDays(first, -2), addDays(first, 4)]; };
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const ok = (r, status = 200) => assert.equal(r.status, status, JSON.stringify(r.body));
const ids = (r) => r.body.data.widgets.map((w) => w.id);

async function makeUser(key, role, { siteId = users.mainSite, grants = [], denies = [], roleId = null } = {}) {
  const email = `dash-${key}-${run}@test.eset.local`;
  users[key] = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,$2,$3,COALESCE($6,(SELECT id FROM roles WHERE name=$4)),$5) RETURNING id`,
    [email, await argon2.hash(TEST_PASSWORD), `Dash ${key}`, role, siteId, roleId])).rows[0].id;
  for (const [effect, codes] of [["GRANT", grants], ["DENY", denies]]) for (const code of codes) {
    await pool.query(`INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason) SELECT $1, id, $2, $3, 'dashboard test' FROM permissions WHERE code = $4`,
      [users[key], effect, users.ceo, code]);
  }
  tokens[key] = await authHeader(server.baseUrl, email);
}

async function employee(key, { enrolled = false, userId = null } = {}) {
  emp[key] = (await pool.query(
    "INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id) VALUES ($1,$2,$3,'2025-01-01',$4,$5) RETURNING id",
    [`DASH-${key}-${run}`, key === "formula" ? "=HYPERLINK(\"x\")" : `Dash ${key}`, site, users.hr, userId])).rows[0].id;
  await pool.query("INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id) VALUES ($1,$2,$3,'2025-01-01',$4)", [emp[key], site, dept, users.hr]);
  if (enrolled) await pool.query("INSERT INTO attendance_eligibility (employee_id, effective_from, reason, created_by_user_id) VALUES ($1,'2025-01-01','synthetic',$2)", [emp[key], users.hr]);
}

async function mark(key, code) {
  const session = (await pool.query(`INSERT INTO attendance_sessions (site_id, attendance_date, status, finalized_at) VALUES ($1,$2,'FINALIZED',now())
    ON CONFLICT (site_id, attendance_date) DO UPDATE SET status = 'FINALIZED', finalized_at = now() RETURNING id`, [site, today])).rows[0].id;
  await pool.query(`INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id, department_id, status_id) SELECT $1,$2,$3,$4,$5,id FROM attendance_statuses WHERE code = $6`,
    [session, emp[key], today, site, dept, code]);
}

async function absence(key, kind, start, end, status = "APPROVED") {
  return (await pool.query(
    `INSERT INTO leave_requests (employee_id, kind, leave_type_id, start_date, end_date, requested_days, duration_units, status, reason)
     VALUES ($1,$2,$3,$4,$5,1,100,$6,'Private reason') RETURNING id`, [emp[key], kind, kind === "LEAVE" ? leaveTypeId : null, start, end, status])).rows[0].id;
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  await pool.query("DELETE FROM module_states");
  site = (await pool.query("INSERT INTO sites (code, name) VALUES ($1,$2) RETURNING id", [`DASH-${run}`, `Dashboard synthetic ${run}`])).rows[0].id;
  dept = (await pool.query("INSERT INTO departments (name, site_id) VALUES ($1,$2) RETURNING id", [`Dash Dept ${run}`, site])).rows[0].id;
  leaveTypeId = (await pool.query("INSERT INTO leave_types (name) VALUES ($1) RETURNING id", [`Synthetic Dash Leave ${run}`])).rows[0].id;
  for (const k of ["ceo", "hr", "um", "employee", "guard"]) tokens[k] = await authHeader(server.baseUrl, `${k === "guard" ? "guard" : k}@test.eset.local`);
  await makeUser("it", "IT_MANAGER");
  await makeUser("lead", "EMPLOYEE", { grants: ["attendance.mark", "attendance.finalize", "attendance.view_site"] });
  await makeUser("deniedHr", "HR", { denies: ["workforce_insights.overview"] });
  await makeUser("calendarOnly", "EMPLOYEE", { grants: ["workforce_insights.calendar"], siteId: site });
  await makeUser("self", "EMPLOYEE", { siteId: site });
  await employee("present", { enrolled: true }); await mark("present", "PRESENT");
  await employee("absent", { enrolled: true }); await mark("absent", "ABSENT");
  await employee("leave", { enrolled: true }); await absence("leave", "LEAVE", D(-2), D(3));
  await employee("rotation", { enrolled: true }); await absence("rotation", "ROTATION", today, D(5));
  await employee("unmarked", { enrolled: true });
  await employee("notEnrolled");
  await employee("leaveButPresent", { enrolled: true }); await absence("leaveButPresent", "LEAVE", today, today); await mark("leaveButPresent", "PRESENT");
  await employee("self", { enrolled: true, userId: users.self });
});

after(async () => {
  await pool.query("DELETE FROM module_states");
  // Other suites require that no IT Manager exists: retire this synthetic one.
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE'), is_active = false WHERE id = $1", [users.it]);
  await server.close();
  await pool.end();
});

test("registry: every widget belongs to a module, references real permissions, and has a unique id", async () => {
  const { allWidgets } = await import("../src/shared/dashboard/dashboard.service.js");
  const widgets = allWidgets();
  assert.equal(new Set(widgets.map((w) => w.id)).size, widgets.length);
  const codes = new Set((await pool.query("SELECT code FROM permissions")).rows.map((r) => r.code));
  for (const w of widgets) for (const p of [...(w.permissions ?? []), ...(w.quickActions ?? []).flatMap((q) => q.permissions ?? [])]) assert.ok(codes.has(p), `${w.id}: ${p}`);
  assert.ok(widgets.find((w) => w.id === "platform.attention" && !w.optional), "attention is mandatory");
});

test("composition follows effective permissions, employee link and DENY — not role names", async () => {
  const employee = ids(await call(tokens.self, "GET", "/dashboard"));
  for (const id of ["platform.attention", "leave.my-requests", "rotation.my-rotation", "attendance.my-day"]) assert.ok(employee.includes(id), id);
  for (const id of ["workforce_insights.summary", "leave.review", "platform.system"]) assert.ok(!employee.includes(id), id);
  const hr = ids(await call(tokens.hr, "GET", "/dashboard"));
  assert.ok(hr.includes("workforce_insights.summary") && hr.includes("workforce_insights.setup") && hr.includes("leave.review"));
  const it = ids(await call(tokens.it, "GET", "/dashboard"));
  assert.ok(it.includes("platform.system"));
  assert.ok(!it.some((id) => id.startsWith("workforce_insights.") || id === "leave.review"), "IT Manager gets administration, not HR data");
  const lead = await call(tokens.lead, "GET", "/dashboard");
  assert.ok(ids(lead).includes("attendance.sheet-today"), "a custom grant (Admin Lead) gets the attendance workspace");
  assert.equal(lead.body.data.quickActions[0].label, "Take attendance", "the daily attendance action comes first");
  assert.ok(ids(await call(tokens.guard, "GET", "/dashboard")).includes("gate_pass.guard"));
  assert.ok(!ids(await call(tokens.deniedHr, "GET", "/dashboard")).includes("workforce_insights.summary"), "DENY wins");
  assert.equal((await call(tokens.deniedHr, "GET", "/workforce-insights/overview")).status, 403);
});

test("module lifecycle: a disabled module's widgets disappear, the rest keep working, and they return on re-enable", async () => {
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('leave', NULL, 'DISABLED', 'synthetic')");
  try {
    const hr = ids(await call(tokens.hr, "GET", "/dashboard"));
    assert.ok(!hr.includes("leave.review") && hr.includes("workforce_insights.summary"));
    const o = await call(tokens.ceo, "GET", `/workforce-insights/overview?siteId=${site}`);
    ok(o);
    assert.equal(o.body.data.sources.leave, false);
    assert.equal(o.body.data.leave, undefined, "no leave figures while Leave is off");
    assert.equal(o.body.data.summary.onApprovedLeave, null, "unknown, not zero");
    assert.ok(!(await call(tokens.hr, "GET", "/dashboard/attention")).body.data.some((a) => a.module === "leave"));
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'leave'");
  }
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('workforce_insights', NULL, 'DISABLED', 'synthetic')");
  try {
    assert.equal((await call(tokens.ceo, "GET", `/workforce-insights/overview?siteId=${site}`)).status, 503);
    const hr = ids(await call(tokens.hr, "GET", "/dashboard"));
    assert.ok(!hr.includes("workforce_insights.summary") && hr.includes("leave.review"));
    ok(await call(tokens.hr, "GET", "/leave/queue"));
  } finally {
    await pool.query("DELETE FROM module_states WHERE module_id = 'workforce_insights'");
  }
  assert.ok(ids(await call(tokens.hr, "GET", "/dashboard")).includes("leave.review"));
});

test("overview: each employee counted once; confirmed attendance beats plans; planned absence and unmarked are separate", async () => {
  const r = await call(tokens.ceo, "GET", `/workforce-insights/overview?siteId=${site}&departmentId=${dept}`);
  ok(r);
  const { distribution: d, summary: s } = r.body.data;
  assert.equal(Object.values(d).reduce((a, b) => a + b, 0), 8, "the distribution adds up to the headcount");
  assert.deepEqual([d.present, d.absent, d.planned_leave, d.planned_rotation, d.unmarked, d.not_enrolled], [2, 1, 1, 1, 2, 1], "the employee on leave but marked present counts as present only");
  assert.equal(s.totalActive, 8);
  assert.equal(s.onApprovedLeave, 2, "approved leave covering today, whatever attendance says");
  assert.equal(s.onScheduledRotation, 1);
  assert.equal(s.expectedAvailable, 5, "present 2 + unmarked 2 + not enrolled 1");
  assert.equal(s.attendanceEligible, 7);
  assert.ok(r.body.data.definitions.unmarked);
  assert.equal(r.body.data.leave.byCategory[0].employees, 2);
  const drill = await call(tokens.ceo, "GET", `/workforce-insights/overview/people?siteId=${site}&bucket=planned_leave`);
  ok(drill);
  assert.deepEqual(drill.body.data.people.map((p) => p.name), ["Dash leave"]);
  assert.equal(drill.body.data.people[0].absence.returnOn, D(4));
  assert.ok(!JSON.stringify(drill.body.data).includes("Private reason"), "no reasons in drill-downs");
  assert.equal((await call(tokens.ceo, "GET", `/workforce-insights/overview?siteId=${site}&bucket=nonsense`)).status, 400, "filters are validated");
});

test("scope: site isolation, employee and IT exclusion, confidential delegation", async () => {
  assert.equal((await call(tokens.hr, "GET", `/workforce-insights/overview?siteId=${site}`)).status, 403, "HR is limited to their site");
  const own = await call(tokens.hr, "GET", "/workforce-insights/overview");
  ok(own);
  assert.ok(!(await call(tokens.hr, "GET", "/workforce-insights/overview/people")).body.data.people.some((p) => p.name.startsWith("Dash ")));
  for (const t of ["employee", "it", "self"]) assert.equal((await call(tokens[t], "GET", "/workforce-insights/overview")).status, 403, t);
  assert.equal((await call(tokens.it, "GET", "/workforce-insights/setup")).status, 403);
  for (const code of ["workforce_insights.overview", "workforce_insights.calendar", "workforce_insights.setup", "workforce_insights.export"]) assert.ok(isConfidentialDataPermission(code), code);
  assert.ok(!isConfidentialDataPermission("dashboard.configure"));
});

test("calendar: cross-month absences, 62-day cap, pending only for leave reviewers, holidays reused", async () => {
  const first = `${D(40).slice(0, 7)}-01`;
  await absence("unmarked", "LEAVE", addDays(first, -2), addDays(first, 1));
  await absence("notEnrolled", "LEAVE", addDays(first, 3), addDays(first, 4), "SUBMITTED");
  await pool.query("INSERT INTO public_holidays (holiday_date, name, site_id) VALUES ($1, 'Synthetic holiday', $2) ON CONFLICT DO NOTHING", [addDays(first, 5), site]);
  const prevMonth = await call(tokens.ceo, "GET", `/workforce-insights/calendar?siteId=${site}&from=${addDays(first, -10)}&to=${addDays(first, -1)}`);
  const thisMonth = await call(tokens.ceo, "GET", `/workforce-insights/calendar?siteId=${site}&from=${first}&to=${addDays(first, 9)}`);
  ok(prevMonth); ok(thisMonth);
  const span = (r) => r.body.data.employees.find((e) => e.name === "Dash unmarked").absences;
  assert.equal(span(prevMonth).length, 1);
  assert.equal(span(thisMonth)[0].returnOn, addDays(first, 2), "the same absence appears in both months");
  assert.ok(thisMonth.body.data.employees.find((e) => e.name === "Dash notEnrolled").absences.some((a) => a.status === "PENDING"));
  assert.ok(thisMonth.body.data.holidays.some((h) => h.name === "Synthetic holiday"));
  assert.equal((await call(tokens.ceo, "GET", `/workforce-insights/calendar?siteId=${site}&from=${first}&to=${addDays(first, 70)}`)).status, 400);
  const limited = await call(tokens.calendarOnly, "GET", `/workforce-insights/calendar?from=${first}&to=${addDays(first, 9)}`);
  ok(limited);
  assert.equal(limited.body.data.showsPending, false, "calendar access alone never reveals pending requests");
  assert.ok(!limited.body.data.employees.some((e) => e.absences.some((a) => a.status === "PENDING")));
  assert.equal(limited.body.data.showsAttendance, false);
});

test("staffing: thresholds are advisory, scoped and audited; reviewers see a warning before approving", async () => {
  assert.equal((await call(tokens.um, "PUT", "/workforce-insights/staffing", { siteId: users.mainSite, departmentId: null, minAvailable: 2 })).status, 403);
  ok(await call(tokens.ceo, "PUT", "/workforce-insights/staffing", { siteId: site, departmentId: dept, minAvailable: 8 }));
  const o = (await call(tokens.ceo, "GET", `/workforce-insights/overview?siteId=${site}`)).body.data;
  assert.equal(o.departments[0].minimum, 8);
  assert.equal(o.departments[0].shortage, true, "5 expected available < 8");
  // D(50)–D(51): clear of every approved-absence fixture. The calendar test's
  // cross-month absences always fall within D(8)–D(44); the earlier D(10)–D(11)
  // collided with them on ~4 days each month (e.g. 19–22 Dec), giving 6 not 7.
  const pending = await absence("present", "LEAVE", STAFFING_START, addDays(STAFFING_START, 1), "SUBMITTED");
  const detail = (await call(tokens.ceo, "GET", `/leave/requests/${pending}`)).body.data;
  assert.ok(detail.staffing.length >= 1 && detail.staffing[0].minimum === 8 && detail.staffing[0].available === 7 && detail.staffing[0].scope === "department");
  ok(await call(tokens.ceo, "PUT", "/workforce-insights/staffing", { siteId: site, departmentId: dept, minAvailable: null }));
  assert.deepEqual((await call(tokens.ceo, "GET", `/leave/requests/${pending}`)).body.data.staffing, []);
  assert.ok((await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'STAFFING_THRESHOLD_CHANGED'")).rows[0].n >= 2);
});

test("setup exceptions list what's missing and link to existing workflows; nothing is changed", async () => {
  const before = (await pool.query("SELECT count(*)::int AS n FROM attendance_eligibility")).rows[0].n;
  const r = await call(tokens.ceo, "GET", `/workforce-insights/setup?siteId=${site}`);
  ok(r);
  const row = r.body.data.employees.find((e) => e.name === "Dash notEnrolled");
  assert.ok(row.issues.includes("attendance_not_enrolled") && row.issues.includes("rotation_no_policy"));
  assert.equal(r.body.data.issueTypes.attendance_not_enrolled.fix, "/attendance/settings");
  assert.equal(r.body.data.counts.rotation_no_policy, 8);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM attendance_eligibility")).rows[0].n, before);
  assert.equal((await call(tokens.um, "GET", "/workforce-insights/setup")).status, 403, "UM has the overview, not setup");
});

test("personalization: only optional widgets can be hidden; preferences never grant; IT sets app-wide defaults", async () => {
  const mine = (await call(tokens.self, "GET", "/dashboard")).body.data;
  assert.equal((await call(tokens.self, "PUT", "/dashboard/preferences", { ...mine.preferences, hiddenWidgets: ["platform.attention"] })).status, 400);
  assert.equal((await call(tokens.self, "PUT", "/dashboard/preferences", { ...mine.preferences, hiddenWidgets: ["not.a.widget"] })).status, 400);
  const saved = await call(tokens.self, "PUT", "/dashboard/preferences", { ...mine.preferences, hiddenWidgets: ["attendance.my-day"],
    widgetOrder: ["workforce_insights.summary", "rotation.my-rotation"], defaultPeriod: "7D", savedFilters: { period: "7D" } });
  ok(saved);
  assert.ok(saved.body.data.widgets.find((w) => w.id === "attendance.my-day").hidden);
  assert.ok(!ids(saved).includes("workforce_insights.summary"), "ordering a widget you can't see doesn't add it");
  assert.equal((await call(tokens.self, "PUT", "/dashboard/preferences", { ...mine.preferences })).status, 409, "stale revision refused");

  assert.equal((await call(tokens.self, "GET", "/dashboard/settings")).status, 403);
  const s = (await call(tokens.it, "GET", "/dashboard/settings")).body.data;
  assert.equal((await call(tokens.it, "PUT", "/dashboard/settings", { defaultPeriod: "7D", disabledWidgets: ["platform.attention"], revision: s.revision })).status, 400);
  ok(await call(tokens.it, "PUT", "/dashboard/settings", { defaultPeriod: "7D", disabledWidgets: ["notifications.recent"], revision: s.revision }));
  assert.ok(!ids(await call(tokens.hr, "GET", "/dashboard")).includes("notifications.recent"));
  const s2 = (await call(tokens.it, "GET", "/dashboard/settings")).body.data;
  ok(await call(tokens.it, "PUT", "/dashboard/settings", { defaultPeriod: "TODAY", disabledWidgets: [], revision: s2.revision }));
});

test("attention: counts follow permissions and module state; one failing counter doesn't break the rest", async () => {
  const pending = await absence("self", "LEAVE", D(20), D(20), "INFO_REQUESTED");
  assert.ok((await call(tokens.self, "GET", "/dashboard/attention")).body.data.some((a) => a.id === "leave.respond" && a.count === 1));
  const failing = { id: "test.failing", module: "leave", label: "Broken", permissions: [], list: async () => { throw new Error("synthetic failure"); } };
  PROVIDERS.push(failing);
  try {
    const r = await call(tokens.self, "GET", "/dashboard/attention");
    ok(r);
    assert.ok(r.body.data.some((a) => a.id === "test.failing" && a.error));
    assert.ok(r.body.data.some((a) => a.id === "leave.respond"));
  } finally {
    PROVIDERS.splice(PROVIDERS.indexOf(failing), 1);
  }
  await pool.query("UPDATE leave_requests SET status = 'CANCELLED' WHERE id = $1", [pending]);
});

test("exports: workforce summary follows the overview's classification and filters, is audited and formula-safe", async () => {
  await employee("formula");
  const get = (token, path) => fetch(`${server.baseUrl}/api/v1/workforce-insights/reports/${path}`, { headers: { Cookie: token, Origin: "http://localhost:5173" } });
  const r = await get(tokens.ceo, `summary?siteId=${site}`);
  assert.equal(r.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await r.arrayBuffer()));
  const names = [];
  wb.worksheets[0].eachRow((row, n) => { if (n > 5) names.push(row.getCell(2).value); });
  assert.ok(names.includes("'=HYPERLINK(\"x\")"), "formula neutralised");
  assert.ok(!names.some((v) => v && typeof v === "object"));
  assert.equal((await get(tokens.ceo, `departments?siteId=${site}`)).status, 200);
  assert.equal((await get(tokens.um, "summary")).status, 403, "export is a separate permission");
  assert.equal((await get(tokens.hr, `summary?siteId=${site}`)).status, 403, "HR can't export another site");
  assert.ok((await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'WORKFORCE_EXPORT_GENERATED' AND metadata->>'module' = 'workforce_insights'")).rows[0].n >= 2);
});


test("malformed calendar dates return validation errors instead of throwing in date refinements", async () => {
  const { DATE } = await import("../src/modules/workforce-insights/insights.scope.js");
  for (const date of ["2026-13-01", "2026-01-00", "2026-02-30"]) assert.equal(DATE.safeParse(date).success, false);
});

test("regression: staffing and calendar fixtures never overlap, on any day of the year", () => {
  for (let i = 0; i < 2 * 366; i++) {
    const day = addDays("2026-01-01", i);
    const [from, to] = calendarFixtureWindow(day);
    const [start, end] = [addDays(day, 50), addDays(day, 51)];
    assert.ok(end < from || start > to, `staffing dates ${start}..${end} overlap calendar fixtures ${from}..${to} when today is ${day}`);
  }
});
