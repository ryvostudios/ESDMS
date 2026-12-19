import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { assertDedicatedTestClusterClient } from "../scripts/test-database-safety.js";
import pool from "../src/config/database.js";
import { startTestServer, seedUsers } from "./setup.js";
import { authHeader, apiRequest, withStepUp } from "./gate-pass-helpers.js";
import { decryptFile, encryptFile, generateRecoveryKeyPair, unwrapDataKey, wrapDataKey } from "../src/modules/backup/backup-crypto.js";
import { generateRecoveryPackage, verifyPackageDir } from "../src/modules/backup/backup-generator.js";
import { assertIsolatedTarget, assertRestoreTargetContents, neutralize, openPackage, restoreDatabase, restoreFiles, RestoreError, verifyRestore } from "../src/modules/backup/backup-restore.js";
import { DestinationError, DropboxDestination, GoogleDriveDestination, LocalDestination, OneDriveDestination, makeHttp, partHashes } from "../src/modules/backup/destinations.js";
import { work } from "../src/modules/backup/backup-worker.js";
import { allowedArchivePermissions, archiveActor, ARCHIVE_EMAIL, checkArchiveSelection } from "../src/modules/backup/archive-identity.js";
import { storageService } from "../src/shared/storage/storage-service.js";
import { JOBS } from "../src/shared/jobs/registry.js";
import { signRequest, tick } from "../src/shared/jobs/scheduler.js";
import { login } from "./setup.js";

// V2 Phase 8: Backup & Recovery and scheduling. Synthetic data, the
// disposable test database, a real esdms_backup role, real pg_dump and
// pg_restore, local destinations and HTTP mocks for cloud providers. Live
// cloud providers are NOT exercised here.
let server, users, tokens = {}, tmp, keys, backupUrl, destRoot, docId, docKey;
const run = Date.now().toString(36);
const call = (token, method, p, body) => apiRequest(server.baseUrl, method, `/api/v1${p}`, { token, body });
const ok = (r, status = 200) => assert.equal(r.status, status, JSON.stringify(r.body));
const sleep0 = async () => {};

before(async () => {
  server = await startTestServer();
  users = await seedUsers();
  await pool.query("DELETE FROM module_states");
  for (const [k, e] of Object.entries({ ceo: "ceo", hr: "hr", um: "um", employee: "employee" })) tokens[k] = await authHeader(server.baseUrl, `${e}@test.eset.local`);
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "esdms-backup-test-"));
  destRoot = path.join(tmp, "dest");
  await fs.mkdir(destRoot);
  process.env.BACKUP_LOCAL_DESTINATION_ROOT = destRoot;
  process.env.BACKUP_WORK_DIR = tmp;
  keys = generateRecoveryKeyPair();
  process.env.BACKUP_RECIPIENT_PUBLIC_KEYS = keys.publicKey;
  // The dedicated, read-only backup identity (same attributes as
  // scripts/provision-backup-role.sql) on the isolated test cluster.
  const pw = crypto.randomBytes(16).toString("hex");
  await pool.query(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'esdms_backup') THEN
      ALTER ROLE esdms_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD '${pw}';
    ELSE CREATE ROLE esdms_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD '${pw}'; END IF; END $$`);
  const u = new URL(process.env.DATABASE_URL);
  const provision = spawnSync("psql", ["--no-psqlrc", "--file", "scripts/provision-backup-role.sql"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH, PGHOST: u.hostname, PGPORT: u.port || "5432",
      PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
      PGDATABASE: u.pathname.slice(1),
    },
  });
  assert.equal(provision.status, 0, "backup role provisioning must succeed locally");
  u.username = "esdms_backup"; u.password = pw;
  backupUrl = u.toString();
  process.env.BACKUP_DATABASE_URL = backupUrl;
  // A synthetic employee document with a real stored file.
  const emp = (await pool.query("INSERT INTO employees (employee_code, full_legal_name, primary_site_id, joining_date, created_by_user_id) VALUES ($1,'Backup Synthetic',$2,'2025-01-01',$3) RETURNING id",
    [`BK-${run}`, users.mainSite, users.hr])).rows[0].id;
  const type = (await pool.query("INSERT INTO employee_document_types (name, hr_can_view) VALUES ($1, true) RETURNING id", [`Synthetic backup doc ${run}`])).rows[0].id;
  const bytes = Buffer.from(`%PDF-1.4 synthetic backup document ${run}`);
  const saved = await storageService.save(bytes, { namespace: "workforce", gatePassId: emp, category: "document", extension: "pdf" });
  docKey = saved.storageKey;
  docId = (await pool.query(`INSERT INTO employee_documents (employee_id, document_type_id, storage_key, mime_type, size_bytes, checksum_sha256, uploaded_by_user_id)
    VALUES ($1,$2,$3,'application/pdf',$4,$5,$6) RETURNING id`, [emp, type, saved.storageKey, bytes.length, saved.checksumSha256, users.hr])).rows[0].id;
});

after(async () => {
  await pool.query("DELETE FROM module_states");
  await fs.rm(tmp, { recursive: true, force: true });
  await server.close();
  await pool.end();
});

test("encryption: authenticated, key-wrapped, tamper- and truncation-evident; wrong key refused", async () => {
  const other = generateRecoveryKeyPair();
  const dek = crypto.randomBytes(32);
  const entries = wrapDataKey(dek, [keys.publicKey, other.publicKey], "b1");
  assert.deepEqual(unwrapDataKey(entries, other.privateKey, "b1"), dek, "either custodian key opens it");
  assert.throws(() => unwrapDataKey(entries, generateRecoveryKeyPair().privateKey, "b1"), /isn't one of/);
  assert.throws(() => unwrapDataKey(entries, keys.privateKey, "b2"), /could not unlock/, "key wrap is bound to the backup id");
  const src = path.join(tmp, "plain.bin");
  await fs.writeFile(src, crypto.randomBytes(5 * 1024 * 1024 + 17));
  await encryptFile(src, `${src}.enc`, { dataKey: dek, backupId: "b1", part: "files" });
  const bytes = await fs.readFile(`${src}.enc`);
  assert.ok(!bytes.includes((await fs.readFile(src)).subarray(0, 64)), "ciphertext doesn't contain plaintext");
  await assert.rejects(decryptFile(`${src}.enc`, path.join(tmp, "x1"), { dataKey: dek, backupId: "b1", part: "database" }), /authentication/, "parts can't be swapped");
  const flipped = Buffer.from(bytes); flipped[5000] ^= 1;
  await fs.writeFile(path.join(tmp, "flip.enc"), flipped);
  await assert.rejects(decryptFile(path.join(tmp, "flip.enc"), path.join(tmp, "x2"), { dataKey: dek, backupId: "b1", part: "files" }), /authentication/);
  await fs.writeFile(path.join(tmp, "trunc.enc"), bytes.subarray(0, bytes.length - 100));
  await assert.rejects(decryptFile(path.join(tmp, "trunc.enc"), path.join(tmp, "x3"), { dataKey: dek, backupId: "b1", part: "files" }), /truncated|authentication/);
  await assert.rejects(fs.stat(path.join(tmp, "x2")), "no plaintext left behind on failure");
});

test("backup login can dump ESDMS but cannot read an unrelated private schema or write business data", async () => {
  await pool.query("CREATE SCHEMA outside_backup_fixture");
  await pool.query("CREATE TABLE outside_backup_fixture.untouched(id integer)");
  const account = new pg.Client({ connectionString: backupUrl });
  await account.connect();
  try {
    assert.equal((await account.query("SELECT count(*)::int n FROM pgmigrations")).rows[0].n > 0, true);
    const { rows: [privileges] } = await account.query(
      `SELECT pg_has_role(current_user, 'pg_read_all_data', 'MEMBER') AS cluster_reader,
              has_table_privilege(current_user, 'public.employees', 'INSERT') AS can_insert,
              has_schema_privilege(current_user, 'outside_backup_fixture', 'USAGE') AS outside_schema`);
    assert.deepEqual(privileges, { cluster_reader: false, can_insert: false, outside_schema: false });
  } finally {
    await account.end();
    await pool.query("DROP TABLE outside_backup_fixture.untouched");
    await pool.query("DROP SCHEMA outside_backup_fixture");
  }
});

test("full backup: one snapshot, every table, referenced files verified; restore round-trip into an isolated database", async () => {
  const out = path.join(tmp, "pkg-full");
  const r = await generateRecoveryPackage({ kind: "FULL", backupDatabaseUrl: backupUrl, recipients: [keys.publicKey], storage: storageService, appRevision: "test", outDir: out });
  assert.equal(r.summary.complete, true);
  assert.ok(r.summary.files >= 1 && r.summary.filesMissing === 0);
  const info = await verifyPackageDir(out);
  assert.deepEqual(info.parts.map((p) => p.name), ["manifest", "database", "files"]);
  const plain = JSON.stringify(info);
  assert.ok(!plain.includes(docKey) && !plain.includes("Backup Synthetic"), "the plaintext package description holds no file references or names");
  const leftovers = (await fs.readdir(tmp)).filter((f) => f.startsWith("esdms-backup-"));
  assert.deepEqual(leftovers, [], "plaintext work directory removed");

  // Restore target guard, one condition at a time. URL rules are refused
  // before any connection, so they're checked on a URL that is safe in every
  // other respect; this holds whatever port the test database itself uses
  // (CI's PostgreSQL service listens on 5432).
  const safe = "postgresql://restorer@127.0.0.1:55999/esdms_restore_guard";
  const variant = (change) => { const u = new URL(safe); change(u); return u.toString(); };
  await assert.rejects(assertIsolatedTarget(variant((u) => { u.port = "5432"; })), /default PostgreSQL port/);
  await assert.rejects(assertIsolatedTarget(variant((u) => { u.port = ""; })), /default PostgreSQL port/, "an omitted port is the default port");
  await assert.rejects(assertIsolatedTarget(variant((u) => { u.pathname = "/esdms_production"; })), /must start with esdms_restore/);
  await assert.rejects(assertIsolatedTarget(variant((u) => { u.hostname = "192.0.2.1"; })), /local isolated cluster/);
  await assert.rejects(assertIsolatedTarget(variant((u) => { u.searchParams.set("port", "5432"); })), /without query parameters/);
  await assert.rejects(assertIsolatedTarget(variant((u) => { u.searchParams.set("host", "/tmp"); })), /without query parameters/);
  await assert.rejects(assertIsolatedTarget(safe.replace("postgresql:", "mysql:")), /PostgreSQL URL without query parameters/, "only PostgreSQL URLs");

  // The connected checks run on the real target, on any port. This cluster
  // also hosts the runner's test database, so it is refused as shared.
  await assertDedicatedTestClusterClient(pool);
  const target = new URL(process.env.DATABASE_URL); target.pathname = `/esdms_restore_${run}`;
  await pool.query(`CREATE DATABASE "esdms_restore_${run}"`);
  try {
    const probe = new pg.Client({ connectionString: target.toString() });
    await probe.connect();
    try {
      await assert.rejects(assertRestoreTargetContents(probe), /hosts other databases/);
    } finally { await probe.end(); }
    const work = await fs.mkdtemp(path.join(tmp, "open-"));
    await assert.rejects(openPackage(out, generateRecoveryKeyPair().privateKey, work), RestoreError, "wrong key");
    const { manifest, paths } = await openPackage(out, keys.privateKey, work);
    await restoreDatabase(target.toString(), paths.database, manifest);
    const storageDir = path.join(tmp, "restored-storage");
    const files = await restoreFiles(manifest, paths.files, storageDir);
    assert.ok(files.written >= 1);
    await pool.query("UPDATE notification_outbox SET status = status WHERE false");
    const neutralized = await neutralize(target.toString());
    assert.ok(neutralized.connectionsDisconnected >= 0);
    assert.ok(neutralized.accountSessionsRevoked > 0);
    const verified = await verifyRestore(target.toString(), manifest, storageDir);
    assert.deepEqual(verified.mismatches, []);
    assert.equal(verified.tables, Object.keys(manifest.database.tables).length);
    const nonEmpty = new pg.Client({ connectionString: target.toString() });
    await nonEmpty.connect();
    try {
      await assert.rejects(assertRestoreTargetContents(nonEmpty), /isn't empty/, "a restored database is never a restore target again");
    } finally { await nonEmpty.end(); }
    const restored = new pg.Client({ connectionString: target.toString() });
    await restored.connect();
    try {
      const { rows: [doc] } = await restored.query("SELECT storage_key, checksum_sha256 FROM employee_documents WHERE id = $1", [docId]);
      assert.equal(doc.storage_key, docKey);
      const bytes = await fs.readFile(path.join(storageDir, docKey));
      assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), doc.checksum_sha256, "restored file matches its record");
      const { rows: [{ n }] } = await restored.query("SELECT count(*)::int AS n FROM notification_outbox WHERE status IN ('PENDING','PROCESSING')");
      assert.equal(n, 0, "nothing restored can be sent");
      const { rows: [{ e }] } = await restored.query("SELECT count(*)::int AS e FROM job_schedules WHERE enabled");
      assert.equal(e, 0, "schedules disabled in the restored copy");
    } finally { await restored.end(); }
  } finally {
    await pool.query(`DROP DATABASE IF EXISTS "esdms_restore_${run}" WITH (FORCE)`);
  }
});

test("a missing or altered referenced file makes the backup PARTIAL, never complete", async () => {
  // Business document rows are append-only, so the missing reference is a
  // branding setting pointing at a file that doesn't exist.
  const before = (await pool.query("SELECT value FROM cms_settings WHERE key = 'company.logo'")).rows[0]?.value ?? null;
  await pool.query("UPDATE cms_settings SET value = $1 WHERE key = 'company.logo'", [JSON.stringify({ storageKey: "cms/branding/logo/missing.png", sha256: "0".repeat(64) })]);
  try {
    const r = await generateRecoveryPackage({ kind: "FULL", backupDatabaseUrl: backupUrl, recipients: [keys.publicKey], storage: storageService, outDir: path.join(tmp, "pkg-partial") });
    assert.equal(r.summary.complete, false);
    assert.equal(r.summary.filesMissing, 1);
    assert.deepEqual(r.summary.missing, [{ source: "cms_settings", ref: "company.logo", status: "MISSING" }]);
    const work = await fs.mkdtemp(path.join(tmp, "open-partial-"));
    await assert.rejects(openPackage(path.join(tmp, "pkg-partial"), keys.privateKey, work), /full backup is incomplete/);
  } finally {
    await pool.query("UPDATE cms_settings SET value = $1 WHERE key = 'company.logo'", [before]);
  }
  await assert.rejects(generateRecoveryPackage({ kind: "FULL", backupDatabaseUrl: null, recipients: [keys.publicKey], storage: storageService, outDir: path.join(tmp, "x") }), /BACKUP_DATABASE_URL/);
  await assert.rejects(generateRecoveryPackage({ kind: "FULL", backupDatabaseUrl: backupUrl, recipients: [], storage: storageService, outDir: path.join(tmp, "y") }), /public key/);
  const bad = new URL(backupUrl); bad.password = "wrong";
  await assert.rejects(generateRecoveryPackage({ kind: "DATABASE_ONLY", backupDatabaseUrl: bad.toString(), recipients: [keys.publicKey], storage: storageService, outDir: path.join(tmp, "z") }), /could not be generated|failed/);
});

test("worker: queued run → package → every destination verified; one failing destination makes it PARTIAL", async () => {
  const add = async (label, folder) => (await pool.query("INSERT INTO backup_destinations (provider, label, folder, created_by_user_id) VALUES ('local',$1,$2,$3) RETURNING id", [label, folder, users.ceo])).rows[0].id;
  const primary = await add("Primary", "primary");
  const { rows: [r1] } = await pool.query("INSERT INTO backup_runs (kind, trigger) VALUES ('FULL','TEST') RETURNING id");
  const results = await work({ maxRuns: 1 });
  assert.deepEqual(results.map((r) => r.status), ["COMPLETED"]);
  const { rows: [done] } = await pool.query("SELECT * FROM backup_runs WHERE id = $1", [r1.id]);
  assert.ok(done.verified_at && done.summary.complete && done.key_ids[0] === keys.keyId);
  const entries = await fs.readdir(path.join(destRoot, "primary"));
  assert.equal(entries.length, 1);
  assert.match(entries[0], /^esdms-full-\d{8}T\d{6}Z-/);
  const { rows: [up] } = await pool.query("SELECT status FROM backup_uploads WHERE run_id = $1", [r1.id]);
  assert.equal(up.status, "VERIFIED");

  // A second destination whose folder is a file: uploads there fail.
  await fs.writeFile(path.join(destRoot, "blocked"), "not a folder");
  const broken = await add("Broken", "blocked");
  await pool.query("INSERT INTO backup_runs (kind, trigger) VALUES ('DATABASE_ONLY','TEST')");
  assert.deepEqual((await work({ maxRuns: 1 })).map((r) => r.status), ["PARTIAL"]);
  const { rows: [d] } = await pool.query("SELECT status, last_error FROM backup_destinations WHERE id = $1", [broken]);
  assert.equal(d.status, "ERROR");
  await pool.query("UPDATE backup_destinations SET archived_at = now(), enabled = false WHERE id = $1", [broken]);
  assert.ok((await pool.query("SELECT 1 FROM notification_outbox WHERE event_type = 'BACKUP_FAILED'")).rowCount, "staff are told");
  assert.ok(primary);
});

test("worker leases: a run held by a crashed worker is reclaimed after its lease; attempts are bounded", async () => {
  const { rows: [r] } = await pool.query("INSERT INTO backup_runs (kind, trigger, status, lease_owner, lease_until, attempts) VALUES ('DATABASE_ONLY','TEST','RUNNING','dead-worker', now() - interval '1 minute', 1) RETURNING id");
  const results = await work({ maxRuns: 1 });
  assert.equal(results[0].id, r.id, "expired lease reclaimed");
  assert.equal(results[0].status, "COMPLETED");
  const { rows: [r2] } = await pool.query("INSERT INTO backup_runs (kind, trigger, status, lease_owner, lease_until, attempts, max_attempts) VALUES ('DATABASE_ONLY','TEST','RUNNING','w', now() - interval '1 minute', 3, 3) RETURNING id");
  assert.deepEqual(await work({ maxRuns: 1 }), [], "exhausted runs aren't claimed again");
  await pool.query("UPDATE backup_runs SET status = 'FAILED' WHERE id = $1", [r2.id]);
  const { rows: [r3] } = await pool.query("INSERT INTO backup_runs (kind, trigger, status, lease_owner, lease_until) VALUES ('DATABASE_ONLY','TEST','RUNNING','alive', now() + interval '10 minutes') RETURNING id");
  assert.deepEqual(await work({ maxRuns: 1 }), [], "a live lease is respected");
  await pool.query("UPDATE backup_runs SET status = 'CANCELLED' WHERE id = $1", [r3.id]);
});

test("an incomplete full backup and its verified upload cannot replace a usable recovery point", async () => {
  const { rows: [prior] } = await pool.query("SELECT id, verified_at FROM backup_runs WHERE kind = 'FULL' AND status = 'COMPLETED' ORDER BY created_at DESC LIMIT 1");
  const { rows: [{ value }] } = await pool.query("SELECT value FROM cms_settings WHERE key = 'company.logo'");
  const missing = JSON.stringify({ storageKey: "cms/branding/logo/missing.png", sha256: "0".repeat(64) });
  await pool.query("UPDATE cms_settings SET value = $1 WHERE key = 'company.logo'", [missing]);
  const { rows: [run] } = await pool.query("INSERT INTO backup_runs (kind, trigger) VALUES ('FULL','TEST') RETURNING id");
  try {
    assert.deepEqual((await work({ maxRuns: 1 })).map((item) => item.status), ["PARTIAL"]);
    const { rows: [result] } = await pool.query("SELECT verified_at, files_missing FROM backup_runs WHERE id = $1", [run.id]);
    assert.equal(result.files_missing, 1);
    assert.equal(result.verified_at, null);
    assert.equal((await pool.query("SELECT status FROM backup_uploads WHERE run_id = $1", [run.id])).rows[0].status, "VERIFIED");
    ok(await call(tokens.ceo, "POST", `/backup/runs/${run.id}/verify`));
    await work({ maxRuns: 0 });
    assert.equal((await pool.query("SELECT verified_at FROM backup_runs WHERE id = $1", [run.id])).rows[0].verified_at, null);

    // Legacy workers could write a run verification timestamp for this package.
    await pool.query("UPDATE backup_runs SET verified_at = now() WHERE id = $1", [run.id]);
    const status = await call(tokens.ceo, "GET", "/backup");
    ok(status);
    assert.equal(status.body.data.lastVerified, prior.verified_at.toISOString());
    const stepped = await withStepUp(server.baseUrl, tokens.ceo);
    ok(await call(stepped, "POST", `/backup/runs/${run.id}/restore-test`,
      { seconds: 1, tables: 1, rows: 0, filesVerified: 0, target: "Isolated synthetic drill" }), 409);
    await pool.query("UPDATE backup_runs SET created_at = now() - interval '500 days' WHERE id = $1", [prior.id]);
    const plan = await call(tokens.ceo, "GET", "/backup/retention");
    ok(plan);
    assert.ok(plan.body.data.kept.some((item) => item.runId === prior.id));
    assert.ok(!plan.body.data.delete.some((item) => item.runId === prior.id));
  } finally {
    await pool.query("UPDATE cms_settings SET value = $1 WHERE key = 'company.logo'", [value]);
  }
});

test("archive identity: can't sign in, holds only allowlisted read/export permissions, reports respect its scope", async () => {
  const actor = await archiveActor();
  assert.equal(actor.role, "ARCHIVE_SERVICE");
  assert.equal(actor.permissions.size, 0, "starts with nothing");
  const loginAttempt = await login(server.baseUrl, ARCHIVE_EMAIL, "anything");
  assert.notEqual(loginAttempt.status, 200);
  const allowed = allowedArchivePermissions();
  for (const bad of ["gate_pass.approve", "users.view", "roles.manage", "it_authority.approve", "backup.run", "leave.approve", "procurement.purchase", "cms.audit.view"]) assert.ok(!allowed.includes(bad), bad);
  assert.ok(allowed.includes("leave.export") && allowed.includes("procurement.view_prices"));

  const step = await withStepUp(server.baseUrl, tokens.ceo);
  assert.equal((await call(step, "PUT", "/backup/archive-scope", { permissions: ["gate_pass.approve"] })).status, 400, "approval authority refused");
  assert.equal((await call(tokens.ceo, "PUT", "/backup/archive-scope", { permissions: ["leave.export"] })).status !== 200, true, "step-up required");
  ok(await call(step, "PUT", "/backup/archive-scope", { permissions: ["leave.export"], siteId: users.mainSite }));
  assert.equal((await call(step, "PUT", "/backup/archive-scope", { permissions: ["leave.view"] })).status, 400, "a permission no report needs is refused");
  ok(await call(step, "PUT", "/backup/archive-scope", { permissions: ["leave.export"], siteId: users.mainSite }));
  let check = await checkArchiveSelection([{ id: "leave.balances" }], "CONFIDENTIAL");
  assert.deepEqual(check.problems, []);
  check = await checkArchiveSelection([{ id: "leave.balances" }], "INTERNAL");
  assert.match(check.problems[0].problem, /above the archive's allowed level/);
  check = await checkArchiveSelection([{ id: "workforce.compensation" }], "RESTRICTED");
  assert.match(check.problems[0].problem, /doesn't have the permission/);

  // Archive run through the worker with the scoped identity.
  const { rows: [s] } = await pool.query("SELECT revision FROM backup_settings");
  ok(await call(tokens.ceo, "PUT", "/backup/settings", { retentionDays: 90, minVerifiedPoints: 2, notifyOnFailure: true, archiveMaxConfidentiality: "CONFIDENTIAL", archiveReports: [{ id: "leave.balances", filters: {} }], revision: s.revision }));
  ok(await call(tokens.ceo, "POST", "/backup/runs", { kind: "ARCHIVE" }));
  assert.deepEqual((await work({ maxRuns: 1 })).map((r) => r.status), ["COMPLETED"]);
  assert.ok((await pool.query("SELECT 1 FROM report_exports WHERE trigger = 'ARCHIVE' AND status = 'SUCCEEDED' AND user_id = $1", [actor.id])).rowCount, "produced through the report center");

  // Revoking the permission (DENY) makes the next archive fail safely.
  const flip = (effect) => pool.query("UPDATE user_permission_overrides SET effect = $2 WHERE user_id = $1 AND permission_id = (SELECT id FROM permissions WHERE code = 'leave.export')", [actor.id, effect]);
  await flip("DENY");
  try {
    assert.equal((await call(tokens.ceo, "POST", "/backup/runs", { kind: "ARCHIVE" })).status, 409);
  } finally { await flip("GRANT"); }
});

test("scheduler: due once even with concurrent ticks; missed slots run once; failures retry then alert; disabled modules skip; signed trigger only", async () => {
  await tick({ now: new Date() });
  const past = new Date(Date.now() - 21 * 86_400_000);
  await pool.query("UPDATE job_schedules SET enabled = true, next_due_at = $1, revision = revision + 1 WHERE job = 'backup.full'", [past]);
  const [a, b] = await Promise.all([tick(), tick()]);
  assert.equal([...a, ...b].filter((r) => r.job === "backup.full").length, 1, "one run for one slot");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM backup_runs WHERE idempotency_key LIKE 'schedule:FULL:%'")).rows[0].n, 1, "three missed weeks → one catch-up run");
  const { rows: [sch] } = await pool.query("SELECT next_due_at FROM job_schedules WHERE job = 'backup.full'");
  assert.ok(new Date(sch.next_due_at) > new Date(), "moved to the next future slot");
  await pool.query("UPDATE backup_runs SET status = 'CANCELLED' WHERE idempotency_key LIKE 'schedule:FULL:%'");
  await pool.query("UPDATE job_schedules SET enabled = false WHERE job = 'backup.full'");

  // A failing job retries with backoff, then records FAILED and alerts.
  const failing = { id: "test.failing-job", module: "notifications", run: async () => { throw new Error("synthetic"); } };
  JOBS.push(failing);
  try {
    await pool.query("INSERT INTO job_schedules (job, cadence, interval_minutes, timezone, enabled, next_due_at, max_attempts) VALUES ($1,'INTERVAL',60,'Asia/Karachi',true,now() - interval '1 minute',2)", [failing.id]);
    await tick();
    let { rows: [f] } = await pool.query("SELECT * FROM job_schedules WHERE job = $1", [failing.id]);
    assert.equal(f.last_status, "FAILED"); assert.equal(f.consecutive_failures, 1); assert.ok(f.retry_at);
    await tick({ now: new Date(new Date(f.retry_at).getTime() + 1000) });
    ({ rows: [f] } = await pool.query("SELECT * FROM job_schedules WHERE job = $1", [failing.id]));
    assert.equal(f.retry_at, null, "gave up after max attempts");
    assert.ok((await pool.query("SELECT 1 FROM notification_outbox WHERE event_type = 'SCHEDULED_JOB_FAILED'")).rowCount);
  } finally {
    JOBS.splice(JOBS.indexOf(failing), 1);
    await pool.query("DELETE FROM job_schedules WHERE job = $1", [failing.id]);
  }

  await pool.query("INSERT INTO module_states (module_id, site_id, state, reason) VALUES ('backup', NULL, 'DISABLED', 'synthetic')");
  try {
    await pool.query("UPDATE job_schedules SET enabled = true, next_due_at = now() - interval '1 minute' WHERE job = 'backup.overdue-check'");
    const r = await tick();
    assert.equal(r.find((x) => x.job === "backup.overdue-check").skipped, "module unavailable");
    assert.equal((await call(tokens.ceo, "GET", "/backup")).status, 503, "admin screens follow the module state");
    assert.equal((await call(tokens.hr, "GET", "/notifications")).status, 200, "unrelated notifications keep working");
  } finally {
    await pool.query("DELETE FROM module_states");
    await pool.query("UPDATE job_schedules SET enabled = false WHERE job = 'backup.overdue-check'");
  }

  const post = (headers, body = "") => fetch(`${server.baseUrl}/api/v1/system/jobs/tick`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: body || undefined });
  process.env.JOB_RUNNER_TOKEN = "t".repeat(48);
  try {
    assert.equal((await post({ Cookie: tokens.ceo, Origin: "http://localhost:5173" })).status, 404, "a user session can't trigger the scheduler");
    const sig = signRequest("", process.env.JOB_RUNNER_TOKEN);
    const headers = { "X-ESDMS-Timestamp": sig.timestamp, "X-ESDMS-Nonce": sig.nonce, "X-ESDMS-Signature": sig.signature };
    assert.equal((await post(headers)).status, 200);
    assert.equal((await post(headers)).status, 404, "replay refused");
    const stale = signRequest("", process.env.JOB_RUNNER_TOKEN, { timestamp: String(Date.now() - 10 * 60_000) });
    assert.equal((await post({ "X-ESDMS-Timestamp": stale.timestamp, "X-ESDMS-Nonce": stale.nonce, "X-ESDMS-Signature": stale.signature })).status, 404, "stale refused");
    const forged = signRequest("", "x".repeat(48));
    assert.equal((await post({ "X-ESDMS-Timestamp": forged.timestamp, "X-ESDMS-Nonce": forged.nonce, "X-ESDMS-Signature": forged.signature })).status, 404);
  } finally {
    delete process.env.JOB_RUNNER_TOKEN;
  }
  const sig = signRequest("", "t".repeat(48));
  assert.equal((await post({ "X-ESDMS-Timestamp": sig.timestamp, "X-ESDMS-Nonce": sig.nonce, "X-ESDMS-Signature": sig.signature })).status, 404, "disabled without a token");
});

test("retention: dry run first; deletes only old ESDMS packages; keeps the newest verified backups and unrelated files", async () => {
  const dest = (await pool.query("SELECT id FROM backup_destinations WHERE label = 'Primary'")).rows[0].id;
  await fs.writeFile(path.join(destRoot, "primary", "company-notes.txt"), "not ours");
  await fs.mkdir(path.join(destRoot, "primary", "esdms-full-not-a-real-name"), { recursive: true });
  // Make every existing run old.
  await pool.query("UPDATE backup_runs SET created_at = now() - interval '400 days'");
  const { rows: [s] } = await pool.query("SELECT revision FROM backup_settings");
  ok(await call(tokens.ceo, "PUT", "/backup/settings", { retentionDays: 90, minVerifiedPoints: 1, notifyOnFailure: true, archiveMaxConfidentiality: "CONFIDENTIAL", archiveReports: [{ id: "leave.balances", filters: {} }], revision: s.revision }));
  const plan = (await call(tokens.ceo, "GET", "/backup/retention")).body.data;
  assert.ok(plan.kept.some((k) => /newest verified/.test(k.reason)), "the newest verified full backup is protected");
  const before = (await fs.readdir(path.join(destRoot, "primary"))).length;
  assert.equal((await call(tokens.ceo, "POST", "/backup/retention/apply")).status !== 200, true, "applying needs step-up");
  const step = await withStepUp(server.baseUrl, tokens.ceo);
  const applied = (await call(step, "POST", "/backup/retention/apply")).body.data;
  assert.equal(applied.deleted, plan.delete.length);
  const after = await fs.readdir(path.join(destRoot, "primary"));
  assert.ok(after.includes("company-notes.txt") && after.includes("esdms-full-not-a-real-name"), "unrelated files untouched");
  assert.equal(after.length, before - plan.delete.length);
  assert.ok((await pool.query("SELECT 1 FROM governance_audit_log WHERE action = 'BACKUP_RETENTION_APPLIED'")).rowCount);
  assert.ok((await pool.query("SELECT count(*)::int AS n FROM backup_runs")).rows[0].n > 0, "run history is kept");
  assert.ok(dest);
});

test("administration: authorization, no secrets, single queued run per kind, honest overview", async () => {
  for (const t of [tokens.employee, tokens.hr, tokens.um]) assert.equal((await call(t, "GET", "/backup")).status, 403);
  const o = await call(tokens.ceo, "GET", "/backup");
  ok(o);
  const text = JSON.stringify(o.body);
  assert.ok(!text.includes("esdms_backup") && !text.includes(backupUrl) && !text.includes(keys.publicKey.slice(25, 60)), "no credentials or keys");
  assert.ok(o.body.data.warnings.some((w) => /restore-tested/.test(w)), "says no restore test yet");
  ok(await call(tokens.ceo, "POST", "/backup/runs", { kind: "DATABASE_ONLY" }));
  assert.equal((await call(tokens.ceo, "POST", "/backup/runs", { kind: "DATABASE_ONLY" })).status, 409);
  await work({ maxRuns: 1 });
  assert.equal((await call(tokens.ceo, "POST", "/backup/destinations", { provider: "local", label: "x", folder: "x" })).status !== 200, true, "adding a destination needs step-up");
  const step = await withStepUp(server.baseUrl, tokens.ceo);
  assert.equal((await call(step, "POST", "/backup/destinations", { provider: "local", label: "Bad", folder: "../escape" })).status, 400);
  assert.equal((await call(step, "POST", "/backup/destinations", { provider: "dropbox", label: "Dropbox", folder: "ESDMS-Backups" })).status, 409, "a provider must be connected first");
  const run = (await call(tokens.ceo, "GET", "/backup/runs?kind=FULL")).body.data.find((r) => r.status === "COMPLETED");
  ok(await call(step, "POST", `/backup/runs/${run.id}/restore-test`, { seconds: 4.2, tables: 110, rows: 1000, filesVerified: 1, target: "isolated restore cluster" }));
  assert.ok((await call(tokens.ceo, "GET", "/backup")).body.data.lastRestoreTest);
  const dl = await fetch(`${server.baseUrl}/api/v1/backup/runs/${run.id}/download`, { headers: { Cookie: step, Origin: "http://localhost:5173" } });
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("content-type"), "application/zip");
  assert.equal((await call(tokens.hr, "GET", `/backup/runs/${run.id}/download`)).status, 403);
  assert.ok((await pool.query("SELECT 1 FROM governance_audit_log WHERE action = 'BACKUP_DOWNLOADED'")).rowCount);
  const actions = (await call(tokens.ceo, "GET", "/actions?module=backup")).body.data;
  assert.ok(Array.isArray(actions.items));
});

test("cloud destinations (mocked HTTP): chunked uploads, retries with Retry-After, error classes, host checks, ESDMS-only listing", async () => {
  const dir = path.join(tmp, "cloudpkg");
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "database.enc"), crypto.randomBytes(11 * 1024 * 1024));
  await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ format: "ESDMS-BACKUP" }));
  const parts = await partHashes(dir, [{ file: "database.enc" }]);
  const name = "esdms-full-20261210T020000Z-11111111-2222-3333-4444-555555555555";
  const res = (status, body = {}, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

  // Dropbox: >8 MiB goes through an upload session; verification by content hash.
  const calls = [];
  const dropbox = new DropboxDestination({ token: "t", folder: "ESDMS-Backups", sleep: sleep0, fetchImpl: async (url, opts) => {
    calls.push(url.replace("https://", "").split("/").slice(2).join("/"));
    if (url.endsWith("upload_session/start")) return res(200, { session_id: "s1" });
    if (url.endsWith("files/get_metadata")) return res(200, { size: parts[0].bytes, content_hash: parts[0].dropboxHash });
    if (url.endsWith("files/list_folder")) return res(200, { entries: [{ ".tag": "folder", name }, { ".tag": "folder", name: "Family photos" }, { ".tag": "file", name: "notes.txt" }] });
    return res(200, {});
  } });
  await dropbox.putPackage(name, dir, [{ file: "database.enc" }]);
  assert.ok(calls.includes("files/upload_session/start") && calls.includes("files/upload_session/finish"));
  assert.equal(await dropbox.verifyPackage(name, [parts[0]]), true);
  assert.deepEqual((await dropbox.listPackages()).map((p) => p.ref), [name], "only ESDMS packages are listed");
  await assert.rejects(dropbox.removePackage("Family photos"), /Not an ESDMS backup package name/);

  // Google: resumable session; 308 = keep going; 429 with Retry-After retried.
  let puts = 0; let throttled = false; const waits = [];
  const google = new GoogleDriveDestination({ token: "t", folder: "ESDMS-Backups", sleep: async (ms) => waits.push(ms), fetchImpl: async (url, opts) => {
    if (url.includes("/upload/drive/v3/files?uploadType=resumable")) return res(200, {}, { location: "https://www.googleapis.com/upload/drive/v3/files?upload_id=abc" });
    if (url.includes("upload_id=abc")) {
      if (!throttled) { throttled = true; return res(429, {}, { "retry-after": "2" }); }
      puts += 1;
      const range = opts.headers["Content-Range"];
      return range && !range.endsWith(`-${parts[0].bytes - 1}/${parts[0].bytes}`) ? new Response(null, { status: 308 }) : res(200, { id: "f" });
    }
    if (url.includes("files?q=")) return res(200, { files: [{ id: "folder1", name, size: String(parts[0].bytes), md5Checksum: parts[0].md5 }] });
    return res(200, { id: "folder1" });
  } });
  await google.putPackage(name, dir, [{ file: "database.enc" }]);
  assert.equal(puts, 2, "two 8 MiB chunks");
  assert.deepEqual(waits, [2000], "Retry-After honoured");

  // OneDrive: fragments are multiples of 320 KiB; upload URL host checked.
  const sizes = [];
  const onedrive = new OneDriveDestination({ token: "t", folder: "ESDMS-Backups", sleep: sleep0, fetchImpl: async (url, opts) => {
    if (url.endsWith(":/createUploadSession")) return res(200, { uploadUrl: "https://contoso.sharepoint.com/upload/xyz" });
    if (url.startsWith("https://contoso.sharepoint.com/")) { sizes.push(Number(opts.headers["Content-Length"])); assert.equal(opts.headers.Authorization, undefined, "pre-authorized URL gets no token"); return res(202, {}); }
    return res(200, {});
  } });
  await onedrive.putPackage(name, dir, [{ file: "database.enc" }]);
  assert.ok(sizes.slice(0, -1).every((s) => s % (320 * 1024) === 0) && sizes.reduce((a, b) => a + b, 0) === parts[0].bytes);
  const evil = new OneDriveDestination({ token: "t", folder: "ESDMS-Backups", sleep: sleep0, fetchImpl: async (url) => (url.endsWith(":/createUploadSession") ? res(200, { uploadUrl: "https://attacker.example.com/u" }) : res(200, {})) });
  await assert.rejects(evil.putPackage(name, dir, [{ file: "database.enc" }]), /Unexpected upload session|unexpected provider address/);

  // Error classes.
  const classify = async (status) => {
    const http = makeHttp({ allowHost: () => true, sleep: sleep0, maxRetries: 1, fetchImpl: async () => res(status, {}) });
    try { await http("https://api.dropboxapi.com/x"); } catch (e) { return e.kind; }
  };
  assert.equal(await classify(401), "AUTH");
  assert.equal(await classify(507), "QUOTA");
  assert.equal(await classify(429), "THROTTLED");
  assert.equal(await classify(500), "PROVIDER");
  const net = makeHttp({ allowHost: () => true, sleep: sleep0, maxRetries: 2, fetchImpl: async () => { throw new TypeError("offline"); } });
  await assert.rejects(net("https://api.dropboxapi.com/x"), (e) => e instanceof DestinationError && e.kind === "NETWORK", "interrupted transfer is retried then reported");

  // Local destination path safety.
  assert.throws(() => new LocalDestination({ root: destRoot, folder: "../../etc" }), /inside the destination root/);
});


test("legacy incomplete timestamps cannot suppress overdue reminders or Action Center recovery warnings", async () => {
  const prior = (await pool.query("SELECT id,verified_at FROM backup_runs WHERE kind='FULL' AND summary->'complete'='true'::jsonb AND verified_at IS NOT NULL")).rows;
  let fixture;
  try {
    await pool.query("UPDATE backup_runs SET verified_at=now()-interval '9 days' WHERE id=ANY($1::uuid[])",[prior.map(r=>r.id)]);
    fixture=(await pool.query("INSERT INTO backup_runs(kind,trigger,status,summary,verified_at) VALUES('FULL','TEST','PARTIAL',$1,now()) RETURNING id",[JSON.stringify({complete:false})])).rows[0].id;
    const { overdueCheck }=await import("../src/modules/backup/backup.jobs.js");
    assert.equal((await overdueCheck({today:"synthetic-overdue"})).overdue,true);
    const { providers }=await import("../src/modules/backup/backup.actions.js");
    assert.ok((await providers.find(p=>p.id==='backup.overdue').list()).some(x=>x.id==='backup:overdue'));
    await pool.query("UPDATE backup_runs SET summary=$2 WHERE id=$1",[fixture,JSON.stringify({complete:true})]);
    assert.equal((await overdueCheck({today:"synthetic-overdue"})).overdue,false,"complete data with one verified destination remains usable despite another destination failure");
  } finally {
    for(const row of prior)await pool.query("UPDATE backup_runs SET verified_at=$2 WHERE id=$1",[row.id,row.verified_at]);
    if(fixture)await pool.query("UPDATE backup_runs SET verified_at=NULL,status='FAILED' WHERE id=$1",[fixture]);
  }
});
