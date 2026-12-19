import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { BackupCryptoError, decryptFile, unwrapDataKey } from "./backup-crypto.js";
import { BackupGenerationError, runTool, verifyPackageDir } from "./backup-generator.js";

// Isolated restore (docs/v2/BACKUP.md §8). Used only from the operator CLI
// (scripts/backup-restore.js) with the custodian's private key. There is no
// HTTP restore endpoint, and this library refuses any target that isn't an
// empty, explicitly named restore database on a local isolated cluster.

export class RestoreError extends Error {}

// Production, staging and the shared Homebrew cluster (5432) are refused;
// so is any non-empty database. Production recovery follows the manual,
// two-person runbook instead (BACKUP.md §8.2).
export async function assertIsolatedTarget(targetUrl) {
  let u;
  try { u = new URL(targetUrl); } catch { throw new RestoreError("The restore target isn't a valid PostgreSQL URL."); }
  if (!["postgresql:", "postgres:"].includes(u.protocol) || u.search || u.hash) {
    throw new RestoreError("Use a PostgreSQL URL without query parameters or fragments.");
  }
  const db = u.pathname.slice(1);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) throw new RestoreError("Restores are only allowed into a local isolated cluster.");
  if ((u.port || "5432") === "5432") throw new RestoreError("Refusing the default PostgreSQL port (the shared cluster). Use the isolated restore cluster.");
  if (!/^esdms_restore[a-z0-9_]*$/.test(db)) throw new RestoreError("The restore database name must start with esdms_restore.");
  const client = new pg.Client({ connectionString: targetUrl });
  await client.connect();
  try {
    await assertRestoreTargetContents(client);
  } finally {
    await client.end();
  }
}

// The checks that need a connection, on the target's own connection: an empty
// database (no tables, no other application schema) on a cluster that hosts
// nothing but restore databases.
export async function assertRestoreTargetContents(client) {
  const { rows: [{ n }] } = await client.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'");
  if (n > 0) throw new RestoreError("The restore database isn't empty. Restore only into a new, empty database.");
  const { rows: unexpected } = await client.query(
    "SELECT 1 FROM pg_namespace WHERE nspname <> 'public' AND nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%' LIMIT 1");
  if (unexpected.length) throw new RestoreError("The restore database contains an existing application schema.");
  const { rows: others } = await client.query("SELECT datname FROM pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres') AND datname !~ '^esdms_restore'");
  if (others.length) throw new RestoreError("The target cluster hosts other databases; use the dedicated restore cluster.");
}

function pgEnv(url) {
  const u = new URL(url);
  return { PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)) };
}

// Decrypts and fully authenticates the package into `work`. Returns the
// manifest. A wrong key, damaged part or incomplete manifest throws.
export async function openPackage(dir, privateKeyText, work) {
  const info = await verifyPackageDir(dir).catch((e) => { throw new RestoreError(e.message); });
  let dataKey;
  try { dataKey = unwrapDataKey(info.keys, privateKeyText, info.backupId); } catch (e) { throw new RestoreError(e.message); }
  try {
    const out = {};
    for (const p of info.parts) {
      out[p.name] = path.join(work, `${p.name}.plain`);
      await decryptFile(path.join(dir, p.file), out[p.name], { dataKey, backupId: info.backupId, part: p.name });
    }
    const manifest = JSON.parse(await fs.readFile(out.manifest, "utf8"));
    if (manifest.backupId !== info.backupId || manifest.kind !== info.kind) throw new RestoreError("The manifest doesn't belong to this package.");
    if (manifest.kind !== "ARCHIVE" && (!manifest.database?.tables || !manifest.database?.migration || !out.database)) throw new RestoreError("The manifest is incomplete.");
    if (manifest.kind === "FULL" && (!Array.isArray(manifest.files) || !out.files)) throw new RestoreError("The manifest is incomplete (no file list).");
    if (manifest.kind === "FULL" && (manifest.complete !== true || manifest.files.some((file) => file.status !== "OK"))) {
      throw new RestoreError("This full backup is incomplete and cannot be restored.");
    }
    return { info, manifest, paths: out };
  } catch (e) {
    throw e instanceof RestoreError ? e : new RestoreError(e instanceof BackupCryptoError ? e.message : "The package couldn't be opened.");
  } finally {
    dataKey.fill(0);
  }
}

// The code being used for recovery must know every migration in the backup.
export async function assertCompatible(manifest, migrationsDir) {
  const known = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith(".js")).map((f) => f.replace(/\.js$/, ""));
  if (!known.includes(manifest.database.migration)) throw new RestoreError(`This code doesn't know the backup's migration ${manifest.database.migration}. Check out a revision at or after ${manifest.appRevision ?? "the backup's revision"}.`);
  return { newerMigrations: known.filter((m) => m > manifest.database.migration).length };
}

export async function restoreDatabase(targetOwnerUrl, dumpPath, manifest) {
  const client = new pg.Client({ connectionString: targetOwnerUrl });
  await client.connect();
  try {
    for (const role of manifest.database.policyRoles ?? []) {
      if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new RestoreError("Invalid role name in the manifest.");
      const { rowCount } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      // LOGIN without a password (cannot authenticate) and no privileges:
      // provisioning accepts it and sets the password and grants.
      if (!rowCount) await client.query(`CREATE ROLE ${pg.escapeIdentifier(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
    }
    for (const ext of manifest.database.extensions ?? []) {
      if (!/^[a-z0-9_]+$/.test(ext)) throw new RestoreError("Invalid extension name in the manifest.");
      await client.query(`CREATE EXTENSION IF NOT EXISTS ${pg.escapeIdentifier(ext)}`);
    }
  } finally {
    await client.end();
  }
  // The dump (--schema=public) re-creates schema public, which every new
  // database already has (and which now holds the extensions): drop just
  // that entry from the restore list.
  const listFile = `${dumpPath}.list`;
  const { stdout } = await runTool("pg_restore", ["--list", dumpPath], {});
  await fs.writeFile(listFile, stdout.split("\n").filter((l) => !/ SCHEMA - public /.test(l) && !/ COMMENT - SCHEMA public /.test(l)).join("\n"), { mode: 0o600 });
  try {
    await runTool("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", "--single-transaction", `--use-list=${listFile}`, `--dbname=${pgEnv(targetOwnerUrl).PGDATABASE}`, dumpPath], pgEnv(targetOwnerUrl));
  } catch (e) {
    throw new RestoreError(e instanceof BackupGenerationError ? "pg_restore failed; the database was left empty (single transaction)." : "pg_restore failed.");
  }
}

// Writes every verified object back under its storage key (local storage)
// or, for objects that lived with a cloud provider, into recovered-cloud/
// with an index for re-registration (BACKUP.md §8.1 step 8).
export async function restoreFiles(manifest, bundlePath, storageDir) {
  const root = path.resolve(storageDir);
  const fh = await fs.open(bundlePath, "r");
  const recovered = [];
  let written = 0;
  try {
    for (const f of manifest.files.filter((x) => x.status === "OK")) {
      const buf = Buffer.alloc(f.bytes);
      await fh.read(buf, 0, f.bytes, f.offset);
      if (crypto.createHash("sha256").update(buf).digest("hex") !== f.sha256) throw new RestoreError("A restored file failed its checksum.");
      let target;
      if (f.provider === "cloud") {
        if (!/^cloud:[0-9a-f-]{36}$/.test(f.storageKey)) throw new RestoreError("Invalid cloud reference in the manifest.");
        target = path.join(root, "recovered-cloud", `${f.storageKey.slice(6)}.bin`);
        recovered.push({ storageKey: f.storageKey, file: path.relative(root, target), sha256: f.sha256, bytes: f.bytes });
      } else {
        // Same rule as LocalStorageProvider: a relative key that stays inside the root.
        if (path.isAbsolute(f.storageKey) || f.storageKey.includes("\0")) throw new RestoreError("Unsafe storage key in the manifest.");
        target = path.resolve(root, f.storageKey);
        if (!target.startsWith(`${root}${path.sep}`)) throw new RestoreError("Unsafe storage key in the manifest.");
      }
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, buf, { mode: 0o600, flag: "wx" });
      written += 1;
    }
  } finally {
    await fh.close();
  }
  if (recovered.length) await fs.writeFile(path.join(root, "recovered-cloud", "index.json"), JSON.stringify(recovered, null, 2), { mode: 0o600 });
  return { written, recoveredCloud: recovered.length };
}

// A restored copy must never act on the outside world from history.
export async function neutralize(targetOwnerUrl) {
  const client = new pg.Client({ connectionString: targetOwnerUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const outbox = await client.query("UPDATE notification_outbox SET status = 'VOID', last_error = 'restored copy' WHERE status IN ('PENDING','PROCESSING')");
    const cloud = await client.query("UPDATE cloud_storage_connections SET status = 'disconnected', credentials = NULL, revision = revision + 1 WHERE status <> 'disconnected' OR credentials IS NOT NULL");
    const schedules = await client.query("UPDATE job_schedules SET enabled = false WHERE enabled");
    const push = await client.query("UPDATE push_subscriptions SET revoked_at = now() WHERE revoked_at IS NULL");
    const sessions = await client.query("UPDATE users SET session_version = session_version + 1");
    const runs = await client.query("UPDATE backup_runs SET status = 'CANCELLED', error = 'restored copy', finished_at = now() WHERE status IN ('QUEUED','RUNNING','UPLOADING','VERIFYING')");
    await client.query("COMMIT");
    return { outboxVoided: outbox.rowCount, connectionsDisconnected: cloud.rowCount, schedulesDisabled: schedules.rowCount,
      backupRunsCancelled: runs.rowCount, pushSubscriptionsRevoked: push.rowCount, accountSessionsRevoked: sessions.rowCount };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw new RestoreError(`Couldn't neutralize side effects: ${e.code ?? "error"}.`);
  } finally {
    await client.end();
  }
}

// Row counts must match the manifest (neutralization changes values, not
// counts); every OK file must be present with its checksum.
export async function verifyRestore(targetUrl, manifest, storageDir) {
  const client = new pg.Client({ connectionString: targetUrl });
  await client.connect();
  const mismatches = [];
  try {
    for (const [table, expected] of Object.entries(manifest.database.tables)) {
      const { rows: [{ n }] } = await client.query(`SELECT count(*)::bigint AS n FROM public.${pg.escapeIdentifier(table)}`);
      if (String(n) !== String(expected)) mismatches.push({ table, expected: String(expected), actual: String(n) });
    }
  } finally {
    await client.end();
  }
  let filesOk = 0;
  for (const f of (manifest.files ?? []).filter((x) => x.status === "OK")) {
    const relative = f.provider === "cloud" ? path.join("recovered-cloud", `${f.storageKey.slice(6)}.bin`) : f.storageKey;
    const bytes = await fs.readFile(path.join(storageDir, relative)).catch(() => null);
    if (bytes && crypto.createHash("sha256").update(bytes).digest("hex") === f.sha256) filesOk += 1;
    else mismatches.push({ file: f.source, ref: f.ref });
  }
  return { tables: Object.keys(manifest.database.tables).length, filesOk, mismatches };
}

export const tempWork = async () => {
  const dir = await fs.mkdtemp(path.join(process.env.BACKUP_WORK_DIR || os.tmpdir(), "esdms-restore-"));
  await fs.chmod(dir, 0o700);
  return dir;
};
