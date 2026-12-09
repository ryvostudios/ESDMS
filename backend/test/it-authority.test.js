import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import argon2 from "argon2";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";

let server, users, tokens, itUserId, itEmployeeId;
const IT_EMAIL = "it-candidate@test.eset.local";
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const roleOf = async (id) => (await pool.query("SELECT r.name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1", [id])).rows[0].name;

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  itUserId = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id)
     VALUES ($1, $2, 'IT Candidate', (SELECT id FROM roles WHERE name = 'EMPLOYEE'), $3)
     ON CONFLICT (email) DO UPDATE SET role_id = EXCLUDED.role_id, is_active = true RETURNING id`,
    [IT_EMAIL, await argon2.hash(TEST_PASSWORD), users.mainSite],
  )).rows[0].id;
  itEmployeeId = (await pool.query(
    `INSERT INTO employees (employee_code, full_legal_name, primary_site_id, user_id, joining_date, created_by_user_id)
     VALUES ('IT-0001', 'IT Candidate', $1, $2, CURRENT_DATE, $3)
     ON CONFLICT DO NOTHING RETURNING id`,
    [users.mainSite, itUserId, users.hr],
  )).rows[0]?.id ?? (await pool.query("SELECT id FROM employees WHERE user_id = $1", [itUserId])).rows[0].id;
  tokens = {};
  for (const [key, email] of Object.entries({ ceo: "ceo", hr: "hr", um: "um", other: "teamlead-othersite" })) {
    tokens[key] = await authHeader(server.baseUrl, `${email}@test.eset.local`);
  }
  tokens.ceo = await withStepUp(server.baseUrl, tokens.ceo);
  tokens.hr = await withStepUp(server.baseUrl, tokens.hr);
});
after(async () => {
  await pool.query("DELETE FROM module_states");
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE') WHERE id = $1", [itUserId]);
  await server.close();
  await pool.end();
});

test("a job title or ordinary role change never grants IT authority", async () => {
  assert.equal((await call(tokens.ceo, "PATCH", `/users/${itUserId}/role`, { role: "IT_MANAGER" })).status, 400);
  assert.equal((await call(tokens.hr, "PUT", `/users/${itUserId}/permissions/modules.manage`, { effect: "GRANT" })).status, 403);
  const it = (await pool.query("SELECT is_system FROM roles WHERE name = 'IT_MANAGER'")).rows[0];
  assert.equal(it.is_system, true);
  const perms = (await pool.query(
    "SELECT p.code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.name = 'IT_MANAGER'",
  )).rows.map((row) => row.code);
  assert.ok(perms.includes("modules.manage") && perms.includes("roles.manage") && perms.includes("cms.branding.manage"));
  assert.ok(!perms.some((code) => /^(employees|compensation|contract|procurement|gate_pass|demand|it_authority)\./.test(code)), "administration only");
});

test("HR requests, cannot approve; the CEO approves; sessions are revoked; everything is audited", async () => {
  const oldSession = await authHeader(server.baseUrl, IT_EMAIL);
  const requested = await call(tokens.hr, "POST", "/it-authority/requests", { employeeId: itEmployeeId, reason: "Company IT Manager appointment" });
  assert.equal(requested.status, 200, JSON.stringify(requested.body));
  assert.equal((await call(tokens.hr, "POST", "/it-authority/requests", { employeeId: itEmployeeId, reason: "Duplicate" })).status, 409);
  assert.equal((await call(tokens.hr, "POST", `/it-authority/requests/${requested.body.data.id}/approve`, {})).status, 403, "HR cannot approve");
  assert.equal((await call(tokens.um, "POST", "/it-authority/requests", { employeeId: itEmployeeId, reason: "UM attempt" })).status, 403);
  assert.equal(await roleOf(itUserId), "EMPLOYEE", "nothing changes before approval");

  const approved = await call(tokens.ceo, "POST", `/it-authority/requests/${requested.body.data.id}/approve`, { reason: "Approved" });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(await roleOf(itUserId), "IT_MANAGER");
  assert.equal((await call(oldSession, "GET", "/auth/me")).status, 401, "existing sessions are revoked");
  assert.equal((await call(tokens.ceo, "POST", `/it-authority/requests/${requested.body.data.id}/approve`, {})).status, 409, "no double decision");

  const audit = await pool.query(
    "SELECT action FROM governance_audit_log WHERE target_user_id = $1 AND action LIKE 'IT_AUTHORITY_%' ORDER BY created_at",
    [itUserId],
  );
  assert.deepEqual(audit.rows.map((row) => row.action), ["IT_AUTHORITY_REQUESTED", "IT_AUTHORITY_GRANTED"]);
});

test("the IT Manager administers the platform company-wide but gets no business data and cannot touch CEO or IT authority", async () => {
  const it = await withStepUp(server.baseUrl, await authHeader(server.baseUrl, IT_EMAIL));
  const me = await call(it, "GET", "/auth/me");
  assert.equal(me.body.data.user.role, "IT_MANAGER");
  // Company-wide administration.
  const modules = await call(it, "PUT", "/cms/modules/states", {
    changes: [{ moduleId: "rotation", siteId: null, state: "MAINTENANCE" }], reason: "IT maintenance window", confirmed: true,
  });
  assert.equal(modules.status, 200, JSON.stringify(modules.body));
  assert.equal((await call(it, "PUT", "/cms/modules/states", { changes: [{ moduleId: "rotation", siteId: null, state: "ENABLED" }], reason: "Done", confirmed: true })).status, 200);
  const list = await call(it, "GET", "/users");
  assert.equal(list.status, 200);
  assert.ok(list.body.data.some((user) => user.id === users.otherSiteAdmin), "users at every site");
  assert.equal((await call(it, "GET", "/cms/audit")).status, 200);
  // A company-wide role, with business permissions it may delegate as administrator.
  const role = await call(it, "POST", "/roles", { name: `IT Built Role ${Date.now()}`, permissions: ["gate_pass.view_own"], siteId: null });
  assert.equal(role.status, 200, JSON.stringify(role.body));
  // No business data, no protected authority.
  assert.equal((await call(it, "GET", "/employees")).status, 403);
  assert.equal((await call(it, "GET", "/gate-passes")).status, 403);
  assert.equal((await call(it, "PUT", `/users/${users.ceo}/permissions/users.view`, { effect: "DENY", reason: "attempt" })).status, 403);
  assert.equal((await call(it, "POST", `/users/${users.ceo}/deactivate`)).status, 403);
  assert.equal((await call(it, "PUT", `/users/${users.hr}/permissions/it_authority.approve`, { effect: "GRANT" })).status, 403);
  assert.equal((await call(it, "GET", "/it-authority")).status, 403);
  assert.equal((await call(it, "PUT", `/users/${itUserId}/permissions/employees.view`, { effect: "GRANT" })).status, 403, "never self");
});

test("only the CEO revokes; the bootstrap script works once and only when no IT Manager exists", async () => {
  const it = await authHeader(server.baseUrl, IT_EMAIL);
  assert.equal((await call(tokens.hr, "POST", "/it-authority/revoke", { userId: itUserId, nextRole: "EMPLOYEE", reason: "x attempt" })).status, 403);
  assert.equal((await call(tokens.ceo, "POST", "/it-authority/revoke", { userId: itUserId, nextRole: "CEO", reason: "bad" })).status, 400);
  assert.equal((await call(tokens.ceo, "POST", "/it-authority/revoke", { userId: itUserId, nextRole: "EMPLOYEE", reason: "Role change" })).status, 200);
  assert.equal(await roleOf(itUserId), "EMPLOYEE");
  assert.equal((await call(it, "GET", "/auth/me")).status, 401);

  const ceoEmail = (await pool.query("SELECT email FROM users WHERE id = $1", [users.ceo])).rows[0].email;
  const run = (confirm) => spawnSync(process.execPath, ["scripts/bootstrap-it-manager.js", `--confirm=${confirm}`], {
    env: { ...process.env, DOTENV_CONFIG_PATH: "/dev/null", IT_MANAGER_EMAIL: IT_EMAIL, ESDMS_ORIGINAL_CEO_EMAIL: ceoEmail },
    encoding: "utf8",
  });
  const other = (await pool.query("SELECT count(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'IT_MANAGER'")).rows[0].n;
  assert.equal(other, 0);
  const wrong = run("someone@else");
  assert.notEqual(wrong.status, 0);
  assert.equal(await roleOf(itUserId), "EMPLOYEE");
  const ok = run(IT_EMAIL);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(await roleOf(itUserId), "IT_MANAGER");
  const again = run(IT_EMAIL);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /already exists/);
  const audit = await pool.query("SELECT metadata FROM governance_audit_log WHERE target_user_id = $1 AND action = 'IT_AUTHORITY_GRANTED' ORDER BY created_at DESC LIMIT 1", [itUserId]);
  assert.equal(audit.rows[0].metadata.via, "bootstrap-script");
});
