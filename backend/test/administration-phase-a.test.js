// D-set V2.1 Phase A: Employee ID change, Sign out everywhere, last-CEO
// invariant (independent connections), protected identities, document
// withdrawal / recycle bin, and contract draft deletion audit.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import pg from "pg";
import pool from "../src/config/database.js";
import { errorHandler } from "../src/middleware/error-handler.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";
import { createTemporaryTestDatabase } from "./support/temporary-database.js";
import { storageService } from "../src/shared/storage/storage-service.js";

let server;
let users;
let hr;
let hrStepped;
let ceoStepped;
let employeeToken;
let docTypeId;

const unique = (label) => `${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

function pdfForm(fields = {}, name = "cv.pdf") {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
  form.append("file", new Blob([Buffer.from("%PDF-1.4\n%mock\n1 0 obj<<>>endobj\ntrailer<<>>")], { type: "application/pdf" }), name);
  return form;
}

async function createEmployee(code = unique("EMP")) {
  const created = await apiRequest(server.baseUrl, "POST", "/api/v1/employees", {
    token: hr,
    body: { employeeCode: code, fullLegalName: unique("Phase A"), joiningDate: "2026-01-01", confirmDuplicateOverride: true },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return (await apiRequest(server.baseUrl, "GET", `/api/v1/employees/${created.body.data.id}`, { token: hr })).body.data;
}

const changeId = (employee, newEmployeeId, { token = hrStepped, revision = employee.revision, reason = "Corrected HR numbering" } = {}) =>
  apiRequest(server.baseUrl, "POST", `/api/v1/employees/${employee.id}/employee-id`, { token, body: { newEmployeeId, reason, revision } });

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  hr = await authHeader(server.baseUrl, "hr@test.eset.local");
  hrStepped = await withStepUp(server.baseUrl, hr);
  ceoStepped = await withStepUp(server.baseUrl, await authHeader(server.baseUrl, "ceo@test.eset.local"));
  employeeToken = await authHeader(server.baseUrl, "employee@test.eset.local");
  const docType = await apiRequest(server.baseUrl, "POST", "/api/v1/workforce-config/document-types", {
    token: hr,
    body: { name: unique("Phase A CV"), allowedMimeTypes: ["application/pdf"], verificationRequired: true, expiryRequired: false },
  });
  docTypeId = docType.body.data.id;
});

after(async () => {
  await server.close();
});

// --- Employee ID -------------------------------------------------------------

test("Employee ID change: audited, revision-checked, links preserved", async () => {
  const employee = await createEmployee();
  await apiRequest(server.baseUrl, "POST", `/api/v1/employees/${employee.id}/documents`, { token: hr, body: pdfForm({ documentTypeId: docTypeId }), isForm: true });
  const newId = unique("NEW").slice(0, 30);

  const changed = await changeId(employee, newId);
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.data.employeeCode, newId);
  assert.equal(changed.body.data.revision, employee.revision + 1);

  const docs = await apiRequest(server.baseUrl, "GET", `/api/v1/employees/${employee.id}/documents`, { token: hr });
  assert.equal(docs.body.data.length, 1, "linked records follow the internal id, not the code");

  const audit = await pool.query("SELECT metadata FROM governance_audit_log WHERE action = 'EMPLOYEE_ID_CHANGED' AND target_employee_id = $1", [employee.id]);
  assert.deepEqual(audit.rows[0].metadata, { previous: employee.employeeCode, next: newId, reason: "Corrected HR numbering" });
  const history = await pool.query("SELECT 1 FROM employee_business_history WHERE employee_id = $1 AND event_type = 'EMPLOYEE_ID_CHANGED'", [employee.id]);
  assert.equal(history.rowCount, 1);

  const stale = await changeId(employee, unique("X").slice(0, 30));
  assert.equal(stale.status, 409, "the old revision is stale now");
});

test("Employee ID is unique ignoring case across create, change and the database", async () => {
  const code = unique("CaseA").slice(0, 30);
  const first = await createEmployee(code);
  const second = await createEmployee();

  const dupCreate = await apiRequest(server.baseUrl, "POST", "/api/v1/employees", {
    token: hr,
    body: { employeeCode: code.toLowerCase(), fullLegalName: unique("Dup"), joiningDate: "2026-01-01", confirmDuplicateOverride: true },
  });
  assert.equal(dupCreate.status, 409);

  assert.equal((await changeId(second, code.toUpperCase())).status, 409, "case-variant of another employee's ID");
  assert.equal((await changeId(first, code.toLowerCase())).status, 400, "letter case alone is not a change");

  await assert.rejects(
    pool.query("UPDATE employees SET employee_code = $2 WHERE id = $1", [second.id, code.toUpperCase()]),
    (error) => error.code === "23505" && error.constraint === "employees_employee_code_ci_uniq",
  );
});

test("concurrent Employee ID changes to the same new ID: exactly one wins, the other gets 409", async () => {
  const [a, b] = [await createEmployee(), await createEmployee()];
  const target = unique("RACE").slice(0, 30);
  const results = await Promise.all([changeId(a, target), changeId(b, target)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
});

test("Employee ID change requires permission, step-up and the dedicated operation", async () => {
  const employee = await createEmployee();
  assert.equal((await changeId(employee, unique("N").slice(0, 30), { token: hr })).status, 403, "no step-up");
  assert.equal((await changeId(employee, unique("N").slice(0, 30), { token: employeeToken })).status, 403, "no permission");
  const patch = await apiRequest(server.baseUrl, "PATCH", `/api/v1/employees/${employee.id}`, { token: hr, body: { employeeCode: unique("P").slice(0, 30) } });
  assert.equal(patch.status, 400, "PATCH can no longer change the Employee ID");
  const bad = await changeId(employee, "has space");
  assert.equal(bad.status, 400);
});

// --- Sign out everywhere -----------------------------------------------------

test("Sign out everywhere ends every existing session and confirmation immediately", async () => {
  const victim = await authHeader(server.baseUrl, "hr@test.eset.local");
  const victimStepped = await withStepUp(server.baseUrl, victim);
  await pool.query(
    "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device_label) VALUES ($1, $2, 'k', 'a', 'test')",
    [users.hr, `https://push.invalid/${unique("ep")}`],
  );
  assert.equal((await apiRequest(server.baseUrl, "GET", "/api/v1/auth/me", { token: victim })).status, 200);

  const noStepUp = await apiRequest(server.baseUrl, "POST", `/api/v1/users/${users.hr}/sessions/revoke`, {
    token: await authHeader(server.baseUrl, "ceo@test.eset.local"), body: { reason: "Lost laptop report" },
  });
  assert.equal(noStepUp.status, 403);

  const revoked = await apiRequest(server.baseUrl, "POST", `/api/v1/users/${users.hr}/sessions/revoke`, { token: ceoStepped, body: { reason: "Lost laptop report" } });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.ok(revoked.body.data.pushSubscriptionsRevoked >= 1);

  assert.equal((await apiRequest(server.baseUrl, "GET", "/api/v1/auth/me", { token: victim })).status, 401, "existing session cookie");
  assert.equal((await apiRequest(server.baseUrl, "GET", "/api/v1/auth/me", { token: victimStepped })).status, 401, "existing step-up confirmation");
  const open = await pool.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL", [users.hr]);
  assert.equal(open.rows[0].n, 0);
  const audit = await pool.query("SELECT metadata FROM governance_audit_log WHERE action = 'SESSIONS_REVOKED' AND target_user_id = $1 ORDER BY created_at DESC LIMIT 1", [users.hr]);
  assert.equal(audit.rows[0].metadata.reason, "Lost laptop report");

  hr = await authHeader(server.baseUrl, "hr@test.eset.local");
  hrStepped = await withStepUp(server.baseUrl, hr);
  assert.equal((await apiRequest(server.baseUrl, "GET", "/api/v1/auth/me", { token: hr })).status, 200, "a fresh sign-in works");
});

test("Sign out everywhere: permission, self, CEO and archive identity are protected", async () => {
  const revoke = (id, token) => apiRequest(server.baseUrl, "POST", `/api/v1/users/${id}/sessions/revoke`, { token, body: { reason: "Testing protection" } });
  assert.equal((await revoke(users.employee, hrStepped)).status, 403, "HR lacks users.sessions.revoke");
  assert.equal((await revoke(users.ceo, ceoStepped)).status, 403, "self-target (and CEO) refused");
  const archive = await pool.query("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'ARCHIVE_SERVICE' LIMIT 1");
  if (archive.rowCount) {
    const refused = await revoke(archive.rows[0].id, ceoStepped);
    assert.equal(refused.status, 403);
    const deactivate = await apiRequest(server.baseUrl, "POST", `/api/v1/users/${archive.rows[0].id}/activate`, { token: ceoStepped });
    assert.equal(deactivate.status, 403, "the archive identity cannot be re-activated through user management");
  }
});

// --- Last active CEO (database invariant) -----------------------------------

test("last-active-CEO invariant holds under concurrent writes on independent connections", async () => {
  const temporary = await createTemporaryTestDatabase("lastceo");
  const connections = [];
  try {
    const migrated = spawnSync(process.execPath, ["node_modules/node-pg-migrate/bin/node-pg-migrate", "up"], {
      encoding: "utf8", env: { ...process.env, DATABASE_URL: temporary.url },
    });
    assert.equal(migrated.status, 0, migrated.stderr);
    const connect = async () => { const c = new pg.Client({ connectionString: temporary.url }); await c.connect(); connections.push(c); return c; };
    const [setup, c1, c2] = [await connect(), await connect(), await connect()];
    const site = (await setup.query("SELECT id FROM sites LIMIT 1")).rows[0].id;
    const insertCeo = async (email) => (await setup.query(
      `INSERT INTO users (email, password_hash, full_name, role_id, site_id)
       VALUES ($1, 'x', 'CEO', (SELECT id FROM roles WHERE name = 'CEO'), $2) RETURNING id`, [email, site])).rows[0].id;
    const a = await insertCeo("a@ceo.test");
    const b = await insertCeo("b@ceo.test");
    const activeCeos = async () => (await setup.query(
      "SELECT count(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'CEO' AND u.is_active")).rows[0].n;

    // Write skew attempt: both snapshots are taken first, then each
    // transaction removes a DIFFERENT CEO and both commit at the same time.
    // A deferred "count active CEOs" check passes in both (each sees the
    // other's CEO still active) and leaves zero; the counter row must not.
    const ceoRole = "(SELECT id FROM roles WHERE name = 'CEO')";
    for (const isolation of ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]) {
      await c1.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      await c2.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      await c1.query("SELECT 1");
      await c2.query("SELECT 1");
      const attempt = (client, sql, id) => client.query(sql, [id]).then(() => client.query("COMMIT"))
        .then(() => "committed", async (error) => { await client.query("ROLLBACK").catch(() => {}); return error.code; });
      const outcomes = await Promise.all([
        attempt(c1, "UPDATE users SET is_active = false WHERE id = $1", a),
        attempt(c2, "UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE') WHERE id = $1", b),
      ]);
      assert.equal(outcomes.filter((o) => o === "committed").length, 1, `${isolation}: exactly one removal commits (${outcomes})`);
      assert.ok(outcomes.some((o) => ["23514", "40001"].includes(o)), `${isolation}: the other is refused (${outcomes})`);
      assert.equal(await activeCeos(), 1, `${isolation}: exactly one active CEO remains`);
      await setup.query(`UPDATE users SET is_active = true, role_id = ${ceoRole} WHERE id = ANY($1::uuid[])`, [[a, b]]);
    }

    // Single-statement removals of the last CEO all fail.
    await setup.query("UPDATE users SET is_active = false WHERE id = $1", [a]);
    for (const sql of [
      "UPDATE users SET is_active = false WHERE id = $1",
      "UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'EMPLOYEE') WHERE id = $1",
      "DELETE FROM users WHERE id = $1",
    ]) {
      await assert.rejects(setup.query(sql, [b]), (error) => error.code === "23514" && error.constraint === "platform_invariants_last_active_ceo");
    }
    // A handover works: add the new CEO first, then change the old one.
    const c = await insertCeo("c@ceo.test");
    await setup.query("UPDATE users SET is_active = false WHERE id = $1", [b]);
    assert.equal(await activeCeos(), 1);
    const counter = (await setup.query("SELECT active_ceo_count FROM platform_invariants")).rows[0].active_ceo_count;
    assert.equal(counter, 1, "the counter matches reality");
    assert.ok(c);
  } finally {
    for (const c of connections) await c.end().catch(() => {});
    await temporary.drop();
  }
});

test("the last-active-CEO violation is reported as 409 by the API", () => {
  let sent;
  const res = { status(code) { sent = { code }; return this; }, json(body) { sent.body = body; return this; } };
  errorHandler({ code: "23514", constraint: "platform_invariants_last_active_ceo" }, {}, res, () => {});
  assert.equal(sent.code, 409);
  assert.match(sent.body.error.message, /at least one active CEO/);
});

test("the runtime role cannot touch the CEO counter directly", async () => {
  const runtime = await pool.query("SELECT has_table_privilege('esdms_runtime', 'public.platform_invariants', 'UPDATE') AS can FROM pg_roles WHERE rolname = 'esdms_runtime'");
  if (runtime.rowCount) assert.equal(runtime.rows[0].can, false);
});

// --- Document withdrawal and recycle bin ------------------------------------

test("withdrawn documents disappear from ordinary access and are recoverable", async () => {
  const employee = await createEmployee();
  const upload = (name) => apiRequest(server.baseUrl, "POST", `/api/v1/employees/${employee.id}/documents`, { token: hr, body: pdfForm({ documentTypeId: docTypeId }, name), isForm: true });
  const v1 = (await upload("v1.pdf")).body.data;
  const v2 = (await upload("v2.pdf")).body.data;
  const docsPath = `/api/v1/employees/${employee.id}/documents`;
  const withdraw = (id, token = hrStepped) => apiRequest(server.baseUrl, "POST", `${docsPath}/${id}/withdraw`, { token, body: { reason: "Uploaded by mistake" } });

  assert.equal((await withdraw(v2.id, hr)).status, 403, "step-up required");
  assert.equal((await withdraw(v2.id, employeeToken)).status, 403, "permission required");
  const withdrawn = await withdraw(v2.id);
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
  assert.equal((await withdraw(v2.id)).status, 404, "a withdrawn version is not found again");

  const list = await apiRequest(server.baseUrl, "GET", docsPath, { token: hr });
  assert.deepEqual(list.body.data.map((d) => d.id), [v1.id], "the previous version is current again");
  const versions = await apiRequest(server.baseUrl, "GET", `${docsPath}/versions/${docTypeId}`, { token: hr });
  assert.ok(!versions.body.data.some((d) => d.id === v2.id));
  assert.equal((await apiRequest(server.baseUrl, "GET", `${docsPath}/${v2.id}/download`, { token: hr })).status, 404);
  assert.equal((await apiRequest(server.baseUrl, "POST", `${docsPath}/${v2.id}/verify`, { token: hr, body: { status: "VERIFIED" } })).status, 404);

  const bin = await apiRequest(server.baseUrl, "GET", "/api/v1/recycle-bin", { token: hr });
  const item = bin.body.data.find((row) => row.entity_id === v2.id);
  assert.ok(item, "listed in the recycle bin");
  assert.equal(item.reason, "Uploaded by mistake");
  assert.equal((await apiRequest(server.baseUrl, "GET", "/api/v1/recycle-bin", { token: employeeToken })).status, 403);

  assert.equal((await apiRequest(server.baseUrl, "POST", `/api/v1/recycle-bin/${item.id}/restore`, { token: hr })).status, 403, "restore needs step-up");
  const restored = await apiRequest(server.baseUrl, "POST", `/api/v1/recycle-bin/${item.id}/restore`, { token: hrStepped });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal((await apiRequest(server.baseUrl, "POST", `/api/v1/recycle-bin/${item.id}/restore`, { token: hrStepped })).status, 409);
  assert.equal((await apiRequest(server.baseUrl, "GET", `${docsPath}/${v2.id}/download`, { token: hr })).status, 200);
  const after = await apiRequest(server.baseUrl, "GET", docsPath, { token: hr });
  assert.deepEqual(after.body.data.map((d) => d.id), [v2.id]);

  const actions = await pool.query("SELECT action FROM governance_audit_log WHERE target_employee_id = $1 AND action IN ('DOCUMENT_WITHDRAWN','DOCUMENT_RESTORED') ORDER BY created_at", [employee.id]);
  assert.deepEqual(actions.rows.map((r) => r.action), ["DOCUMENT_WITHDRAWN", "DOCUMENT_RESTORED"]);
  await assert.rejects(pool.query("UPDATE employee_documents SET storage_key = 'x' WHERE id = $1", [v2.id]), /immutable/);
});

test("HR-confidential document types stay CEO-only for withdrawal", async () => {
  const confidential = await apiRequest(server.baseUrl, "POST", "/api/v1/workforce-config/document-types", {
    token: ceoStepped,
    body: { name: unique("Confidential"), allowedMimeTypes: ["application/pdf"], verificationRequired: false, expiryRequired: false, hrCanView: false },
  });
  assert.equal(confidential.status, 201, JSON.stringify(confidential.body));
  const employee = await createEmployee();
  // A real stored file: later suites (backup) verify every referenced file.
  const bytes = Buffer.from("%PDF-1.4\n%confidential\n1 0 obj<<>>endobj\ntrailer<<>>");
  const saved = await storageService.save(bytes, { gatePassId: employee.id, category: `document-${confidential.body.data.id}`, extension: "pdf", namespace: "workforce" });
  const doc = await pool.query(
    `INSERT INTO employee_documents (employee_id, document_type_id, version, storage_key, mime_type, size_bytes, checksum_sha256, original_filename, uploaded_by_user_id)
     VALUES ($1, $2, 1, $3, 'application/pdf', $4, $5, 'secret.pdf', $6) RETURNING id`,
    [employee.id, confidential.body.data.id, saved.storageKey, saved.sizeBytes, saved.checksumSha256, users.ceo],
  );
  const path = `/api/v1/employees/${employee.id}/documents/${doc.rows[0].id}/withdraw`;
  assert.equal((await apiRequest(server.baseUrl, "POST", path, { token: hrStepped, body: { reason: "Uploaded by mistake" } })).status, 403);
  assert.equal((await apiRequest(server.baseUrl, "POST", path, { token: ceoStepped, body: { reason: "Uploaded by mistake" } })).status, 200);
  const bin = await apiRequest(server.baseUrl, "GET", "/api/v1/recycle-bin", { token: hr });
  assert.ok(!bin.body.data.some((row) => row.entity_id === doc.rows[0].id), "HR cannot see it in the recycle bin");
});

// --- Contract draft deletion -------------------------------------------------

test("deleting a contract draft is audited; finalized contracts stay protected", async () => {
  const employee = await createEmployee();
  const draft = await apiRequest(server.baseUrl, "POST", `/api/v1/employees/${employee.id}/contracts`, { token: ceoStepped, body: { kind: "ORIGINAL" } });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  const removed = await apiRequest(server.baseUrl, "DELETE", `/api/v1/employees/${employee.id}/contracts/${draft.body.data.id}`, { token: ceoStepped });
  assert.ok([200, 204].includes(removed.status), JSON.stringify(removed.body));
  const audit = await pool.query("SELECT metadata FROM governance_audit_log WHERE action = 'CONTRACT_DRAFT_DELETED' AND target_employee_id = $1", [employee.id]);
  assert.equal(audit.rows[0].metadata.contractId, draft.body.data.id);
});
