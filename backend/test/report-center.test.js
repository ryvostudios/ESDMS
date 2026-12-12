import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import argon2 from "argon2";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest } from "./gate-pass-helpers.js";
import { buildRegistry, PROVIDERS } from "../src/shared/reports/registry.js";
import { acquireExportSlot, LIMITS, runExport } from "../src/shared/reports/center.service.js";

// V2 Phase 7: Reports & Exports Center. Synthetic data only. Every file is
// opened and inspected; an HTTP 200 alone proves nothing.
let server, users, tokens = {}, emp = {};
const run = Date.now().toString(36);
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const ok = (r, status = 200) => assert.equal(r.status, status, JSON.stringify(r.body));

async function exportFile(token, body) {
  const response = await fetch(`${server.baseUrl}/api/v1/report-center/exports`, {
    method: "POST", headers: { Cookie: token, Origin: "http://localhost:5173", "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buffer.toString("utf8")); } catch { /* binary */ }
  return { status: response.status, buffer, json, type: response.headers.get("content-type"), disposition: response.headers.get("content-disposition"), reference: response.headers.get("x-export-reference") };
}
async function workbookOf(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}
const xlsx = (id, filters = {}) => ({ format: "XLSX", reports: [{ id, filters }] });
const ids = (r) => r.body.data.reports.map((x) => x.id);

async function makeUser(key, role, { grants = [], denies = [], roleId = null } = {}) {
  const email = `rc-${key}-${run}@test.eset.local`;
  users[key] = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,$2,$3,COALESCE($5,(SELECT id FROM roles WHERE name=$4)),$6) RETURNING id`,
    [email, await argon2.hash(TEST_PASSWORD), `Report ${key}`, role, roleId, users.mainSite])).rows[0].id;
  for (const [effect, codes] of [["GRANT", grants], ["DENY", denies]]) for (const code of codes) {
    await pool.query(`INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason) SELECT $1, id, $2, $3, 'report test' FROM permissions WHERE code = $4`,
      [users[key], effect, users.ceo, code]);
  }
  tokens[key] = await authHeader(server.baseUrl, email);
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  await pool.query("DELETE FROM module_states");
  for (const [k, e] of Object.entries({ ceo: "ceo", hr: "hr", um: "um", employee: "employee", teamLead: "teamlead", manager: "manager" })) tokens[k] = await authHeader(server.baseUrl, `${e}@test.eset.local`);
  await makeUser("it", "IT_MANAGER");
  await makeUser("deniedHr", "HR", { denies: ["leave.export"] });
  const custom = (await pool.query("INSERT INTO roles (name, description, is_system, field_audience) VALUES ($1, 'Synthetic leave reporter', false, 'NONE') RETURNING id", [`Leave Reporter ${run}`])).rows[0].id;
  await pool.query("INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE code IN ('leave.export','leave.view')", [custom]);
  await makeUser("custom", null, { roleId: custom });
  // The seeded employee account gets a linked employee record (self reports).
  emp.self = (await pool.query("INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id) VALUES ($1,'Report Self',$2,'2025-01-01',$3,$4) RETURNING id",
    [`RC-SELF-${run}`, users.mainSite, users.hr, users.employee])).rows[0].id;
  // Attendance accuracy fixture: enrolled from 15 October, present on 20 October.
  emp.reg = (await pool.query("INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id) VALUES ($1,$2,$3,'2025-01-01',$4) RETURNING id",
    [`RC-REG-${run}`, `=HYPERLINK("x") Register ${run}`, users.mainSite, users.hr])).rows[0].id;
  for (const id of [emp.self, emp.reg]) await pool.query("INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id) VALUES ($1,$2,$3,'2025-01-01',$4)", [id, users.mainSite, users.departmentA, users.hr]);
  await pool.query("INSERT INTO attendance_eligibility (employee_id, effective_from, reason, created_by_user_id) VALUES ($1,'2026-10-15','synthetic',$2)", [emp.reg, users.hr]);
  const session = (await pool.query(`INSERT INTO attendance_sessions (site_id, attendance_date, status, finalized_at) VALUES ($1,'2026-10-20','FINALIZED',now())
    ON CONFLICT (site_id, attendance_date) DO UPDATE SET status = 'FINALIZED', finalized_at = now() RETURNING id`, [users.mainSite])).rows[0].id;
  await pool.query(`INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id, department_id, status_id) SELECT $1,$2,'2026-10-20',$3,$4,id FROM attendance_statuses WHERE code = 'PRESENT'`,
    [session, emp.reg, users.mainSite, users.departmentA]);
});

after(async () => {
  await pool.query("DELETE FROM module_states");
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE'), is_active = false WHERE id = $1", [users.it]);
  await server.close();
  await pool.end();
});

test("registry: valid trusted definitions only; every permission exists; duplicates and bad definitions fail fast", async () => {
  assert.ok(PROVIDERS.length >= 100);
  const { rows } = await pool.query("SELECT code FROM permissions");
  const known = new Set(rows.map((r) => r.code));
  for (const p of PROVIDERS) {
    for (const c of [...p.permissions, ...(p.requires ?? [])]) assert.ok(known.has(c), `${p.id}: unknown permission ${c}`);
    assert.ok(p.id.startsWith(`${p.module}.`));
  }
  const base = { id: "leave.x", module: "leave", category: "LEAVE", title: "Synthetic", description: "Synthetic description", confidentiality: "INTERNAL", permissions: ["leave.export"], render: () => ({}) };
  assert.throws(() => buildRegistry([base, base]), /Duplicate report id/);
  assert.throws(() => buildRegistry([{ ...base, module: "inventory", id: "inventory.x" }]), /unknown or unimplemented module/);
  assert.throws(() => buildRegistry([{ ...base, filters: { sql: {} } }]), /Unknown filter/);
  assert.throws(() => buildRegistry([{ ...base, self: true, filters: { employeeId: {} } }]), /self-service/);
  assert.throws(() => buildRegistry([{ ...base, id: "gate_pass.x" }]), /must start with its module id/);
});

test("discovery follows permissions, DENY, custom roles and keeps IT authority away from business data", async () => {
  const employee = await call(tokens.employee, "GET", "/report-center/catalog");
  ok(employee);
  assert.ok(employee.body.data.reports.every((r) => r.self || ["MATERIALS", "RECEIVING", "PROCUREMENT"].includes(r.category)), "an ordinary employee sees My reports (plus anything their role explicitly grants)");
  assert.ok(ids(employee).includes("leave.my-requests") && ids(employee).includes("attendance.my-history"));
  assert.ok(!ids(employee).some((id) => id.startsWith("access_governance.") || id.startsWith("workforce.employee")));

  const hr = ids(await call(tokens.hr, "GET", "/report-center/catalog"));
  assert.ok(hr.includes("leave.requests") && hr.includes("attendance.monthly-register") && hr.includes("workforce.employee-master"));
  assert.ok(!hr.some((id) => id.startsWith("access_governance.") || id.startsWith("system_administration.")), "HR has no administration export authority");

  const it = ids(await call(tokens.it, "GET", "/report-center/catalog"));
  assert.ok(it.includes("access_governance.accounts") && it.includes("system_administration.audit"));
  assert.ok(!it.some((id) => /^(workforce|leave|rotation|attendance|workforce_insights|procurement)\./.test(id)), "technical administration grants no workforce or procurement reports");
  assert.equal((await exportFile(tokens.it, xlsx("workforce.employee-master"))).status, 403);

  assert.ok(!ids(await call(tokens.deniedHr, "GET", "/report-center/catalog")).some((id) => id.startsWith("leave.") && !id.startsWith("leave.my")), "DENY wins");
  assert.equal((await exportFile(tokens.deniedHr, xlsx("leave.requests"))).status, 403);
  assert.ok(ids(await call(tokens.custom, "GET", "/report-center/catalog")).includes("leave.balances"), "custom role grants work");
  assert.ok(!ids(await call(tokens.teamLead, "GET", "/report-center/catalog")).includes("procurement.purchasing-history"), "price-only report hidden without price access");
});

test("monthly register: one column per day for every month length, roster-based, unmarked vs not expected, typed and laid out", async () => {
  const r = await exportFile(tokens.hr, xlsx("attendance.monthly-register", { siteId: users.mainSite, period: "CUSTOM", from: "2026-10-01", to: "2026-10-31" }));
  assert.equal(r.status, 200, r.json && JSON.stringify(r.json));
  assert.match(r.type, /spreadsheetml/);
  assert.match(r.disposition, /attendance_monthly_register_\d{4}-\d{2}-\d{2}\.xlsx/);
  const wb = await workbookOf(r.buffer);
  for (const name of ["About", "Attendance Register", "Department Summary", "Summary", "Status Legend"]) assert.ok(wb.getWorksheet(name), name);
  const sheet = wb.getWorksheet("Attendance Register");
  assert.match(String(sheet.getCell("A4").value), /Report attendance\.monthly-register · Confidential/);
  assert.deepEqual([sheet.views[0].xSplit, sheet.views[0].ySplit, sheet.views[0].state], [4, 5, "frozen"]);
  assert.equal(sheet.pageSetup.orientation, "landscape");
  assert.equal(sheet.pageSetup.printTitlesRow, "5:5");
  assert.ok(sheet.autoFilter);
  const header = sheet.getRow(5).values;
  const unmarkedCol = header.indexOf("Unmarked");
  const outsideCol = header.indexOf("Not expected");
  let mine;
  sheet.eachRow((row, n) => { if (n > 5 && String(row.getCell(1).value) === `RC-REG-${run}`) mine = row; });
  assert.ok(mine, "employee present");
  assert.ok(String(mine.getCell(2).value).startsWith("'="), "formula-leading names are neutralized");
  const day = (d) => mine.getCell(4 + d).value;
  assert.equal(day(14), "·", "before eligibility: not expected");
  assert.equal(day(20), "P");
  assert.ok(day(21) === null || day(21) === "", "expected but unmarked stays blank, never Absent");
  assert.equal(mine.getCell(unmarkedCol).value, 16);
  assert.equal(mine.getCell(outsideCol).value, 14);
  sheet.eachRow((row) => row.eachCell((cell) => assert.notEqual(cell.type, ExcelJS.ValueType.Formula)));
  const about = wb.getWorksheet("About");
  const aboutText = [];
  about.eachRow((row, n) => { if (n > 5) aboutText.push(`${row.getCell(1).value}: ${row.getCell(2).value}`); });
  assert.ok(aboutText.some((t) => /Filters: Period: 2026-10-01 to 2026-10-31 · Site: /.test(t)), "filters recorded in the workbook");

  for (const [from, to, n] of [["2028-02-01", "2028-02-29", 29], ["2027-02-01", "2027-02-28", 28], ["2026-04-01", "2026-04-30", 30]]) {
    const m = await workbookOf((await exportFile(tokens.hr, xlsx("attendance.monthly-register", { siteId: users.mainSite, period: "CUSTOM", from, to }))).buffer);
    const h = m.getWorksheet("Attendance Register").getRow(5).values;
    assert.ok(String(h[4 + n]).startsWith(`${n}\n`) && h.indexOf("Present") === 5 + n, `${from}: ${n} day columns`);
  }
});

test("filters: unsupported, unbounded or out-of-scope requests are refused, not silently changed", async () => {
  const bad = await exportFile(tokens.hr, xlsx("leave.requests", { sql: "1" }));
  assert.equal(bad.status, 400);
  assert.match(bad.json.error.message, /doesn't support the filter\(s\): sql/);
  assert.equal((await exportFile(tokens.hr, xlsx("attendance.monthly-register", { siteId: users.mainSite, period: "CUSTOM", from: "2026-01-01", to: "2026-03-01" }))).status, 400);
  assert.equal((await exportFile(tokens.hr, xlsx("attendance.monthly-register", { period: "PREVIOUS_MONTH" }))).status, 400, "required site");
  assert.equal((await exportFile(tokens.hr, xlsx("attendance.daily", { siteId: users.otherSite }))).status, 403, "another site");
  assert.equal((await exportFile(tokens.hr, { format: "XLSX", reports: [{ id: "leave.requests" }, { id: "leave.balances" }] })).status, 400);
  assert.equal((await exportFile(tokens.hr, { format: "ZIP", reports: Array.from({ length: 11 }, () => ({ id: "leave.balances" })) })).status, 400);
});

test("self-service: own records only, whatever the request says", async () => {
  ok(await call(tokens.employee, "GET", "/report-center/catalog"));
  const mine = await exportFile(tokens.employee, xlsx("leave.my-requests"));
  assert.equal(mine.status, 200, mine.json && JSON.stringify(mine.json));
  assert.equal((await exportFile(tokens.employee, xlsx("leave.my-requests", { employeeId: emp.reg }))).status, 400, "no employee choice on self reports");
  assert.equal((await exportFile(tokens.employee, xlsx("leave.requests"))).status, 403);
  const direct = await fetch(`${server.baseUrl}/api/v1/leave/reports/my-balances?employeeId=${emp.reg}`, { headers: { Cookie: tokens.employee, Origin: "http://localhost:5173" } });
  assert.equal(direct.status, 403, "direct endpoint refuses another employee");
  const own = await workbookOf((await exportFile(tokens.employee, xlsx("workforce.my-employment"))).buffer);
  assert.ok(own.getWorksheet("My employment record"));
  assert.equal((await exportFile(tokens.employee, xlsx("attendance.my-month", { period: "PREVIOUS_MONTH" }))).status, 200);
});

test("combined workbook and ZIP: validated together, unique sheet names, contents, manifest with checksums", async () => {
  const selection = [{ id: "leave.balances" }, { id: "leave.requests" }, { id: "attendance.site", filters: { siteId: users.mainSite } }];
  const combined = await exportFile(tokens.hr, { format: "COMBINED", reports: selection });
  assert.equal(combined.status, 200, combined.json && JSON.stringify(combined.json));
  const wb = await workbookOf(combined.buffer);
  const names = wb.worksheets.map((w) => w.name);
  assert.equal(names[0], "Contents");
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length, "unique names");
  assert.ok(names.every((n) => n.length <= 31 && !/[[\]:*?/\\]/.test(n)));
  assert.ok(names.some((n) => n.startsWith("1. ")) && names.some((n) => n.startsWith("3. ")));
  const contents = [];
  wb.getWorksheet("Contents").eachRow((row, n) => { if (n > 5 && typeof row.getCell(1).value === "number") contents.push(row.getCell(3).value); });
  assert.deepEqual(contents, ["leave.balances", "leave.requests", "attendance.site"]);

  const zip = await exportFile(tokens.hr, { format: "ZIP", reports: selection });
  assert.equal(zip.status, 200);
  assert.equal(zip.type, "application/zip");
  const archive = await JSZip.loadAsync(zip.buffer);
  const entries = Object.keys(archive.files);
  assert.ok(entries.every((n) => /^(\d{2}_[a-z0-9_]+\.xlsx|manifest\.json)$/.test(n)), entries.join());
  const manifest = JSON.parse(await archive.file("manifest.json").async("string"));
  assert.equal(manifest.files.length, 3);
  assert.equal(manifest.exportReference, zip.reference);
  for (const f of manifest.files) {
    const bytes = await archive.file(f.file).async("nodebuffer");
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), f.sha256, f.file);
    assert.ok((await workbookOf(bytes)).getWorksheet("About"));
  }

  const mixed = await exportFile(tokens.hr, { format: "COMBINED", reports: [{ id: "leave.balances" }, { id: "access_governance.accounts" }] });
  assert.equal(mixed.status, 403, "one unauthorized report refuses the whole export");
  assert.equal((await pool.query("SELECT status FROM report_exports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1", [users.hr])).rows[0].status, "REJECTED");
});

test("procurement price confidentiality holds through the center", async () => {
  const lead = await exportFile(tokens.teamLead, xlsx("procurement.demand-history"));
  assert.equal(lead.status, 200, lead.json && JSON.stringify(lead.json));
  const leadBook = await workbookOf(lead.buffer);
  // No price column in any data sheet (column headers live on row 5).
  const leadHeaders = leadBook.worksheets.filter((w) => !["About", "Summary"].includes(w.name)).flatMap((w) => w.getRow(5).values.filter(Boolean).map(String));
  assert.ok(leadHeaders.length > 5);
  assert.ok(!leadHeaders.some((h) => /price|amount|estimate|total/i.test(h)), leadHeaders.join());
  assert.equal((await exportFile(tokens.teamLead, xlsx("procurement.purchasing-history"))).status, 403);
  for (const report of ["procurement.pricing-revisions", "procurement.previous-price-comparison"]) {
    assert.equal((await exportFile(tokens.teamLead, xlsx(report))).status, 403);
  }
  const ceo = await workbookOf((await exportFile(tokens.ceo, xlsx("procurement.demand-history"))).buffer);
  assert.ok(ceo.worksheets.some((s) => s.getRow(5).values.includes("Estimated Unit Price")), "authorized users get price columns");
});

test("administration exports never contain secrets", async () => {
  const r = await exportFile(tokens.it, { format: "COMBINED", reports: [{ id: "access_governance.accounts" }, { id: "access_governance.effective-permissions" }, { id: "access_governance.overrides" }, { id: "system_administration.integrations" }] });
  assert.equal(r.status, 200, r.json && JSON.stringify(r.json));
  const { rows: [u] } = await pool.query("SELECT password_hash FROM users WHERE id = $1", [users.hr]);
  const text = r.buffer.toString("latin1");
  assert.ok(!text.includes(u.password_hash.slice(0, 20)));
  const wb = await workbookOf(r.buffer);
  const headers = wb.worksheets.flatMap((s) => s.getRow(5).values.filter(Boolean).map(String));
  assert.ok(!headers.some((h) => /password hash|secret|token|recovery code|credential/i.test(h)), headers.join());
  assert.ok(headers.includes("Two-step verification"));
});

test("disabled and read-only modules; the center can be switched off without stopping module exports", async () => {
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('leave', NULL, 'DISABLED', 'synthetic')");
  try {
    const c = (await call(tokens.hr, "GET", "/report-center/catalog")).body.data;
    assert.ok(!c.reports.some((r) => r.module === "leave"));
    assert.ok(c.unavailable.includes("Leave"));
    const r = await exportFile(tokens.hr, xlsx("leave.balances"));
    assert.equal(r.status, 400);
    assert.match(r.json.error.message, /unavailable/);
    assert.equal((await exportFile(tokens.hr, xlsx("attendance.site", { siteId: users.mainSite }))).status, 200, "unrelated reports keep working");
  } finally {
    await pool.query("DELETE FROM module_states");
  }
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('leave', NULL, 'READ_ONLY', 'synthetic')");
  try {
    assert.ok((await call(tokens.hr, "GET", "/report-center/catalog")).body.data.reports.find((r) => r.id === "leave.balances").readOnly);
    assert.equal((await exportFile(tokens.hr, xlsx("leave.balances"))).status, 200, "historical reports stay available");
  } finally {
    await pool.query("DELETE FROM module_states");
  }
  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('report_center', NULL, 'DISABLED', 'synthetic')");
  try {
    assert.notEqual((await call(tokens.hr, "GET", "/report-center/catalog")).status, 200);
    const direct = await fetch(`${server.baseUrl}/api/v1/leave/reports/balances`, { headers: { Cookie: tokens.hr, Origin: "http://localhost:5173" } });
    assert.equal(direct.status, 200, "module-owned export unaffected");
  } finally {
    await pool.query("DELETE FROM module_states");
  }
});

test("history, re-run under current permissions, saved configurations and audit", async () => {
  const first = await exportFile(tokens.custom, xlsx("leave.balances"));
  assert.equal(first.status, 200);
  const mine = (await call(tokens.custom, "GET", "/report-center/exports")).body.data;
  const entry = mine.find((x) => x.id === first.reference);
  assert.ok(entry && entry.status === "SUCCEEDED" && entry.reports[0].title === "Leave balances by category" && typeof entry.reports[0].rows === "number");
  assert.ok(!(await call(tokens.hr, "GET", "/report-center/exports")).body.data.some((x) => x.id === first.reference), "others' history is private");
  assert.equal((await call(tokens.hr, "GET", "/report-center/exports?all=true")).status, 403);
  assert.ok((await call(tokens.ceo, "GET", "/report-center/exports?all=true")).body.data.some((x) => x.id === first.reference), "auditors see metadata");
  assert.ok((await pool.query("SELECT 1 FROM governance_audit_log WHERE action = 'REPORT_EXPORTED' AND metadata->>'exportId' = $1", [first.reference])).rowCount);

  ok(await call(tokens.custom, "POST", "/report-center/saved", { name: "Monthly balances", format: "XLSX", reports: [{ id: "leave.balances", filters: {} }] }));
  const saved = (await call(tokens.custom, "GET", "/report-center/saved")).body.data;
  assert.equal(saved[0].usable, true);
  assert.equal((await call(tokens.custom, "POST", "/report-center/saved", { name: "monthly BALANCES", format: "XLSX", reports: [{ id: "leave.balances" }] })).status, 400, "names are unique");
  assert.equal((await call(tokens.custom, "POST", "/report-center/saved", { name: "Not mine", format: "XLSX", reports: [{ id: "access_governance.accounts" }] })).status, 403);

  await pool.query(`INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason) SELECT $1, id, 'DENY', $2, 'revoked' FROM permissions WHERE code = 'leave.export'`, [users.custom, users.ceo]);
  const rerun = await fetch(`${server.baseUrl}/api/v1/report-center/exports/${first.reference}/rerun`, { method: "POST", headers: { Cookie: tokens.custom, Origin: "http://localhost:5173" } });
  assert.equal(rerun.status, 403, "history never bypasses current permissions");
  const runSaved = await fetch(`${server.baseUrl}/api/v1/report-center/saved/${saved[0].id}/run`, { method: "POST", headers: { Cookie: tokens.custom, Origin: "http://localhost:5173" } });
  assert.equal(runSaved.status, 403);
  assert.equal((await call(tokens.custom, "GET", "/report-center/saved")).body.data[0].usable, false);
  ok(await call(tokens.custom, "POST", `/report-center/saved/${saved[0].id}/archive`));
  assert.equal((await call(tokens.custom, "GET", "/report-center/saved")).body.data.length, 0);
  const stored = (await pool.query("SELECT reports FROM report_exports WHERE id = $1", [first.reference])).rows[0].reports;
  assert.ok(!JSON.stringify(stored).includes("Available"), "history stores the request, never the contents");
});

test("resource limits: one export per user at a time", async () => {
  const slow = { id: "leave.slow-test", module: "leave", category: "LEAVE", title: "Slow synthetic", description: "Synthetic slow report", confidentiality: "INTERNAL",
    permissions: ["leave.export"], filters: {}, formats: ["XLSX"], scopes: [], render: async (actor, f, { workbook }) => { workbook.addWorksheet("x"); await new Promise((r) => setTimeout(r, 300)); return { count: 0 }; } };
  PROVIDERS.push(slow);
  try {
    const actor = { id: users.hr, role: "HR", siteId: users.mainSite, permissions: new Set(["leave.export"]), employeeId: null };
    const results = await Promise.allSettled([runExport(actor, xlsx("leave.slow-test")), runExport(actor, xlsx("leave.slow-test"))]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(results.find((r) => r.status === "rejected").reason.statusCode, 429);
  } finally {
    PROVIDERS.splice(PROVIDERS.indexOf(slow), 1);
  }
});

test("every registered report generates a valid workbook for an authorized synthetic user", async () => {
  const sample = { siteId: users.mainSite };
  const failures = [];
  for (const p of PROVIDERS) {
    const token = p.self ? tokens.employee : p.module === "access_governance" || p.module === "system_administration" || p.module === "notifications" ? tokens.ceo
      : p.module === "gate_pass" ? tokens.manager : p.module === "procurement" || p.module === "material_demand" || p.module === "material_catalog" || p.module === "fleet" || p.module === "receiving" ? tokens.ceo : tokens.ceo;
    const filters = {};
    if (p.filters.siteId?.required) filters.siteId = sample.siteId;
    if (p.filters.employeeId?.required) filters.employeeId = emp.reg;
    const r = await exportFile(token, xlsx(p.id, filters));
    if (r.status !== 200) { failures.push(`${p.id}: ${r.status} ${r.json?.error?.message}`); continue; }
    const wb = await workbookOf(r.buffer);
    if (!wb.getWorksheet("About") || wb.worksheets.length < 2) failures.push(`${p.id}: missing sheets`);
  }
  assert.deepEqual(failures, []);
});


test("an export history insert failure releases its per-user resource slot", async () => {
  const actor = { id: users.hr, role: "HR", siteId: users.mainSite, permissions: new Set(["leave.export"]), employeeId: null };
  const query = pool.query;
  let injected = false;
  pool.query = function(sql, ...args) {
    if (!injected && String(sql).startsWith("INSERT INTO report_exports") && String(sql).includes("'RUNNING'")) {
      injected = true;
      return Promise.reject(new Error("Synthetic export history unavailable"));
    }
    return query.call(this, sql, ...args);
  };
  try { await assert.rejects(runExport(actor, xlsx("leave.requests")), /Synthetic export history unavailable/); }
  finally { pool.query = query; }
  assert.equal(injected, true);
  const retry = await runExport(actor, xlsx("leave.requests"));
  assert.ok(retry.buffer.length > 0, "failed admission cannot permanently block this user's exports");
});


test("backup activity exports metadata under backup audit authority without recovery secrets", async () => {
  const {rows:[run]} = await pool.query(`INSERT INTO backup_runs(kind,trigger,status,summary,error,key_ids,size_bytes,file_count,files_missing,verified_at)
    VALUES('FULL','TEST','COMPLETED',$1,'synthetic-private-error',ARRAY['synthetic-private-key-id'],1024,1,0,now()) RETURNING id`,
    [JSON.stringify({complete:true,privateToken:"synthetic-private-payload"})]);
  for(const role of ["employee","hr","um"])assert.equal((await exportFile(tokens[role],xlsx("backup.activity"))).status,403);
  const result = await exportFile(tokens.it,xlsx("backup.activity"));assert.equal(result.status,200);
  const workbook = await workbookOf(result.buffer);const cells=JSON.stringify(workbook.model);
  assert.ok(cells.includes(run.id));assert.ok(cells.includes("Verified full recovery point"));
  for(const secret of ["synthetic-private-error","synthetic-private-key-id","synthetic-private-payload"])assert.ok(!cells.includes(secret));
  await pool.query("UPDATE backup_runs SET summary=$2 WHERE id=$1",[run.id,JSON.stringify({complete:false})]);
  const incomplete=await workbookOf((await exportFile(tokens.it,xlsx("backup.activity"))).buffer);
  assert.ok(JSON.stringify(incomplete.model).includes("Not a verified full recovery point"));
});

// Acceptance review A-2: module export endpoints share the Report Center's
// per-process admission bound instead of generating workbooks unbounded.
test("module export endpoints share the export admission bound and release it after each response", async () => {
  const legacy = () => fetch(`${server.baseUrl}/api/v1/reports/workforce/employee-master.xlsx`, { headers: { Cookie: tokens.hr, Origin: "http://localhost:5173" } });
  const first = await legacy();
  assert.equal(first.status, 200);
  await first.arrayBuffer();
  const second = await legacy();
  assert.equal(second.status, 200, "the slot is released once a response finishes");
  await second.arrayBuffer();

  const own = acquireExportSlot(users.hr);
  try {
    const busy = await legacy();
    assert.equal(busy.status, 429);
    assert.equal((await busy.json()).error.code, "EXPORT_BUSY");
    assert.equal((await exportFile(tokens.hr, xlsx("workforce.employee-master"))).status, 429, "the Report Center sees the same slot");
  } finally { own(); }

  const others = Array.from({ length: LIMITS.concurrentGlobal }, () => acquireExportSlot(crypto.randomUUID()));
  try {
    assert.equal((await legacy()).status, 429, "the process-wide bound covers module endpoints");
  } finally { for (const release of others) release(); }
  const after = await legacy();
  assert.equal(after.status, 200);
  await after.arrayBuffer();
});
