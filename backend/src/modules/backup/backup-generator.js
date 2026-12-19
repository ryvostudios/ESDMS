import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { encryptFile, FORMAT, sha256File, VERSION, wrapDataKey } from "./backup-crypto.js";

// Disaster-recovery package generation (docs/v2/BACKUP.md §4–5). Runs only
// in the backup worker with the dedicated backup identity
// (BACKUP_DATABASE_URL); the API process never has it.
//
// One REPEATABLE READ snapshot: pg_dump --snapshot dumps it, and the list of
// referenced private files is read from the very same snapshot, so the
// database and its files describe one moment. Plaintext only ever exists in
// a mode-700 work directory that is removed afterwards.

// Every place a business row references a stored object, with the checksum
// recorded when it was stored.
export const FILE_REFERENCES = `
  SELECT 'gate_pass_files' AS source, id::text AS ref, storage_key, checksum_sha256, size_bytes FROM gate_pass_files
  UNION ALL SELECT 'employee_documents', id::text, storage_key, checksum_sha256, size_bytes FROM employee_documents
  UNION ALL SELECT 'employee_profile_photos', id::text, storage_key, checksum_sha256, size_bytes FROM employee_profile_photos
  UNION ALL SELECT 'employee_contracts', id::text, storage_key, checksum_sha256, size_bytes FROM employee_contracts WHERE storage_key IS NOT NULL
  UNION ALL SELECT 'procurement_documents', id::text, storage_key, checksum_sha256, size_bytes FROM procurement_documents
  UNION ALL SELECT 'leave_request_attachments', id::text, storage_key, checksum_sha256, size_bytes FROM leave_request_attachments
  UNION ALL SELECT 'attendance_correction_attachments', id::text, storage_key, checksum_sha256, size_bytes FROM attendance_correction_attachments
  UNION ALL SELECT 'cms_settings', key, value::jsonb->>'storageKey', value::jsonb->>'sha256', NULL FROM cms_settings
    WHERE key IN ('company.logo','company.app_icon') AND value ~ '^\\s*\\{'`;

export class BackupGenerationError extends Error {
  constructor(message, stage) { super(message); this.stage = stage; }
}

function pgEnv(url) {
  const u = new URL(url);
  // Credentials go through the environment, never the command line.
  return { PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)), PGSSLMODE: u.searchParams.get("sslmode") ?? "prefer", PGCONNECT_TIMEOUT: "15" };
}

// Runs a PostgreSQL client tool without a shell. stderr is kept only to
// classify the failure; it's never logged or returned verbatim.
export function runTool(command, args, env, { timeoutMs = 6 * 3600_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (d) => { if (stdout.length < 4_000_000) stdout += d; });
    child.stderr.on("data", (d) => { if (stderr.length < 20_000) stderr += d; });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("error", () => { clearTimeout(timer); reject(new BackupGenerationError(`${command} is not available on this machine.`, "tool")); });
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve({ stdout, stderr }) : reject(Object.assign(new BackupGenerationError(`${command} failed (exit ${code}).`, "tool"), { stderr })); });
  });
}

async function workDir(base = process.env.BACKUP_WORK_DIR || os.tmpdir()) {
  const dir = await fs.mkdtemp(path.join(base, "esdms-backup-"));
  await fs.chmod(dir, 0o700);
  return dir;
}

// kind FULL: database + every referenced file. DATABASE_ONLY: database only
// (never presented as a complete recovery point).
export async function generateRecoveryPackage({ kind, backupDatabaseUrl, recipients, storage, appRevision, outDir, onStage = async () => {} }) {
  if (!backupDatabaseUrl) throw new BackupGenerationError("The backup database identity (BACKUP_DATABASE_URL) isn't configured for this worker.", "config");
  if (!recipients?.length) throw new BackupGenerationError("No recovery public key (BACKUP_RECIPIENT_PUBLIC_KEYS) is configured.", "config");
  const backupId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const work = await workDir();
  const client = new pg.Client({ connectionString: backupDatabaseUrl, application_name: "esdms-backup" });
  const parts = [];
  try {
    await onStage("snapshot");
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [{ snapshot }] } = await client.query("SELECT pg_export_snapshot() AS snapshot");
    const { rows: [mig] } = await client.query("SELECT (SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1) AS latest, (SELECT count(*)::int FROM pgmigrations) AS count");
    const { rows: ext } = await client.query("SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY 1");
    const { rows: tables } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
    // Roles named by RLS policies; the restore pre-creates them (NOLOGIN)
    // and provisioning then configures them. Never their passwords.
    const { rows: policyRoles } = await client.query("SELECT DISTINCT r AS role FROM pg_policies, unnest(roles) r WHERE schemaname = 'public' AND r <> 'public' ORDER BY 1");
    const counts = {};
    for (const { tablename } of tables) counts[tablename] = (await client.query(`SELECT count(*)::bigint AS n FROM public.${pg.escapeIdentifier(tablename)}`)).rows[0].n;
    const references = kind === "FULL" ? (await client.query(FILE_REFERENCES)).rows : [];

    await onStage("database");
    const dumpPath = path.join(work, "database.dump");
    await runTool("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--schema=public", `--snapshot=${snapshot}`, `--file=${dumpPath}`], pgEnv(backupDatabaseUrl));
    await client.query("COMMIT");
    const dumpBytes = (await fs.stat(dumpPath)).size;
    if (dumpBytes < 1024) throw new BackupGenerationError("The database dump is empty or incomplete.", "database");
    // Structural check: the archive's table of contents must be readable and
    // list every table we counted.
    const { stdout: toc } = await runTool("pg_restore", ["--list", dumpPath], {});
    const missingTables = tables.filter(({ tablename }) => !toc.includes(` TABLE DATA public ${tablename} `));
    if (missingTables.length) throw new BackupGenerationError(`The dump is missing ${missingTables.length} table(s).`, "database");

    // Files, from the snapshot's references: read through the routed storage
    // (every historical provider) and verified against the recorded checksum.
    await onStage("files");
    const files = [];
    const seen = new Set();
    const bundlePath = path.join(work, "files.bundle");
    const bundle = await fs.open(bundlePath, "wx", 0o600);
    let offset = 0;
    try {
      for (const r of references) {
        if (!r.storage_key || seen.has(r.storage_key)) continue;
        seen.add(r.storage_key);
        const entry = { n: files.length, source: r.source, ref: r.ref, storageKey: r.storage_key, provider: r.storage_key.startsWith("cloud:") ? "cloud" : "primary",
          expectedSha256: r.checksum_sha256 ?? null, expectedBytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes) };
        try {
          const bytes = await storage.read(r.storage_key);
          const sha = crypto.createHash("sha256").update(bytes).digest("hex");
          if ((entry.expectedSha256 && sha !== entry.expectedSha256) || (entry.expectedBytes !== null && bytes.length !== entry.expectedBytes)) {
            files.push({ ...entry, status: "CHECKSUM_MISMATCH" });
            continue;
          }
          await bundle.write(bytes);
          files.push({ ...entry, status: "OK", offset, bytes: bytes.length, sha256: sha });
          offset += bytes.length;
        } catch {
          files.push({ ...entry, status: "MISSING" });
        }
      }
    } finally {
      await bundle.close();
    }
    const missing = files.filter((f) => f.status !== "OK");

    await onStage("encrypting");
    const dataKey = crypto.randomBytes(32);
    const manifest = {
      format: FORMAT, version: VERSION, backupId, kind, createdAt, appRevision: appRevision ?? null,
      database: { migration: mig.latest, migrationCount: mig.count, extensions: ext.map((e) => e.extname), policyRoles: policyRoles.map((r) => r.role), tables: counts, dumpBytes, format: "pg_dump custom", schema: "public" },
      files, complete: kind === "FULL" && missing.length === 0,
    };
    const manifestPath = path.join(work, "manifest.json");
    await fs.writeFile(manifestPath, JSON.stringify(manifest), { mode: 0o600, flag: "wx" });
    await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
    for (const [name, source] of [["manifest", manifestPath], ["database", dumpPath], ...(kind === "FULL" ? [["files", bundlePath]] : [])]) {
      const file = `${name}.enc`;
      const r = await encryptFile(source, path.join(outDir, file), { dataKey, backupId, part: name });
      parts.push({ name, file, cipherBytes: r.cipherBytes, cipherSha256: r.cipherSha256 });
    }
    const packageInfo = { format: FORMAT, version: VERSION, backupId, kind, createdAt, complete: manifest.complete,
      keys: wrapDataKey(dataKey, recipients, backupId), parts, migration: mig.latest };
    dataKey.fill(0);
    await fs.writeFile(path.join(outDir, "package.json"), JSON.stringify(packageInfo, null, 2), { mode: 0o600, flag: "wx" });
    return {
      backupId, packageInfo,
      summary: { complete: manifest.complete, migration: mig.latest, migrationCount: mig.count, tables: Object.keys(counts).length,
        rows: Object.values(counts).reduce((a, b) => a + Number(b), 0), files: files.length, filesMissing: missing.length,
        missing: missing.slice(0, 50).map((m) => ({ source: m.source, ref: m.ref, status: m.status })), databaseBytes: dumpBytes, fileBytes: offset },
      sizeBytes: parts.reduce((s, p) => s + p.cipherBytes, 0),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error instanceof BackupGenerationError ? error : new BackupGenerationError("The backup could not be generated.", "generate");
  } finally {
    await client.end().catch(() => {});
    await fs.rm(work, { recursive: true, force: true });
  }
}

// Management archive package: the report ZIP produced by runExport, sealed
// in the same format. `zip` is a Buffer (bounded by the report limits).
export async function packageArchive({ zip, recipients, outDir, manifest }) {
  if (!recipients?.length) throw new BackupGenerationError("No recovery public key (BACKUP_RECIPIENT_PUBLIC_KEYS) is configured.", "config");
  const backupId = crypto.randomUUID();
  const work = await workDir();
  try {
    const zipPath = path.join(work, "archive.zip");
    await fs.writeFile(zipPath, zip, { mode: 0o600, flag: "wx" });
    const manifestPath = path.join(work, "manifest.json");
    await fs.writeFile(manifestPath, JSON.stringify({ format: FORMAT, version: VERSION, backupId, kind: "ARCHIVE", ...manifest }), { mode: 0o600, flag: "wx" });
    const dataKey = crypto.randomBytes(32);
    await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
    const parts = [];
    for (const [name, source] of [["manifest", manifestPath], ["archive", zipPath]]) {
      const r = await encryptFile(source, path.join(outDir, `${name}.enc`), { dataKey, backupId, part: name });
      parts.push({ name, file: `${name}.enc`, cipherBytes: r.cipherBytes, cipherSha256: r.cipherSha256 });
    }
    const packageInfo = { format: FORMAT, version: VERSION, backupId, kind: "ARCHIVE", createdAt: new Date().toISOString(), complete: true, keys: wrapDataKey(dataKey, recipients, backupId), parts };
    dataKey.fill(0);
    await fs.writeFile(path.join(outDir, "package.json"), JSON.stringify(packageInfo, null, 2), { mode: 0o600, flag: "wx" });
    return { backupId, packageInfo, sizeBytes: parts.reduce((s, p) => s + p.cipherBytes, 0) };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

export async function verifyPackageDir(dir) {
  const info = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"));
  if (info.format !== FORMAT || info.version !== VERSION || !Array.isArray(info.parts) || !info.parts.length || !info.keys?.length) throw new BackupGenerationError("The package description is invalid.", "verify");
  for (const p of info.parts) {
    if (!/^[a-z]+\.enc$/.test(p.file)) throw new BackupGenerationError("The package lists an invalid part.", "verify");
    const stat = await fs.stat(path.join(dir, p.file)).catch(() => null);
    if (!stat || stat.size !== p.cipherBytes || (await sha256File(path.join(dir, p.file))) !== p.cipherSha256) throw new BackupGenerationError(`Part ${p.name} is missing or doesn't match its checksum.`, "verify");
  }
  return info;
}
