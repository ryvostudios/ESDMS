import crypto from "node:crypto";
process.env.SECURITY_MASTER_KEY = crypto.randomBytes(32).toString("base64");

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";
import { base32Decode, hotp, stepAt } from "../src/shared/security/totp.js";

let server, users;
const secrets = {};
const call = (token, method, path, body) => apiRequest(server.baseUrl, method, `/api/v1${path}`, { token, body });
const codeFor = (who, offset = 0) => hotp(secrets[who], stepAt() + offset);
// A valid code that isn't blocked by replay protection: tests that aren't
// about replay rewind the stored last-used step first.
const ids = {};
async function freshCode(who) {
  await pool.query("UPDATE user_mfa SET last_used_step = 0 WHERE user_id = $1", [ids[who]]);
  return codeFor(who);
}
async function signIn(email, who) {
  const first = await loginRaw(email);
  if (!first.body.data.mfaRequired) return first.cookie.split(";")[0];
  const done = await fetch(`${server.baseUrl}/api/v1/auth/login/mfa`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:5173" },
    body: JSON.stringify({ challenge: first.body.data.challenge, code: await freshCode(who) }),
  });
  assert.equal(done.status, 200);
  return done.headers.get("set-cookie").split(";")[0];
}
const NEW_PASSWORD = "Recovered-Password-2026!";

async function makeUser(email, roleName) {
  return (await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id)
     VALUES ($1, $2, $3, (SELECT id FROM roles WHERE name = $4), (SELECT site_id FROM users WHERE email = 'ceo@test.eset.local'))
     ON CONFLICT (email) DO UPDATE SET role_id = EXCLUDED.role_id, password_hash = EXCLUDED.password_hash, is_active = true
     RETURNING id`,
    [email, await argon2.hash(TEST_PASSWORD), email.split("@")[0], roleName],
  )).rows[0].id;
}

const enrollmentCodes = {};
async function enroll(cookie, who) {
  const stepped = cookie.includes("esdms_step_up=") ? cookie : await withStepUp(server.baseUrl, cookie);
  const started = await call(stepped, "POST", "/security/mfa/enroll");
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.match(started.body.data.otpauthUri, /^otpauth:\/\/totp\/D-set%3A[^?]+\?secret=[A-Z2-7]+&issuer=D-set&/);
  assert.match(started.body.data.qrDataUrl, /^data:image\/png;base64,/);
  secrets[who] = base32Decode(started.body.data.secret);
  // Kept so the replay test resends this exact code; recomputing it later
  // could cross a 30 s step and yield a new, legitimately valid code.
  enrollmentCodes[who] = codeFor(who);
  const confirmed = await call(stepped, "POST", "/security/mfa/confirm", { code: enrollmentCodes[who] });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return confirmed.body.data.recoveryCodes;
}

async function loginRaw(email, password = TEST_PASSWORD) {
  const response = await fetch(`${server.baseUrl}/api/v1/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:5173" }, body: JSON.stringify({ email, password }),
  });
  return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie") };
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  users.itManager = await makeUser("it-sec@test.eset.local", "IT_MANAGER");
  users.target = await makeUser("recovery-target@test.eset.local", "EMPLOYEE");
  await pool.query("DELETE FROM user_mfa WHERE user_id = ANY($1::uuid[])", [[users.ceo, users.itManager, users.target]]);
  Object.assign(ids, { ceo: users.ceo, it: users.itManager, target: users.target });
});
after(async () => {
  await pool.query("DELETE FROM user_mfa WHERE user_id = ANY($1::uuid[])", [[users.ceo, users.itManager, users.target]]);
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE') WHERE id = $1", [users.itManager]);
  await server.close();
  await pool.end();
});

test("TOTP matches the RFC 6238 / RFC 4226 reference vectors", () => {
  const secret = Buffer.from("12345678901234567890");
  assert.equal(hotp(secret, Math.floor(59 / 30), 8), "94287082");
  assert.equal(hotp(secret, Math.floor(1111111109 / 30), 8), "07081804");
  assert.deepEqual([0, 1, 2].map((c) => hotp(secret, c)), ["755224", "287082", "359152"]);
});

test("enrollment, MFA sign-in, replay prevention and single-use recovery codes", async () => {
  const cookie = await authHeader(server.baseUrl, "recovery-target@test.eset.local");
  assert.equal((await call(cookie, "GET", "/security/mfa")).body.data.enabled, false);
  const unverified = await call(cookie, "POST", "/security/mfa/enroll");
  assert.equal(unverified.body.error.code, "STEP_UP_REQUIRED");
  const recoveryCodes = await enroll(cookie, "target");
  assert.equal(recoveryCodes.length, 10);
  const stored = (await pool.query("SELECT secret_sealed, recovery_code_hashes FROM user_mfa WHERE user_id = $1", [users.target])).rows[0];
  assert.ok(!stored.secret_sealed.includes(Buffer.from(secrets.target).toString("base64")), "secret is sealed");
  assert.ok(stored.recovery_code_hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash)), "codes stored only as digests");

  const first = await loginRaw("recovery-target@test.eset.local");
  assert.equal(first.status, 200);
  assert.equal(first.body.data.mfaRequired, true);
  assert.equal(first.cookie, null, "no session before the second factor");
  const mfa = (code) => call(null, "POST", "/auth/login/mfa", { challenge: first.body.data.challenge, code });
  assert.equal((await mfa("000000")).status, 401);
  assert.equal((await mfa(enrollmentCodes.target)).status, 401, "the code used to confirm enrollment can't be replayed");
  const ok = await mfa(codeFor("target", 1));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.user.id, users.target);
  assert.equal((await mfa(codeFor("target", 1))).status, 401, "a code works once");

  const second = await loginRaw("recovery-target@test.eset.local");
  const byRecovery = await call(null, "POST", "/auth/login/mfa", { challenge: second.body.data.challenge, code: recoveryCodes[0].toUpperCase() });
  assert.equal(byRecovery.status, 200, "lost device: a recovery code signs in");
  assert.equal((await call(null, "POST", "/auth/login/mfa", { challenge: second.body.data.challenge, code: recoveryCodes[0] })).status, 401, "recovery codes are single-use");
  assert.equal((await call(cookie, "GET", "/security/mfa")).status, 200);
});

test("step-up needs the password, and the code too once MFA is on", async () => {
  const cookie = await authHeader(server.baseUrl, "manager@test.eset.local");
  const noMfa = await call(cookie, "POST", "/security/step-up", { password: "wrong-password" });
  assert.equal(noMfa.status, 403);
  assert.equal((await call(cookie, "POST", "/security/step-up", { password: TEST_PASSWORD })).status, 200);

  const it = await authHeader(server.baseUrl, "it-sec@test.eset.local");
  await enroll(it, "it");
  // A fresh login now needs MFA; reuse the pre-enrollment session (still valid).
  assert.equal((await call(it, "POST", "/security/step-up", { password: TEST_PASSWORD })).status, 403, "password alone isn't enough");
  assert.equal((await call(it, "POST", "/security/step-up", { password: TEST_PASSWORD, code: await freshCode("it") })).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const failures = await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'STEP_UP_FAILED' AND actor_user_id = $1", [users.itManager]);
  assert.ok(failures.rows[0].n >= 1, "failed re-verification is audited");
});

test("recovery: initiator needs MFA; owner sets the password; sessions end; audited and notified; one use", async () => {
  const ceo = await authHeader(server.baseUrl, "ceo@test.eset.local");
  // Without MFA the CEO can't start a recovery.
  const passwordOnly = await withStepUp(server.baseUrl, ceo);
  const refused = await call(passwordOnly, "POST", "/security/recovery", { userId: users.employee, reason: "Forgot password" });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, "MFA_REQUIRED");

  await enroll(passwordOnly, "ceo");
  const stepped = await withStepUp(server.baseUrl, ceo, TEST_PASSWORD, await freshCode("ceo"));
  assert.equal((await call(stepped, "POST", "/security/recovery", { userId: users.ceo, reason: "self" })).status, 403, "never your own account");
  assert.equal((await call(stepped, "POST", "/security/recovery", { userId: users.employee, reason: "x" })).status, 400, "reason is mandatory");

  const employeeSession = await authHeader(server.baseUrl, "employee@test.eset.local");
  const started = await call(stepped, "POST", "/security/recovery", { userId: users.employee, reason: "Employee forgot password" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.data.ownerProofRequired, false);
  const token = started.body.data.recoveryUrl.split("#")[1];
  assert.ok(token && token.length > 30, "token is in the URL fragment, never a query string");
  assert.ok(!JSON.stringify(started.body).includes("password_hash"));
  assert.equal((await call(employeeSession, "GET", "/auth/me")).status, 401, "existing sessions are revoked");
  const stored = await pool.query("SELECT token_hash FROM password_recovery_tokens WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1", [users.employee]);
  assert.notEqual(stored.rows[0].token_hash, token, "only the digest is stored");

  assert.deepEqual((await call(null, "POST", "/security/recovery/status", { token })).body.data.valid, true);
  assert.equal((await call(null, "POST", "/security/recovery/complete", { token, newPassword: "short" })).status, 400);
  assert.equal((await call(null, "POST", "/security/recovery/complete", { token, newPassword: NEW_PASSWORD })).status, 200);
  assert.equal((await call(null, "POST", "/security/recovery/complete", { token, newPassword: NEW_PASSWORD })).status, 400, "single use");
  assert.equal((await loginRaw("employee@test.eset.local")).status, 401, "old password no longer works");
  assert.equal((await loginRaw("employee@test.eset.local", NEW_PASSWORD)).status, 200);
  await pool.query("UPDATE users SET password_hash = $2 WHERE id = $1", [users.employee, await argon2.hash(TEST_PASSWORD)]);

  const audit = await pool.query(
    "SELECT action FROM governance_audit_log WHERE target_user_id = $1 AND action LIKE 'PASSWORD_RECOVERY_%' ORDER BY created_at",
    [users.employee],
  );
  assert.deepEqual(audit.rows.map((row) => row.action), ["PASSWORD_RECOVERY_INITIATED", "PASSWORD_RECOVERY_COMPLETED"]);
  const notices = await pool.query(
    "SELECT recipient_user_id, event_type FROM notification_outbox WHERE entity_type = 'USER_ACCOUNT' AND entity_id = $1",
    [users.employee],
  );
  assert.ok(notices.rows.some((row) => row.recipient_user_id === users.employee && row.event_type === "SECURITY_PASSWORD_RECOVERY_STARTED"));
  assert.ok(notices.rows.some((row) => row.recipient_user_id === users.ceo));
});

test("protected accounts: CEO recovery only with the CEO's MFA, which the initiator can't supply; CEO MFA can't be reset", async () => {
  const it = await withStepUp(server.baseUrl, await signIn("it-sec@test.eset.local", "it"), TEST_PASSWORD, await freshCode("it"));

  const recovery = await call(it, "POST", "/security/recovery", { userId: users.ceo, reason: "CEO lost password (synthetic)" });
  assert.equal(recovery.status, 200, JSON.stringify(recovery.body));
  assert.equal(recovery.body.data.ownerProofRequired, true);
  const token = recovery.body.data.recoveryUrl.split("#")[1];
  assert.equal((await call(null, "POST", "/security/recovery/status", { token })).body.data.mfaRequired, true);
  const takeover = await call(null, "POST", "/security/recovery/complete", { token, newPassword: NEW_PASSWORD });
  assert.equal(takeover.status, 403, "the IT Manager can't complete it without the CEO's own code");
  assert.equal((await call(null, "POST", "/security/recovery/complete", { token, newPassword: NEW_PASSWORD, code: await freshCode("ceo") })).status, 200);
  await pool.query("UPDATE users SET password_hash = $2 WHERE id = $1", [users.ceo, await argon2.hash(TEST_PASSWORD)]);

  assert.equal((await call(it, "POST", `/security/mfa/${users.ceo}/reset`, { reason: "attempt" })).status, 403, "CEO MFA is never reset in the app");
  const noMfaIt = await makeUser("it-nomfa@test.eset.local", "IT_MANAGER");
  assert.equal((await call(it, "POST", "/security/recovery", { userId: noMfaIt, reason: "No MFA protected account" })).status, 409);
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE') WHERE id = $1", [noMfaIt]);
});

test("lost authenticator: the CEO resets an IT Manager's MFA; others can't; the owner can re-enroll", async () => {
  const hr = await withStepUp(server.baseUrl, await authHeader(server.baseUrl, "hr@test.eset.local"));
  assert.equal((await call(hr, "POST", `/security/mfa/${users.target}/reset`, { reason: "HR attempt" })).status, 403);

  const ceo = await withStepUp(server.baseUrl, await signIn("ceo@test.eset.local", "ceo"), TEST_PASSWORD, await freshCode("ceo"));
  const reset = await call(ceo, "POST", `/security/mfa/${users.itManager}/reset`, { reason: "Lost phone (synthetic)" });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM user_mfa WHERE user_id = $1", [users.itManager])).rows[0].n, 0);
  const login = await loginRaw("it-sec@test.eset.local");
  assert.equal(login.status, 200);
  assert.equal(login.body.data.mfaRequired, undefined, "password sign-in works again, so the owner can re-enroll");
  const audit = await pool.query("SELECT metadata FROM governance_audit_log WHERE action = 'MFA_RESET' AND target_user_id = $1", [users.itManager]);
  assert.equal(audit.rows[0].metadata.reason, "Lost phone (synthetic)");
});


test("a pending enrollment cannot overwrite MFA concurrently enabled by another request", async () => {
  const id = await makeUser("enrollment-race@test.eset.local", "EMPLOYEE");
  const { startEnrollment } = await import("../src/modules/auth/security.service.js");
  await startEnrollment({ id, email: "enrollment-race@test.eset.local" });
  const before = (await pool.query("SELECT secret_sealed FROM user_mfa WHERE user_id=$1", [id])).rows[0];
  const query = pool.query;
  let raced = false;
  pool.query = async function(sql, ...args) {
    if (!raced && String(sql).includes("INSERT INTO user_mfa")) {
      raced = true;
      await query.call(this, "UPDATE user_mfa SET enabled_at=now(), recovery_code_hashes=ARRAY[$2] WHERE user_id=$1", [id, "a".repeat(64)]);
    }
    return query.call(this,sql,...args);
  };
  try { await assert.rejects(startEnrollment({ id, email: "enrollment-race@test.eset.local" }), /enabled while setup/); }
  finally { pool.query = query; }
  const after = (await pool.query("SELECT secret_sealed,recovery_code_hashes FROM user_mfa WHERE user_id=$1", [id])).rows[0];
  assert.equal(raced,true);
  assert.ok(after.secret_sealed === before.secret_sealed, "enabled secret must be preserved");
  assert.ok(after.recovery_code_hashes.length === 1, "recovery safeguards must be preserved");
  await pool.query("DELETE FROM user_mfa WHERE user_id=$1", [id]);
});

test("an ordinary recovery token cannot bypass protected recovery after IT promotion", async () => {
  const id = await makeUser("recovery-promotion@test.eset.local", "EMPLOYEE");
  const { initiateRecovery, completeRecovery } = await import("../src/modules/auth/security.service.js");
  const started = await initiateRecovery({ id: users.ceo, fullName: "Synthetic CEO" }, { userId:id,reason:"Synthetic promotion race" });
  const token = started.recoveryUrl.split("#")[1];
  await pool.query("UPDATE users SET role_id=(SELECT id FROM roles WHERE name='IT_MANAGER') WHERE id=$1",[id]);
  await assert.rejects(completeRecovery({token,newPassword:NEW_PASSWORD}), e => e.statusCode === 409);
  const { rows: [state] } = await pool.query("SELECT used_at FROM password_recovery_tokens WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",[id]);
  assert.equal(state.used_at,null);
  await pool.query("UPDATE users SET role_id=(SELECT id FROM roles WHERE name='EMPLOYEE') WHERE id=$1",[id]);
});

// A-3: the public status check agrees with completion for that case, and
// says so without naming the role or MFA; unknown tokens stay indistinguishable.
test("recovery status tells a promoted, MFA-less protected account to use the operator procedure", async () => {
  const id = await makeUser("recovery-status-promotion@test.eset.local", "EMPLOYEE");
  const { initiateRecovery } = await import("../src/modules/auth/security.service.js");
  const started = await initiateRecovery({ id: users.ceo, fullName: "Synthetic CEO" }, { userId:id,reason:"Synthetic status check" });
  const token = started.recoveryUrl.split("#")[1];
  const status = async (t) => (await call(null, "POST", "/security/recovery/status", { token: t })).body.data;
  assert.equal((await status(token)).valid, true);
  await pool.query("UPDATE users SET role_id=(SELECT id FROM roles WHERE name='IT_MANAGER') WHERE id=$1",[id]);
  try {
    const promoted = await status(token);
    assert.deepEqual(promoted, { valid: false, operatorRequired: true });
    assert.doesNotMatch(JSON.stringify(promoted), /IT_MANAGER|CEO|mfa|role|email/i);
    assert.deepEqual(await status("x".repeat(43)), { valid: false }, "unknown tokens get the plain answer");
    const { rows: [state] } = await pool.query("SELECT used_at, revoked_at FROM password_recovery_tokens WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",[id]);
    assert.deepEqual(state, { used_at: null, revoked_at: null }, "checking status changes nothing");
  } finally {
    await pool.query("UPDATE users SET role_id=(SELECT id FROM roles WHERE name='EMPLOYEE') WHERE id=$1",[id]);
  }
  assert.equal((await status(token)).valid, true);
});
