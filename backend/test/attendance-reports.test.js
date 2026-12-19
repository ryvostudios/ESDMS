import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import ExcelJS from "exceljs";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest } from "./gate-pass-helpers.js";
import { remindMissingSubmissions } from "../src/modules/attendance/attendance.jobs.js";

// Synthetic data; October 2026 dates (disjoint from attendance.test.js).
const D = "2026-10-05";
let server, users, tokens, emp = {}, statusIds = {}, deptA;
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });

async function download(token, key, params) {
  const response = await fetch(`${server.baseUrl}/api/v1/attendance/reports/${key}?${new URLSearchParams(params)}`, { headers: { Cookie: token, Origin: "http://localhost:5173" } });
  if (!response.ok) return { status: response.status };
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
  return { status: response.status, workbook, type: response.headers.get("content-type"), disposition: response.headers.get("content-disposition") };
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  deptA = (await pool.query("SELECT department_id FROM users WHERE id = $1", [users.teamLead])).rows[0].department_id;
  const lead = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ('report-lead@test.eset.local', $1, 'Report Lead', (SELECT id FROM roles WHERE name = 'EMPLOYEE'), $2)
     ON CONFLICT (email) DO UPDATE SET is_active = true RETURNING id`,
    [await argon2.hash(TEST_PASSWORD), users.mainSite],
  )).rows[0].id;
  await pool.query("DELETE FROM user_permission_overrides WHERE user_id = $1", [lead]);
  for (const code of ["attendance.view_site", "attendance.mark", "attendance.finalize"]) {
    await pool.query("INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason) SELECT $1, id, 'GRANT', $2, 'test' FROM permissions WHERE code = $3", [lead, users.ceo, code]);
  }
  const selfUser = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ('report-self@test.eset.local', $1, 'Report Self', (SELECT id FROM roles WHERE name = 'EMPLOYEE'), $2)
     ON CONFLICT (email) DO UPDATE SET is_active = true RETURNING id`,
    [await argon2.hash(TEST_PASSWORD), users.mainSite],
  )).rows[0].id;
  const run = Date.now().toString(36);
  for (const [key, name, userId] of [["safe", "Report Safe", selfUser], ["evil", "=HYPERLINK(\"http://x\",\"click\")", null]]) {
    await pool.query("UPDATE employees SET user_id = NULL WHERE user_id = $1", [userId]);
    emp[key] = (await pool.query(
      "INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id) VALUES ($1, $2, $3, '2026-01-01', $4, $5) RETURNING id",
      [`RPT-${key}-${run}`, name, users.mainSite, users.hr, userId],
    )).rows[0].id;
    await pool.query("INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id) VALUES ($1, $2, $3, '2026-01-01', $4)", [emp[key], users.mainSite, deptA, users.hr]);
  }
  tokens = {};
  for (const [key, email] of Object.entries({ hr: "hr", lead: "report-lead", self: "report-self", employee: "employee" })) tokens[key] = await authHeader(server.baseUrl, `${email}@test.eset.local`);
  for (const row of (await call(tokens.hr, "GET", "/attendance/statuses")).body.data) statusIds[row.code] = row.id;
  assert.equal((await call(tokens.hr, "POST", "/attendance/eligibility/enroll", { employeeIds: [emp.safe, emp.evil], effectiveFrom: "2026-10-01", reason: "Reports fixture" })).status, 200);
  const saved = await call(tokens.lead, "PUT", "/attendance/sheet", {
    siteId: users.mainSite, date: D, baseRevision: 0,
    entries: [{ employeeId: emp.safe, statusId: statusIds.PRESENT }, { employeeId: emp.evil, statusId: statusIds.ABSENT, remarks: "=1+1" }],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await call(tokens.lead, "POST", "/attendance/sheet/finalize", { siteId: users.mainSite, date: D, revision: saved.body.data.revision })).status, 200);
});

after(async () => {
  // Leave no open-ended enrollment behind for other suites' rosters.
  await pool.query("UPDATE attendance_eligibility SET effective_to = '2026-10-31' WHERE employee_id = ANY($1::uuid[]) AND effective_to IS NULL", [Object.values(emp)]);
  await pool.query("UPDATE attendance_policies SET notify_missing_submission = false");
  await server.close();
  await pool.end();
});

test("the monthly register: employees as rows, dates as columns, codes, totals, frozen panes, filters, print layout, legend", async () => {
  const report = await download(tokens.hr, "monthly-register", { siteId: users.mainSite, from: "2026-10-01", to: "2026-10-31" });
  assert.equal(report.status, 200);
  assert.match(report.type, /spreadsheetml/);
  assert.match(report.disposition, /attendance_monthly_register_.*\.xlsx/);
  const sheet = report.workbook.getWorksheet("Attendance Register");
  assert.match(String(sheet.getCell("A2").value), /Monthly attendance register — 2026-10/);
  const header = sheet.getRow(5).values;
  assert.match(String(header[5]), /^1\nTh$/, "day number and weekday (1 Oct 2026 is a Thursday)");
  assert.match(String(header[4 + 31]), /^31\n/, "one column per calendar day");
  assert.equal(header[4], "Position");
  assert.ok(header.includes("Unmarked") && header.includes("Not expected") && header.includes("Present credit"));
  assert.deepEqual(sheet.views[0], { ...sheet.views[0], state: "frozen", xSplit: 4, ySplit: 5 });
  assert.ok(sheet.autoFilter);
  assert.equal(sheet.pageSetup.orientation, "landscape");
  const rows = [];
  sheet.eachRow((row, n) => { if (n > 5) rows.push(row.values); });
  const safe = rows.find((r) => r[2] === "Report Safe");
  assert.equal(safe[4 + 5], "P", "5 October shows the Present code");
  assert.ok(safe.slice(5, 5 + 31).every((v) => v === undefined || v === "" || v === "·" || typeof v === "string"), "only codes, blanks and the not-expected mark");
  assert.ok(rows.some((r) => r[2] === "Total"));
  for (const name of ["Status Legend", "Summary", "Department Summary"]) assert.ok(report.workbook.getWorksheet(name), name);
});

test("formula injection is neutralized in names and remarks", async () => {
  const report = await download(tokens.hr, "daily", { siteId: users.mainSite, from: D, to: D });
  const sheet = report.workbook.getWorksheet("Daily attendance");
  const values = [];
  sheet.eachRow((row, n) => { if (n > 5) values.push(...row.values.filter((v) => typeof v === "string")); });
  assert.ok(values.includes("'=HYPERLINK(\"http://x\",\"click\")"));
  assert.ok(values.includes("'=1+1"));
  sheet.eachRow((row) => row.eachCell((cell) => assert.notEqual(cell.type, ExcelJS.ValueType.Formula)));
});

test("every report key builds; scope and self-export rules hold", async () => {
  for (const key of ["daily", "annual-summary", "department", "site", "corrections", "missing", "eligibility"]) {
    const report = await download(tokens.hr, key, { siteId: users.mainSite, from: "2026-10-01", to: "2026-10-31" });
    assert.equal(report.status, 200, key);
  }
  assert.equal((await download(tokens.lead, "daily", { siteId: users.mainSite, from: D, to: D })).status, 403, "marking doesn't imply exporting");
  assert.equal((await download(tokens.hr, "daily", { siteId: users.otherSite, from: D, to: D })).status, 403, "other site");
  assert.equal((await download(tokens.hr, "daily", { siteId: users.mainSite, from: "2026-01-01", to: "2027-06-01" })).status, 400, "bounded period");
  const own = await download(tokens.self, "employee", { siteId: users.mainSite, from: "2026-10-01", to: "2026-10-31", employeeId: emp.safe });
  assert.equal(own.status, 200, "an employee exports their own attendance");
  assert.equal((await download(tokens.self, "employee", { siteId: users.mainSite, from: "2026-10-01", to: "2026-10-31", employeeId: emp.evil })).status, 403, "never someone else's");
  assert.equal((await download(tokens.self, "daily", { siteId: users.mainSite, from: D, to: D })).status, 403);
  const audit = await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'WORKFORCE_EXPORT_GENERATED' AND metadata->>'module' = 'attendance'");
  assert.ok(audit.rows[0].n >= 7, "exports are audited");
});

test("missing-sheet reminders are opt-in, scoped to attendance markers, and idempotent", async () => {
  const day = "2026-10-06";
  assert.equal(await remindMissingSubmissions(day), 0, "off by default");
  await pool.query("UPDATE attendance_policies SET notify_missing_submission = true WHERE site_id IS NULL");
  const first = await remindMissingSubmissions(day);
  assert.ok(first >= 1);
  await remindMissingSubmissions(day);
  const { rows } = await pool.query("SELECT recipient_user_id, count(*)::int AS n FROM notification_outbox WHERE event_type = 'ATTENDANCE_SUBMISSION_MISSING' AND payload->>'date' = $1 GROUP BY recipient_user_id", [day]);
  assert.ok(rows.every((row) => row.n === 1), "one reminder per marker per site per day");
  const lead = (await pool.query("SELECT id FROM users WHERE email = 'report-lead@test.eset.local'")).rows[0].id;
  assert.ok(rows.some((row) => row.recipient_user_id === lead));
  assert.ok(!rows.some((row) => row.recipient_user_id === users.hr), "HR doesn't mark, so isn't reminded");
  assert.equal(await remindMissingSubmissions(D), 0, "finalized days don't trigger reminders");
});
