// D-SET V2.1 Phase E: retention, legal holds, protected purge evidence and the
// durable Data Management pipeline. Resets run only in an isolated database.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import pg from "pg";
import argon2 from "argon2";
import pool from "../src/config/database.js";
import { config } from "../src/config/env.js";
import { startTestServer, seedUsers, TEST_PASSWORD } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";
import { storageService } from "../src/shared/storage/storage-service.js";
import { createTemporaryTestDatabase } from "./support/temporary-database.js";

let server, users, ceo, hr, backupId;
const run = Date.now().toString(36);
const call = (token, method, p, body) => apiRequest(server.baseUrl, method, `/api/v1${p}`, { token, body });

const createdBackups = [];
async function verifiedBackup(executor = pool) {
  const id = (await executor.query(
    `INSERT INTO backup_runs (kind, trigger, status, verified_at, summary) VALUES ('FULL','TEST','COMPLETED', now(), '{"complete": true}'::jsonb) RETURNING id`)).rows[0].id;
  if (executor === pool) createdBackups.push(id);
  return id;
}
async function withdrawnDocument(label) {
  const emp = (await call(hr, "POST", "/employees", { employeeCode: `PE-${label}-${run}`, fullLegalName: `Purge ${label}`, joiningDate: "2026-01-01", confirmDuplicateOverride: true })).body.data.id;
  const type = (await call(hr, "POST", "/workforce-config/document-types", { name: `Purge ${label} ${run}`, allowedMimeTypes: ["application/pdf"], verificationRequired: false, expiryRequired: false })).body.data.id;
  const form = new FormData();
  form.append("documentTypeId", type);
  form.append("file", new Blob([Buffer.from("%PDF-1.4\n%purge\n1 0 obj<<>>endobj\ntrailer<<>>")], { type: "application/pdf" }), "purge.pdf");
  const up = await apiRequest(server.baseUrl, "POST", `/api/v1/employees/${emp}/documents`, { token: hr, body: form, isForm: true });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const hrStepped = await withStepUp(server.baseUrl, hr);
  assert.equal((await call(hrStepped, "POST", `/employees/${emp}/documents/${up.body.data.id}/withdraw`, { reason: "Uploaded by mistake" })).status, 200);
  return { employeeId: emp, documentId: up.body.data.id };
}

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  ceo = await withStepUp(server.baseUrl, await authHeader(server.baseUrl, "ceo@test.eset.local"));
  hr = await authHeader(server.baseUrl, "hr@test.eset.local");
});
after(async () => {
  // Leave the shared database as other suites expect it.
  if (createdBackups.length) await pool.query("DELETE FROM backup_runs WHERE id = ANY($1::uuid[])", [createdBackups]);
  await pool.query("UPDATE retention_policies SET is_active = false");
  await pool.query("UPDATE legal_holds SET released_at = now(), released_by_name = 'test cleanup' WHERE released_at IS NULL");
  await server.close();
});

test("retention policies: approved periods only, revision-checked, step-up, audited; never invented", async () => {
  const listed = await call(ceo, "GET", "/cms/retention");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.data.policies.filter((p) => p.is_active).length, 0, "no default periods exist");
  assert.equal((await call(hr, "POST", "/cms/retention/policies", { recordType: "EMPLOYEE_DOCUMENT", retentionMonths: 1, basis: "Company policy" })).status, 403);
  const created = await call(ceo, "POST", "/cms/retention/policies", { recordType: "EMPLOYEE_DOCUMENT", retentionMonths: 1, basis: "Approved by CEO for test" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal((await call(ceo, "POST", "/cms/retention/policies", { recordType: "EMPLOYEE_DOCUMENT", retentionMonths: 2, basis: "Duplicate policy" })).status, 409);
  const stale = await call(ceo, "PATCH", `/cms/retention/policies/${created.body.data.id}`, { retentionMonths: 3, revision: 99 });
  assert.equal(stale.status, 409);
  const audit = await pool.query("SELECT count(*)::int AS n FROM governance_audit_log WHERE action = 'RETENTION_POLICY_CHANGED'");
  assert.ok(audit.rows[0].n >= 1);
});

test("purge of a withdrawn document: fails closed without backup or within retention; then deletes record and file with evidence", async () => {
  const { employeeId, documentId } = await withdrawnDocument("one");
  const storageKey = (await pool.query("SELECT storage_key, checksum_sha256 FROM employee_documents WHERE id = $1", [documentId])).rows[0];
  const preview = (body) => call(ceo, "POST", "/cms/data-operations/preview", body);
  const blocked = await preview({ kind: "PURGE_RECORDS", scope: { documentIds: [documentId] } });
  assert.equal(blocked.status, 201, JSON.stringify(blocked.body));
  assert.ok(blocked.body.data.plan.blockers.some((b) => /verified full backup/.test(b)));
  assert.ok(blocked.body.data.plan.blockers.some((b) => /retention period/.test(b)));
  assert.equal((await call(ceo, "POST", `/cms/data-operations/${blocked.body.data.id}/execute`, { confirmation: "DELETE PERMANENTLY" })).status, 409, "the database refuses");

  backupId = await verifiedBackup();
  await pool.query("UPDATE employee_documents SET withdrawn_at = now() - interval '2 months' WHERE id = $1", [documentId]);
  const ready = await preview({ kind: "PURGE_RECORDS", scope: { documentIds: [documentId] } });
  assert.deepEqual(ready.body.data.plan.blockers, []);
  assert.equal(ready.body.data.plan.files, 1);
  const id = ready.body.data.id;
  assert.equal((await call(ceo, "POST", `/cms/data-operations/${id}/execute`, { confirmation: "delete" })).status, 400, "typed confirmation");
  assert.equal((await call(await authHeader(server.baseUrl, "ceo@test.eset.local"), "POST", `/cms/data-operations/${id}/execute`, { confirmation: "DELETE PERMANENTLY" })).status, 403, "step-up");
  const done = await call(ceo, "POST", `/cms/data-operations/${id}/execute`, { confirmation: "DELETE PERMANENTLY" });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.data.status, "COMPLETED");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM employee_documents WHERE id = $1", [documentId])).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM recycle_bin_items WHERE entity_id = $1", [documentId])).rows[0].n, 0);
  assert.equal(fs.existsSync(path.resolve(config.storageDir, storageKey.storage_key)), false, "the file is gone");
  const evidence = await pool.query("SELECT content_digest, retention_policy_id, actor_name FROM purge_evidence WHERE entity_id = $1", [documentId]);
  assert.equal(evidence.rows[0].content_digest, storageKey.checksum_sha256);
  assert.ok(evidence.rows[0].retention_policy_id);
  await assert.rejects(pool.query("DELETE FROM purge_evidence WHERE entity_id = $1", [documentId]), /append-only/);
  const again = await call(ceo, "POST", `/cms/data-operations/${id}/execute`, { confirmation: "DELETE PERMANENTLY" });
  assert.equal(again.status, 200, "repeating a finished operation is harmless");
  assert.ok(employeeId);
});

test("legal holds block purges; scope changes after preview are refused", async () => {
  const held = await withdrawnDocument("held");
  await pool.query("UPDATE employee_documents SET withdrawn_at = now() - interval '2 months' WHERE id = $1", [held.documentId]);
  const hold = await call(ceo, "POST", "/cms/retention/holds", { scopeType: "EMPLOYEE", employeeId: held.employeeId, reason: "Litigation notice received" });
  assert.equal(hold.status, 201, JSON.stringify(hold.body));
  const blocked = await call(ceo, "POST", "/cms/data-operations/preview", { kind: "PURGE_RECORDS", scope: { documentIds: [held.documentId] } });
  assert.ok(blocked.body.data.plan.blockers.some((b) => /legal hold/.test(b)));
  assert.equal((await call(ceo, "POST", `/cms/retention/holds/${hold.body.data.id}/release`, { reason: "Matter closed" })).status, 200);

  const changing = await call(ceo, "POST", "/cms/data-operations/preview", { kind: "DOCUMENT_CLEANUP", scope: {} });
  assert.equal(changing.status, 201);
  const other = await withdrawnDocument("late");
  await pool.query("UPDATE employee_documents SET withdrawn_at = now() - interval '2 months' WHERE id = $1", [other.documentId]);
  const refused = await call(ceo, "POST", `/cms/data-operations/${changing.body.data.id}/execute`, { confirmation: "DELETE PERMANENTLY" });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /changed since the preview/);
});

test("account clean-up removes only inactive, unused, unprotected accounts; a full reset is CEO-only", async () => {
  const mk = async (key, active) => (await pool.query(
    "INSERT INTO users (email, password_hash, full_name, role_id, site_id, is_active) VALUES ($1,$2,$3,(SELECT id FROM roles WHERE name='EMPLOYEE'),$4,$5) RETURNING id",
    [`pe-${key}-${run}@test.eset.local`, await argon2.hash(TEST_PASSWORD), `Cleanup ${key}`, users.mainSite, active])).rows[0].id;
  const unused = await mk("unused", false);
  const active = await mk("active", true);
  const withHistory = await mk("history", false);
  await pool.query("INSERT INTO governance_audit_log (actor_user_id, action, metadata) VALUES ($1, 'USER_ACTIVATED', '{}'::jsonb)", [withHistory]);
  await verifiedBackup(); // the backup must postdate the accounts in scope
  const blocked = await call(ceo, "POST", "/cms/data-operations/preview", { kind: "ACCOUNT_CLEANUP", scope: { userIds: [active, withHistory, users.ceo] } });
  const text = blocked.body.data.plan.blockers.join(" ");
  assert.match(text, /active, a CEO or a protected/);
  assert.match(text, /has history/);
  const ok = await call(ceo, "POST", "/cms/data-operations/preview", { kind: "ACCOUNT_CLEANUP", scope: { userIds: [unused] } });
  assert.deepEqual(ok.body.data.plan.blockers, []);
  const done = await call(ceo, "POST", `/cms/data-operations/${ok.body.data.id}/execute`, { confirmation: "REMOVE ACCOUNTS" });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM users WHERE id = $1", [unused])).rows[0].n, 0);

  const itId = (await pool.query(
    "INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,$2,'IT Data',(SELECT id FROM roles WHERE name='IT_MANAGER'),$3) RETURNING id",
    [`pe-it-${run}@test.eset.local`, await argon2.hash(TEST_PASSWORD), users.mainSite])).rows[0].id;
  await pool.query("INSERT INTO user_permission_bundle_assignments (user_id, bundle_id, assigned_by_user_id) SELECT $1, id, $2 FROM permission_bundles WHERE code = 'ADMIN_DATA_MANAGEMENT'", [itId, users.ceo]);
  const it = await authHeader(server.baseUrl, `pe-it-${run}@test.eset.local`);
  assert.equal((await call(it, "POST", "/cms/data-operations/preview", { kind: "FULL_RESET", scope: {} })).status, 403);
  assert.equal((await call(it, "POST", "/cms/data-operations/preview", { kind: "MODULE_RESET", scope: { module: "activity" } })).status, 201, "delegated data management may preview module resets");
  await pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE name='EMPLOYEE'), is_active = false WHERE id = $1", [itId]);
});

test("interrupted file clean-up is resumed and finishes; a stale preview cannot run", async () => {
  const op = (await pool.query(
    `INSERT INTO data_operations (kind, scope, plan, plan_hash, status, idempotency_key, requested_by_user_id, requested_by_name, executed_at)
     VALUES ('DOCUMENT_CLEANUP', '{}', '{}', repeat('a', 64), 'DB_COMMITTED', $1, $2, 'Test CEO', now()) RETURNING id`, [`resume-${run}`, users.ceo])).rows[0].id;
  const key = `phase-e/${run}/blocked-file`;
  fs.mkdirSync(path.resolve(config.storageDir, key, "inside"), { recursive: true });
  await pool.query("INSERT INTO data_operation_items (operation_id, storage_key) VALUES ($1, $2)", [op, key]);
  const first = await call(ceo, "POST", `/cms/data-operations/${op}/resume`);
  assert.equal(first.status, 200);
  assert.equal(first.body.data.status, "DB_COMMITTED", "a failing delete keeps the operation open");
  assert.equal(first.body.data.files.FAILED, 1);
  fs.rmSync(path.resolve(config.storageDir, key), { recursive: true, force: true });
  const second = await call(ceo, "POST", `/cms/data-operations/${op}/resume`);
  assert.equal(second.body.data.status, "COMPLETED");
  assert.equal(second.body.data.files.MISSING, 1, "an already-missing file counts as removed");

  const stale = (await pool.query(
    `INSERT INTO data_operations (kind, scope, plan, plan_hash, idempotency_key, requested_by_user_id, requested_by_name, created_at)
     VALUES ('DOCUMENT_CLEANUP', '{}', '{}', repeat('b', 64), $1, $2, 'Test CEO', now() - interval '1 hour') RETURNING id`, [`stale-${run}`, users.ceo])).rows[0].id;
  const refused = await call(ceo, "POST", `/cms/data-operations/${stale}/execute`, { confirmation: "DELETE PERMANENTLY" });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /expired/);
  assert.ok(storageService);
});

test("resets run inside the database: rows removed in FK order, CEOs and archive kept, config references cleared, triggers restored, concurrent execution is single", async () => {
  const temporary = await createTemporaryTestDatabase("phase_e");
  const clients = [];
  try {
    const migrated = spawnSync(process.execPath, ["node_modules/node-pg-migrate/bin/node-pg-migrate", "up"], { encoding: "utf8", env: { ...process.env, DATABASE_URL: temporary.url } });
    assert.equal(migrated.status, 0, migrated.stderr);
    const connect = async () => { const c = new pg.Client({ connectionString: temporary.url }); await c.connect(); clients.push(c); return c; };
    const [db, c1, c2] = [await connect(), await connect(), await connect()];
    const site = (await db.query("SELECT id FROM sites LIMIT 1")).rows[0].id;
    const mk = async (email, role) => (await db.query(
      "INSERT INTO users (email, password_hash, full_name, role_id, site_id) VALUES ($1,'x',$1,(SELECT id FROM roles WHERE name=$2),$3) RETURNING id", [email, role, site])).rows[0].id;
    const ceoId = await mk("ceo@reset.test", "CEO");
    const hrId = await mk("hr@reset.test", "HR");
    await db.query("UPDATE cms_settings SET updated_by_user_id = $1 WHERE key = 'login.heading'", [hrId]);
    await db.query("INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id) VALUES ('R-1','Reset Person',$1,'2026-01-01',$2)", [site, hrId]);
    await db.query(`INSERT INTO notification_outbox (channel, event_type, entity_type, entity_id, payload, status, recipient_site_id) VALUES ('SYSTEM','reset.test','GATE_PASS',gen_random_uuid(),'{}','SENT',$1)`, [site]);
    await verifiedBackup(db);

    const prepare = async (kind, scope = {}) => {
      scope = { ...scope, requester: ceoId };
      const plan = (await db.query("SELECT dset_operation_plan($1, $2::jsonb) AS p", [kind, scope])).rows[0].p;
      assert.deepEqual(plan.blockers, [], JSON.stringify(plan.blockers));
      const hash = (await db.query("SELECT dset_plan_hash($1::jsonb) AS h", [plan])).rows[0].h;
      return (await db.query(
        "INSERT INTO data_operations (kind, scope, plan, plan_hash, idempotency_key, requested_by_user_id, requested_by_name) VALUES ($1,$2,$3,$4,gen_random_uuid()::text,$5,'CEO') RETURNING id",
        [kind, scope, plan, hash, ceoId])).rows[0].id;
    };

    const moduleOp = await prepare("MODULE_RESET", { module: "activity" });
    const [r1, r2] = await Promise.all([c1.query("SELECT dset_operation_execute($1) AS r", [moduleOp]), c2.query("SELECT dset_operation_execute($1) AS r", [moduleOp])]);
    assert.deepEqual(r1.rows[0].r, r2.rows[0].r, "the second caller waits and gets the same result instead of running twice");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM notification_outbox")).rows[0].n, 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM purge_evidence WHERE operation_id = $1 AND entity_type = 'notification_outbox'", [moduleOp])).rows[0].n, 1);

    // Protected records need approved retention (synthetic policies here) and must be past it.
    for (const t of ["EMPLOYEE_RECORD", "EMPLOYEE_DOCUMENT", "EMPLOYEE_CONTRACT", "ATTENDANCE", "LEAVE", "GATE_PASS", "PROCUREMENT", "GOVERNANCE_AUDIT"]) {
      await db.query("INSERT INTO retention_policies (record_type, retention_months, basis, approved_by_name) VALUES ($1, 1, 'Synthetic test policy', 'Test')", [t]);
    }
    await db.query("ALTER TABLE employees DISABLE TRIGGER USER");
    await db.query("UPDATE employees SET created_at = now() - interval '2 years', updated_at = now() - interval '2 years'");
    await db.query("ALTER TABLE employees ENABLE TRIGGER USER");
    await verifiedBackup(db);
    const notCeo = await prepare("FULL_RESET");
    await db.query("UPDATE data_operations SET requested_by_user_id = $2, scope = scope || jsonb_build_object('requester', $3::text) WHERE id = $1", [notCeo, hrId, hrId]);
    await assert.rejects(db.query("SELECT dset_operation_execute($1)", [notCeo]), /CEO-only/);
    await db.query("UPDATE data_operations SET status = 'CANCELLED' WHERE id = $1", [notCeo]);

    const full = await prepare("FULL_RESET");
    await db.query("SELECT dset_operation_execute($1)", [full]);
    const remaining = (await db.query("SELECT r.name FROM users u JOIN roles r ON r.id = u.role_id ORDER BY r.name")).rows.map((r) => r.name);
    assert.ok(remaining.includes("CEO") && remaining.includes("ARCHIVE_SERVICE") && !remaining.includes("HR"), remaining.join(","));
    assert.equal((await db.query("SELECT count(*)::int AS n FROM employees")).rows[0].n, 0);
    assert.equal((await db.query("SELECT updated_by_user_id FROM cms_settings WHERE key = 'login.heading'")).rows[0].updated_by_user_id, null);
    const disabled = await db.query("SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND t.tgenabled = 'D'");
    assert.equal(disabled.rows[0].n, 0, "every protective trigger is enabled again");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM roles")).rows[0].n > 0, true, "configuration is kept");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname <> 'public' AND tablename = 'pgmigrations'")).rows[0].n, 0);
  } finally {
    for (const c of clients) await c.end().catch(() => {});
    await temporary.drop();
  }
});
