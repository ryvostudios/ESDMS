import crypto from "node:crypto";
process.env.SECURITY_MASTER_KEY ??= crypto.randomBytes(32).toString("base64");

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";
import { base32Decode, hotp, stepAt } from "../src/shared/security/totp.js";

let server, users, tokens, itId;
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const created = [];

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  itId = (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id)
     VALUES ('it-followup@test.eset.local', $1, 'IT Followup', (SELECT id FROM roles WHERE name = 'IT_MANAGER'), $2)
     ON CONFLICT (email) DO UPDATE SET role_id = EXCLUDED.role_id, is_active = true RETURNING id`,
    [await argon2.hash(TEST_PASSWORD), users.mainSite],
  )).rows[0].id;
  await pool.query("DELETE FROM user_mfa WHERE user_id = $1", [itId]);
  tokens = {};
  for (const [key, email] of Object.entries({ ceo: "ceo", hr: "hr", um: "um", it: "it-followup" })) {
    tokens[key] = await withStepUp(server.baseUrl, await authHeader(server.baseUrl, `${email}@test.eset.local`));
  }
});
after(async () => {
  delete process.env.MFA_REQUIRED_ROLES;
  await pool.query("DELETE FROM user_permission_overrides WHERE user_id = ANY($1::uuid[])", [[users.hr, users.upperManagement, users.employee, ...created]]);
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE') WHERE id = ANY($1::uuid[])", [[users.employee]]);
  await pool.query("UPDATE users SET is_active = false, role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE') WHERE id = ANY($1::uuid[])", [[itId, ...created]]);
  await pool.query("DELETE FROM user_mfa WHERE user_id = $1", [itId]);
  await server.close();
  await pool.end();
});

test("the IT Manager administers access but can't route confidential or protected authority to anyone, including a proxy it creates", async () => {
  const proxy = await call(tokens.it, "POST", "/users", { email: `proxy-${Date.now()}@test.eset.local`, fullName: "Proxy Account", role: "EMPLOYEE" });
  assert.equal(proxy.status, 201, JSON.stringify(proxy.body));
  const proxyId = proxy.body.data.id;
  created.push(proxyId);

  // Ordinary operational delegation still works.
  assert.equal((await call(tokens.it, "PUT", `/users/${proxyId}/permissions/gate_pass.view_own`, { effect: "GRANT" })).status, 200);

  for (const code of ["compensation.view", "contract.view", "employee_documents.download", "business_history.correct", "workforce.export", "procurement.view_prices", "procurement.purchase", "it_authority.request", "it_authority.approve", "security.recovery.initiate", "security.mfa.manage"]) {
    assert.equal((await call(tokens.it, "PUT", `/users/${proxyId}/permissions/${code}`, { effect: "GRANT" })).status, 403, code);
  }
  assert.equal((await call(tokens.it, "PUT", `/users/${proxyId}/bundles/PROCUREMENT_STAFF`, {})).status, 403, "bundle with price authority");
  assert.equal((await call(tokens.it, "PATCH", `/users/${proxyId}/role`, { role: "HR" })).status, 403, "HR system role carries confidential documents authority");
  for (const role of ["IT_MANAGER", "CEO"]) assert.equal((await call(tokens.it, "PATCH", `/users/${proxyId}/role`, { role })).status, 400, role);

  const confidentialRole = await call(tokens.it, "POST", "/roles", { name: `Pay Clerk ${Date.now()}`, permissions: ["compensation.view"], siteId: null });
  assert.equal(confidentialRole.status, 403);
  const audienceRole = await call(tokens.it, "POST", "/roles", { name: `HR Lens ${Date.now()}`, permissions: [], fieldAudience: "HR", siteId: null });
  assert.equal(audienceRole.status, 403, "field visibility is confidential-data authority");

  // A CEO-authored restriction can't be lifted by the IT Manager.
  assert.equal((await call(tokens.ceo, "PUT", `/users/${proxyId}/permissions/gate_pass.view_own`, { effect: "DENY", reason: "CEO restriction" })).status, 200);
  assert.equal((await call(tokens.it, "DELETE", `/users/${proxyId}/permissions/gate_pass.view_own`)).status, 403);
  assert.equal((await call(tokens.it, "PUT", `/users/${proxyId}/permissions/gate_pass.view_own`, { effect: "GRANT" })).status, 403);

  // Protected accounts stay out of reach, and the IT Manager still sees no business records.
  assert.equal((await call(tokens.it, "POST", `/users/${users.ceo}/deactivate`)).status, 403);
  assert.equal((await call(tokens.it, "GET", "/employees")).status, 403);
  const catalog = (await call(tokens.it, "GET", "/roles/catalog")).body.data.flatMap((group) => group.permissions);
  const pay = catalog.find((p) => p.code === "compensation.view");
  assert.equal(pay.confidential, true);
  assert.equal(pay.grantable, false);
  assert.match(pay.reason, /Confidential business data/);
});

test("the CEO can delegate ordinary role management to HR and UM, who then create, edit and assign custom roles within their authority", async () => {
  for (const id of [users.hr, users.upperManagement]) {
    for (const code of ["roles.manage", "users.view", "users.update"]) {
      const granted = await call(tokens.ceo, "PUT", `/users/${id}/permissions/${code}`, { effect: "GRANT", reason: "Delegated role administration" });
      assert.equal(granted.status, 200, `${code}: ${JSON.stringify(granted.body)}`);
    }
  }
  const total = (await pool.query("SELECT count(*)::int AS n FROM permissions")).rows[0].n;
  for (const token of [tokens.hr, tokens.um]) {
    const catalog = await call(token, "GET", "/roles/catalog");
    assert.equal(catalog.body.data.flatMap((group) => group.permissions).length, total, "full catalog");
  }
  const role = await call(tokens.hr, "POST", "/roles", { name: `Records Assistant ${Date.now()}`, permissions: ["employees.view"] });
  assert.equal(role.status, 200, JSON.stringify(role.body));
  const name = (await pool.query("SELECT name FROM roles WHERE id = $1", [role.body.data.id])).rows[0].name;
  const edited = await call(tokens.hr, "PUT", `/roles/${role.body.data.id}`, { name, description: "Edited by delegated HR", fieldAudience: "NONE", permissions: ["employees.view", "leave.approve"], revision: 1 });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  const assigned = await call(tokens.hr, "PATCH", `/users/${users.employee}/role`, { role: name });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));

  // Still bounded: nothing beyond their own authority, nothing protected.
  assert.equal((await call(tokens.hr, "POST", "/roles", { name: `Approver ${Date.now()}`, permissions: ["gate_pass.approve"] })).status, 403);
  assert.equal((await call(tokens.hr, "POST", "/roles", { name: `Escalate ${Date.now()}`, permissions: ["roles.manage"] })).status, 403);
  for (const target of ["IT_MANAGER", "CEO"]) assert.equal((await call(tokens.hr, "PATCH", `/users/${users.employee}/role`, { role: target })).status, 400);
  assert.equal((await call(tokens.um, "PATCH", `/users/${users.employee}/role`, { role: "HR" })).status, 403, "UM doesn't hold HR's authority");
  assert.equal((await call(tokens.hr, "PATCH", `/users/${users.hr}/role`, { role: name })).status, 403, "never your own account");
});

test("mandatory MFA policy: never locks anyone out, but protected actions wait for enrollment", async () => {
  process.env.MFA_REQUIRED_ROLES = "CEO,IT_MANAGER";
  try {
    const it = await withStepUp(server.baseUrl, await authHeader(server.baseUrl, "it-followup@test.eset.local"));
    const me = await call(it, "GET", "/auth/me");
    assert.equal(me.status, 200, "sign-in still works");
    assert.equal(me.body.data.user.mfaEnrollmentRequired, true);
    const blocked = await call(it, "GET", "/cms/overview");
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, "MFA_ENROLLMENT_REQUIRED");
    const started = await call(it, "POST", "/security/mfa/enroll");
    assert.equal(started.status, 200, "enrollment itself is always reachable");
    const secret = base32Decode(started.body.data.secret);
    assert.equal((await call(it, "POST", "/security/mfa/confirm", { code: hotp(secret, stepAt()) })).status, 200);
    assert.equal((await call(it, "GET", "/cms/overview")).status, 200, "enrolled → unblocked on the next request");
    const hr = await authHeader(server.baseUrl, "hr@test.eset.local");
    assert.equal((await call(hr, "GET", "/auth/me")).body.data.user.mfaEnrollmentRequired, false, "roles outside the policy are unaffected");
  } finally {
    delete process.env.MFA_REQUIRED_ROLES;
  }
});

test("the second sign-in step is limited per account, whatever the source IP", async () => {
  const first = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:5173" },
    body: JSON.stringify({ email: "it-followup@test.eset.local", password: TEST_PASSWORD }),
  }).then((r) => r.json());
  assert.equal(first.data.mfaRequired, true);
  const statuses = [];
  for (let i = 0; i < 11; i += 1) statuses.push((await call(null, "POST", "/auth/login/mfa", { challenge: first.data.challenge, code: "000000" })).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
  assert.equal(statuses[10], 429);
});
