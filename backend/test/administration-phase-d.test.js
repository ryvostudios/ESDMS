// D-SET V2.1 Phase D: account creation and details, notification console,
// security monitoring, and business record corrections.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";

let server, users, ceo, ceoPlain, hr, employee;
const run = Date.now().toString(36);
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });

async function makeUser(key, role, siteId = users.mainSite) {
  const email = `phased-${key}-${run}@test.eset.local`;
  const id = (await pool.query(
    "INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,$2,$3,(SELECT id FROM roles WHERE name=$4),$5) RETURNING id",
    [email, await argon2.hash(TEST_PASSWORD), `Phase D ${key}`, role, siteId])).rows[0].id;
  return { id, email };
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  ceoPlain = await authHeader(server.baseUrl, "ceo@test.eset.local");
  ceo = await withStepUp(server.baseUrl, ceoPlain);
  hr = await authHeader(server.baseUrl, "hr@test.eset.local");
  employee = await authHeader(server.baseUrl, "employee@test.eset.local");
});
after(async () => { await server.close(); });

test("account creation returns a one-time password; the account must choose its own at first sign-in", async () => {
  assert.equal((await call(hr, "POST", "/users", { email: `x-${run}@test.eset.local`, fullName: "Not allowed", role: "EMPLOYEE" })).status, 403);
  const email = `phased-new-${run}@test.eset.local`;
  const created = await call(ceo, "POST", "/users", { email, fullName: "Phase D New", role: "EMPLOYEE", siteId: users.mainSite });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const temporary = created.body.data.temporaryPassword;
  const login = await apiRequest(server.baseUrl, "POST", "/api/v1/auth/login", { body: { email, password: temporary } });
  assert.equal(login.status, 200);
  assert.equal(login.body.data.user.mustChangePassword, true);
  const options = await call(ceo, "GET", "/users/assignment-options");
  assert.equal(options.status, 200);
  assert.ok(options.body.data.sites.some((s) => s.id === users.mainSite));
  assert.equal((await call(employee, "GET", "/users/assignment-options")).status, 403);
});

test("edit account details: name, department and (for unlinked accounts, company-wide) site; audited and guarded", async () => {
  const u = await makeUser("details", "EMPLOYEE");
  const patch = (token, body) => call(token, "PATCH", `/users/${u.id}/details`, body);
  assert.equal((await patch(ceoPlain, { fullName: "Renamed", reason: "Spelling fix" })).status, 403, "step-up");
  assert.equal((await patch(ceo, { reason: "Nothing" })).status, 400, "nothing to change");
  const ok = await patch(ceo, { fullName: "Phase D Renamed", departmentId: users.departmentA, reason: "Spelling fix" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const moved = await patch(ceo, { siteId: users.otherSite, reason: "Relocated to the other site" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.data.departmentId, null, "a department never crosses sites");
  const row = (await pool.query("SELECT full_name, site_id FROM users WHERE id = $1", [u.id])).rows[0];
  assert.deepEqual(row, { full_name: "Phase D Renamed", site_id: users.otherSite });
  assert.equal((await patch(ceo, { departmentId: users.departmentA, reason: "Wrong site department" })).status, 400);
  assert.equal((await call(ceo, "PATCH", `/users/${users.ceo}/details`, { fullName: "Me", reason: "Self edit" })).status, 403, "never self / CEO");
  const audit = await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'USER_DETAILS_CHANGED' AND target_user_id = $1", [u.id]);
  assert.equal(audit.rows[0].n, 2);

  const linked = await makeUser("linked", "EMPLOYEE");
  await pool.query(
    "INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id, user_id) VALUES ($1,'Linked',$2,'2026-01-01',$3,$4)",
    [`PD-L-${run}`, users.mainSite, users.hr, linked.id]);
  assert.equal((await call(ceo, "PATCH", `/users/${linked.id}/details`, { siteId: users.otherSite, reason: "Should follow employee" })).status, 400);
});

test("notification console: a failed delivery can be voided once and is never retried afterwards", async () => {
  const id = (await pool.query(
    `INSERT INTO notification_outbox (channel, event_type, entity_type, entity_id, payload, status, recipient_site_id, attempts)
     VALUES ('SYSTEM', 'phase-d.test', 'GATE_PASS', gen_random_uuid(), '{}'::jsonb, 'FAILED', $1, 5) RETURNING id`, [users.mainSite])).rows[0].id;
  assert.equal((await call(employee, "POST", `/notifications/admin/failures/${id}/void`, { reason: "Not needed" })).status, 403);
  assert.equal((await call(ceo, "POST", `/notifications/admin/failures/${id}/void`, { reason: "no" })).status, 400, "reason required");
  assert.equal((await call(ceo, "POST", `/notifications/admin/failures/${id}/void`, { reason: "Recipient left the company" })).status, 200);
  assert.equal((await call(ceo, "POST", `/notifications/admin/failures/${id}/void`, { reason: "Again" })).status, 409, "only once");
  assert.equal((await call(ceo, "POST", `/notifications/admin/failures/${id}/retry`)).status, 409, "VOID is final");
  assert.equal((await pool.query("SELECT status FROM notification_outbox WHERE id = $1", [id])).rows[0].status, "VOID");
  const audit = await pool.query("SELECT metadata->>'reason' AS reason FROM governance_audit_log WHERE action = 'NOTIFICATION_VOIDED' AND metadata->>'outboxId' = $1", [id]);
  assert.equal(audit.rows[0].reason, "Recipient left the company");
});

test("security monitoring: company-wide for the CEO, refused without audit authority, tracks sign-ins", async () => {
  const before = (await pool.query("SELECT last_sign_in_at FROM users WHERE id = $1", [users.employee])).rows[0].last_sign_in_at;
  await authHeader(server.baseUrl, "employee@test.eset.local");
  await new Promise((r) => setTimeout(r, 100));
  const afterSignIn = (await pool.query("SELECT last_sign_in_at FROM users WHERE id = $1", [users.employee])).rows[0].last_sign_in_at;
  assert.ok(afterSignIn && (!before || afterSignIn > before), "sign-in time recorded");

  const overview = await call(ceoPlain, "GET", "/cms/security-monitoring");
  assert.equal(overview.status, 200);
  assert.equal(overview.body.data.scope, "company");
  for (const key of ["accounts", "privileged", "expiringAccess", "events30Days", "escalationAttempts", "recentActivity"]) assert.ok(key in overview.body.data, key);
  assert.match(overview.body.data.signInThrottle, /does not lift/);
  assert.ok(!JSON.stringify(overview.body.data).includes("password_hash"));
  assert.equal((await call(employee, "GET", "/cms/security-monitoring")).status, 403);
});

// --- Phase D part 2: record corrections ---------------------------------------
import { randomUUID } from "node:crypto";
import { buildApprovedIpo, createFinalizedDc, recordPurchase } from "./procurement-chain-helpers.js";
import { currentDateInAppTimezone } from "../src/shared/time/app-timezone.js";

async function newEmployee(code) {
  const created = await call(ceo, "POST", "/employees", { employeeCode: code, fullLegalName: `Correction ${code}`, siteId: users.mainSite, joiningDate: "2026-01-01", departmentId: users.departmentA, confirmDuplicateOverride: true });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.data.id;
}
const assignmentsOf = async (id) => (await pool.query("SELECT id, site_id, department_id, effective_date FROM employment_assignments WHERE employee_id = $1 ORDER BY effective_date, created_at", [id])).rows;

test("assignment correction: only the latest assignment, same site, audited with before/after", async () => {
  const id = await newEmployee(`PDA-${run}`);
  const transfer = await call(ceo, "POST", `/employees/${id}/transfer`, { departmentId: users.departmentB, effectiveDate: currentDateInAppTimezone(), reason: "Moved team" });
  assert.equal(transfer.status, 201, JSON.stringify(transfer.body));
  const [first, latest] = await assignmentsOf(id);
  assert.equal((await call(ceo, "POST", `/employees/${id}/assignments/${first.id}/correct`, { departmentId: users.departmentB, reason: "Wrong row" })).status, 409, "not the latest");
  assert.equal((await call(ceoPlain, "POST", `/employees/${id}/assignments/${latest.id}/correct`, { departmentId: users.departmentA, reason: "Typo dept" })).status, 403, "step-up");
  assert.equal((await call(hr, "POST", `/employees/${id}/assignments/${latest.id}/correct`, { departmentId: users.departmentA, reason: "Typo dept" })).status, 403, "step-up for HR too");
  const ok = await call(ceo, "POST", `/employees/${id}/assignments/${latest.id}/correct`, { departmentId: users.departmentA, reason: "Wrong department picked" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await assignmentsOf(id))[1].department_id, users.departmentA);
  const audit = await pool.query("SELECT metadata FROM governance_audit_log WHERE action = 'ASSIGNMENT_CORRECTED' AND target_employee_id = $1", [id]);
  assert.equal(audit.rows[0].metadata.before.departmentId, users.departmentB);
  assert.equal(audit.rows[0].metadata.after.departmentId, users.departmentA);
});

test("transfer reversal restores the previous assignment, including the site; the only assignment cannot be reversed", async () => {
  const id = await newEmployee(`PDR-${run}`);
  const [only] = await assignmentsOf(id);
  assert.equal((await call(ceo, "POST", `/employees/${id}/assignments/${only.id}/reverse`, { reason: "Nothing to reverse" })).status, 409);
  const moved = await call(ceo, "POST", `/employees/${id}/transfer`, { siteId: users.otherSite, departmentId: users.otherSiteDepartment, effectiveDate: currentDateInAppTimezone(), reason: "Wrong site" });
  assert.equal(moved.status, 201, JSON.stringify(moved.body));
  const latest = (await assignmentsOf(id)).at(-1);
  const reversed = await call(ceo, "POST", `/employees/${id}/assignments/${latest.id}/reverse`, { reason: "Transferred by mistake" });
  assert.equal(reversed.status, 200, JSON.stringify(reversed.body));
  assert.equal((await assignmentsOf(id)).length, 1);
  assert.equal((await pool.query("SELECT primary_site_id FROM employees WHERE id = $1", [id])).rows[0].primary_site_id, users.mainSite);
  const history = await pool.query("SELECT summary FROM employee_business_history WHERE employee_id = $1 AND event_type = 'TRANSFER_REVERSED'", [id]);
  assert.equal(history.rows[0].summary.removed.siteId, users.otherSite);
});

test("attendance reopen: day returns to draft, consumers are told, and re-finalizing is announced again", async () => {
  const site = (await pool.query("INSERT INTO sites (code, name) VALUES ($1, $2) RETURNING id", [`PDT-${run}`.slice(0, 20).toUpperCase(), `Reopen site ${run}`])).rows[0].id;
  const dept = (await pool.query("INSERT INTO departments (name, site_id) VALUES ($1, $2) RETURNING id", [`Reopen dept ${run}`, site])).rows[0].id;
  const emp = (await pool.query("INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id) VALUES ($1,'Reopen Person',$2,'2025-01-01',$3) RETURNING id", [`PDT-E-${run}`, site, users.hr])).rows[0].id;
  await pool.query("INSERT INTO employment_assignments (employee_id, site_id, department_id, effective_date, created_by_user_id) VALUES ($1,$2,$3,'2025-01-01',$4)", [emp, site, dept, users.hr]);
  // Enrolled for the reopened day only, so other suites never see this site as missing a sheet.
  await pool.query("INSERT INTO attendance_eligibility (employee_id, effective_from, effective_to, reason, created_by_user_id) VALUES ($1,'2026-12-01','2026-12-01','synthetic',$2)", [emp, users.hr]);
  const date = "2026-12-01";
  const session = (await pool.query("INSERT INTO attendance_sessions (site_id, attendance_date, status, finalized_at, finalized_by_user_id) VALUES ($1,$2,'FINALIZED',now(),$3) RETURNING id, revision", [site, date, users.ceo])).rows[0];
  const record = (await pool.query(
    "INSERT INTO attendance_records (session_id, employee_id, attendance_date, site_id, department_id, status_id) SELECT $1,$2,$3,$4,$5,id FROM attendance_statuses WHERE code = 'PRESENT' RETURNING id",
    [session.id, emp, date, site, dept])).rows[0].id;
  await pool.query("INSERT INTO attendance_events (record_id, employee_id, attendance_date, record_revision, event_type) VALUES ($1,$2,$3,1,'FINALIZED')", [record, emp, date]);

  assert.equal((await call(hr, "POST", "/attendance/sheet/reopen", { siteId: site, date, revision: session.revision, reason: "Wrong status" })).status, 403);
  assert.equal((await call(ceo, "POST", "/attendance/sheet/reopen", { siteId: site, date, revision: session.revision + 5, reason: "Stale" })).status, 409);
  const reopened = await call(ceo, "POST", "/attendance/sheet/reopen", { siteId: site, date, revision: session.revision, reason: "Wrong status recorded" });
  assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
  assert.equal((await pool.query("SELECT status FROM attendance_sessions WHERE id = $1", [session.id])).rows[0].status, "DRAFT");
  const finalized = await call(ceoPlain, "POST", "/attendance/sheet/finalize", { siteId: site, date, revision: reopened.body.data.revision });
  assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
  const events = await pool.query("SELECT event_type, record_revision FROM attendance_events WHERE record_id = $1 ORDER BY record_revision", [record]);
  assert.deepEqual(events.rows.map((e) => `${e.event_type}@${e.record_revision}`), ["FINALIZED@1", "REOPENED@2", "FINALIZED@3"]);
  const audit = await pool.query("SELECT metadata->>'reason' AS reason, scope_site_id FROM governance_audit_log WHERE action = 'ATTENDANCE_REOPENED' AND metadata->>'sessionId' = $1", [session.id]);
  assert.equal(audit.rows[0].reason, "Wrong status recorded");
  assert.equal(audit.rows[0].scope_site_id, site, "audit is filed under the attendance site");

});

test("receipt rejection: an unconfirmed receipt is voided (quantity receivable again); a confirmed one never", async () => {
  const tokens = {
    ceo: ceoPlain,
    teamLead: await authHeader(server.baseUrl, "teamlead@test.eset.local"),
    siteManager: await authHeader(server.baseUrl, "manager@test.eset.local"),
  };
  const ctx = { baseUrl: server.baseUrl, tokens };
  const uomId = (await apiRequest(server.baseUrl, "GET", "/api/v1/material-catalog/units-of-measure", { token: ceoPlain })).body.data[0].id;
  const built = await buildApprovedIpo(ctx, { uomId, quantities: [10] });
  const purchased = await recordPurchase(ctx, built.ipoId, [{ ipoLineId: built.ipoLines[0].id, quantity: "10", actualUnitPrice: "5.00" }]);
  assert.equal(purchased.status, 200, `purchase ${JSON.stringify(purchased.body)}`);
  const dc = await createFinalizedDc(ctx, built.ipoId, [{ ipoLineId: built.ipoLines[0].id, quantity: "10" }]);
  const receive = (quantity) => apiRequest(server.baseUrl, "POST", `/api/v1/receiving/challans/${dc.dcId}/receipts`, {
    token: tokens.teamLead, body: { operationId: randomUUID(), lines: [{ dcLineId: dc.lines[0].id, receivedQuantity: quantity, discrepancyQuantity: "0" }] } });
  const wrong = await receive("10");
  assert.equal(wrong.status, 201, JSON.stringify(wrong.body));
  assert.equal((await receive("1")).status >= 400, true, "fully received: nothing more can be received");
  const lead = await withStepUp(server.baseUrl, tokens.teamLead);
  const voided = await call(lead, "POST", `/receiving/receipts/${wrong.body.data.receipt.id}/void`, { reason: "Counted the wrong pallet" });
  assert.equal(voided.status, 200, `${voided.status} ${JSON.stringify(voided.body)}`);
  assert.equal(voided.body.data.receipt.status, "VOIDED");
  const right = await receive("8");
  assert.equal(right.status, 201, "the voided quantity is receivable again");
  const confirmed = await call(tokens.teamLead, "POST", `/receiving/receipts/${right.body.data.receipt.id}/confirm`);
  assert.equal(confirmed.status, 200, `confirm ${JSON.stringify(confirmed.body)}`);
  assert.equal((await call(lead, "POST", `/receiving/receipts/${right.body.data.receipt.id}/void`, { reason: "Too late now" })).status, 409, "a confirmed receipt is permanent");
});

test("bulk leave adjustment: preview never writes, apply is all-or-nothing, balances stay valid", async () => {
  const today = currentDateInAppTimezone();
  const type = await call(hr, "POST", "/leave-types", { name: `Bulk ${run}`, version: { effectiveFrom: today, metered: true, annualAllowanceDays: 0, expiryMonths: 12 } });
  assert.equal(type.status, 201, JSON.stringify(type.body));
  const a = await newEmployee(`PDB1-${run}`);
  const b = await newEmployee(`PDB2-${run}`);
  const body = (extra) => ({ employeeIds: [a, b], leaveTypeId: type.body.data.id, days: 2, reason: "Year-end credit", effectiveDate: today, ...extra });
  const preview = await call(hr, "POST", "/leave/adjustments/bulk", body());
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.data.applied, false);
  assert.deepEqual(preview.body.data.results.map((r) => r.balanceAfterDays), [2, 2]);
  const count = async () => (await pool.query("SELECT count(*)::int AS n FROM entitlement_adjustments WHERE employee_id = ANY($1::uuid[])", [[a, b]])).rows[0].n;
  assert.equal(await count(), 0, "preview wrote nothing");
  assert.equal((await call(hr, "POST", "/leave/adjustments/bulk", body({ apply: true }))).body.data.applied, true);
  assert.equal(await count(), 2);
  const overdraw = await call(hr, "POST", "/leave/adjustments/bulk", body({ days: -3, apply: true }));
  assert.equal(overdraw.body.data.applied, false, "debiting below zero is refused");
  assert.equal(await count(), 2, "nothing applied when any row fails");
  assert.equal((await call(employee, "POST", "/leave/adjustments/bulk", body())).status, 403);
});
