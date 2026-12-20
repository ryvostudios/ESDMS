// D-SET V2.1 Phase B: time-limited delegation (enforced at request time),
// administrative capability bundles, and account administration.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";
import { isConfidentialDataPermission, isProtectedAuthorityPermission } from "../src/modules/users/users.authorization.js";

let server, users, ceo, it, itUserId;
const run = Date.now().toString(36);
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString();

async function makeUser(key, role) {
  const email = `phaseb-${key}-${run}@test.eset.local`;
  const id = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,$2,$3,(SELECT id FROM roles WHERE name=$4),$5) RETURNING id`,
    [email, await argon2.hash(TEST_PASSWORD), `Phase B ${key}`, role, users.mainSite])).rows[0].id;
  return { id, email, token: await authHeader(server.baseUrl, email) };
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  ceo = await withStepUp(server.baseUrl, await authHeader(server.baseUrl, "ceo@test.eset.local"));
  const itUser = await makeUser("it", "IT_MANAGER");
  itUserId = itUser.id;
  it = await withStepUp(server.baseUrl, itUser.token);
});
// Other suites assume no extra active IT Manager exists (as dashboards.test does).
after(async () => {
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE'), is_active = false WHERE id = $1", [itUserId]);
  await server.close();
});

test("a time-limited grant works only inside its window, checked on every request with the same session", async () => {
  const u = await makeUser("window", "EMPLOYEE");
  assert.equal((await call(u.token, "GET", "/cms/system")).status, 403);
  const granted = await call(ceo, "PUT", `/users/${u.id}/permissions/cms.system.view`, { effect: "GRANT", reason: "Cover", expiresAt: inHours(2) });
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  assert.equal((await call(u.token, "GET", "/cms/system")).status, 200, "effective immediately, no re-login");

  await pool.query("UPDATE user_permission_overrides SET expires_at = now() - interval '1 second' WHERE user_id = $1", [u.id]);
  assert.equal((await call(u.token, "GET", "/cms/system")).status, 403, "expired on the very next request");

  await pool.query("UPDATE user_permission_overrides SET starts_at = now() + interval '1 hour', expires_at = now() + interval '2 hours' WHERE user_id = $1", [u.id]);
  assert.equal((await call(u.token, "GET", "/cms/system")).status, 403, "not yet started");
  await pool.query("UPDATE user_permission_overrides SET starts_at = now() - interval '1 minute' WHERE user_id = $1", [u.id]);
  assert.equal((await call(u.token, "GET", "/cms/system")).status, 200, "started");

  const overview = await call(ceo, "GET", `/users/${u.id}/permissions`);
  assert.ok(overview.body.data.overrides.find((o) => o.permissionCode === "cms.system.view").expiresAt);
  assert.equal((await call(ceo, "DELETE", `/users/${u.id}/permissions/cms.system.view`)).status, 200);
  assert.equal((await call(u.token, "GET", "/cms/system")).status, 403, "revocation is immediate");

  const audit = await pool.query("SELECT metadata FROM governance_audit_log WHERE action='PERMISSION_GRANTED' AND target_user_id=$1", [u.id]);
  assert.ok(audit.rows[0].metadata.expiresAt);
});

test("delegation windows are validated: grants only, future expiry, expiry after start", async () => {
  const u = await makeUser("invalid", "EMPLOYEE");
  const put = (body) => call(ceo, "PUT", `/users/${u.id}/permissions/cms.system.view`, body);
  assert.equal((await put({ effect: "GRANT", expiresAt: inHours(-1) })).status, 400);
  assert.equal((await put({ effect: "DENY", expiresAt: inHours(1) })).status, 400);
  assert.equal((await put({ effect: "GRANT", startsAt: inHours(3), expiresAt: inHours(2) })).status, 400);
  assert.equal((await put({ effect: "GRANT", expiresAt: "tomorrow" })).status, 400);
  await assert.rejects(pool.query(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, expires_at)
     SELECT $1, id, 'DENY', $2, now() + interval '1 day' FROM permissions WHERE code = 'users.view'`, [u.id, users.ceo]), /window_grant_only/);
});

test("administrative bundles exclude confidential and protected authority, and can be time-limited", async () => {
  const { rows } = await pool.query(
    `SELECT b.code, array_agg(p.code ORDER BY p.code) AS codes FROM permission_bundles b
       JOIN permission_bundle_permissions bp ON bp.bundle_id = b.id JOIN permissions p ON p.id = bp.permission_id
      WHERE b.code IN ('ADMIN_ACCESS','ADMIN_CONFIGURATION') GROUP BY b.code ORDER BY b.code`);
  assert.deepEqual(rows.map((r) => r.code), ["ADMIN_ACCESS", "ADMIN_CONFIGURATION"]);
  for (const { code, codes } of rows) {
    for (const permission of codes) {
      assert.ok(!isConfidentialDataPermission(permission), `${code} must not contain confidential ${permission}`);
      assert.ok(!isProtectedAuthorityPermission(permission), `${code} must not contain protected ${permission}`);
    }
    assert.ok(!codes.includes("users.manage_um") && !codes.includes("cms.integrations.manage"), code);
  }

  const u = await makeUser("bundle", "EMPLOYEE");
  assert.equal((await call(u.token, "GET", "/users")).status, 403);
  const assigned = await call(ceo, "PUT", `/users/${u.id}/bundles/ADMIN_ACCESS`, { expiresAt: inHours(8) });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  assert.equal((await call(u.token, "GET", "/users")).status, 200);
  assert.equal((await call(u.token, "GET", "/employees")).status, 403, "administration grants no employee records");
  await pool.query("UPDATE user_permission_bundle_assignments SET expires_at = now() - interval '1 second' WHERE user_id = $1", [u.id]);
  assert.equal((await call(u.token, "GET", "/users")).status, 403, "bundle expiry applies on the next request");
});

test("change sign-in email: reason, uniqueness ignoring case, step-up, permission, protected targets", async () => {
  const u = await makeUser("email", "EMPLOYEE");
  const next = `phaseb-renamed-${run}@test.eset.local`;
  assert.equal((await call(await authHeader(server.baseUrl, "ceo@test.eset.local"), "POST", `/users/${u.id}/email`, { email: next, reason: "Name change" })).status, 403, "step-up");
  assert.equal((await call(u.token, "POST", `/users/${u.id}/email`, { email: next, reason: "Name change" })).status, 403, "permission");
  assert.equal((await call(ceo, "POST", `/users/${u.id}/email`, { email: "HR@test.eset.local", reason: "Name change" })).status, 409, "taken, any case");
  const changed = await call(ceo, "POST", `/users/${u.id}/email`, { email: next.toUpperCase(), reason: "Name change" });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.data.email, next);
  await assert.doesNotReject(authHeader(server.baseUrl, next));
  await assert.rejects(authHeader(server.baseUrl, u.email));
  assert.equal((await call(ceo, "POST", `/users/${users.ceo}/email`, { email: `x-${run}@test.eset.local`, reason: "Not allowed" })).status, 403);
  const audit = await pool.query("SELECT metadata FROM governance_audit_log WHERE action='USER_EMAIL_CHANGED' AND target_user_id=$1", [u.id]);
  assert.deepEqual(audit.rows[0].metadata, { previous: u.email, next, reason: "Name change" });
});

test("require password change ends current sessions and forces a new password at sign-in", async () => {
  const u = await makeUser("require", "EMPLOYEE");
  const r = await call(it, "POST", `/users/${u.id}/require-password-change`, { reason: "Suspected sharing" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await call(u.token, "GET", "/auth/me")).status, 401);
  const login = await apiRequest(server.baseUrl, "POST", "/api/v1/auth/login", { body: { email: u.email, password: TEST_PASSWORD } });
  assert.equal(login.status, 200);
  assert.equal(login.body.data.user.mustChangePassword, true);
});

test("administrative password reset: one-time password, old password and sessions end, nothing secret audited", async () => {
  const u = await makeUser("reset", "EMPLOYEE");
  const r = await call(it, "POST", `/users/${u.id}/password/reset`, { reason: "Locked out after travel" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.raw.headers.get("cache-control"), "no-store");
  const temporary = r.body.data.temporaryPassword;
  assert.ok(temporary.length >= 20);
  assert.equal((await call(u.token, "GET", "/auth/me")).status, 401);
  await assert.rejects(authHeader(server.baseUrl, u.email));
  await assert.doesNotReject(authHeader(server.baseUrl, u.email, temporary));
  const audit = await pool.query("SELECT metadata::text AS m FROM governance_audit_log WHERE action='USER_PASSWORD_RESET' AND target_user_id=$1", [u.id]);
  assert.ok(!audit.rows[0].m.includes(temporary));
});

test("the IT Manager cannot take over an account holding confidential authority", async () => {
  const hrLike = await makeUser("hrlike", "HR");
  assert.equal((await call(it, "POST", `/users/${hrLike.id}/password/reset`, { reason: "Attempted takeover" })).status, 403);
  assert.equal((await call(it, "POST", `/users/${hrLike.id}/email`, { email: `takeover-${run}@test.eset.local`, reason: "Attempted takeover" })).status, 403);
  assert.equal((await call(ceo, "POST", `/users/${hrLike.id}/password/reset`, { reason: "CEO may" })).status, 200);
});

test("security: a grant of confidential authority scheduled for later still blocks IT takeover; reset keeps MFA and changes no authority", async () => {
  const u = await makeUser("scheduled", "EMPLOYEE");
  await pool.query(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason, starts_at, expires_at)
     SELECT $1, id, 'GRANT', $2, 'future cover', now() + interval '1 day', now() + interval '3 days' FROM permissions WHERE code = 'compensation.view'`,
    [u.id, users.ceo]);
  assert.equal((await call(it, "POST", `/users/${u.id}/password/reset`, { reason: "Attempted takeover" })).status, 403);
  assert.equal((await call(it, "POST", `/users/${u.id}/require-password-change`, { reason: "Attempted takeover" })).status, 403);

  const plain = await makeUser("plain", "EMPLOYEE");
  const before = (await pool.query("SELECT role_id, (SELECT count(*) FROM user_permission_overrides WHERE user_id=$1) AS o FROM users WHERE id=$1", [plain.id])).rows[0];
  assert.equal((await call(it, "POST", `/users/${plain.id}/password/reset`, { reason: "Locked out" })).status, 200);
  const afterReset = (await pool.query("SELECT role_id, (SELECT count(*) FROM user_permission_overrides WHERE user_id=$1) AS o FROM users WHERE id=$1", [plain.id])).rows[0];
  assert.deepEqual(afterReset, before, "a reset changes credentials only, never role or permissions");
  assert.equal((await call(it, "POST", `/users/${itUserId}/password/reset`, { reason: "Self reset" })).status, 403, "never self");
});
