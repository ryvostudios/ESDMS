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
