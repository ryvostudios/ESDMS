import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertCompatible, assertIsolatedTarget, neutralize, openPackage, restoreDatabase, restoreFiles, tempWork, verifyRestore } from "../src/modules/backup/backup-restore.js";

// Isolated restore drill (docs/v2/BACKUP.md §8):
//   RESTORE_DATABASE_URL=<owner URL of an EMPTY esdms_restore* database on the
//   isolated restore cluster> npm run backup:restore -- --package <dir> --key <private-key-file> --storage-dir <empty dir>
// Prints each step with its duration. Refuses production, staging, the
// shared cluster and non-empty targets. Writes the runtime password it set
// to <storage-dir>/../restore-runtime.password (mode 600) for the verification run.
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const packageDir = arg("package"); const keyFile = arg("key"); const storageDir = arg("storage-dir");
const target = process.env.RESTORE_DATABASE_URL;
if (!packageDir || !keyFile || !storageDir || !target) {
  console.error("usage: RESTORE_DATABASE_URL=... npm run backup:restore -- --package <dir> --key <file> --storage-dir <dir>");
  process.exit(2);
}
const timings = [];
async function step(label, fn) {
  const t = performance.now();
  const result = await fn();
  timings.push([label, (performance.now() - t) / 1000]);
  console.log(`✓ ${label} (${((performance.now() - t) / 1000).toFixed(2)} s)`);
  return result;
}
function release(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(backendRoot, "scripts/release-database.js")], { cwd: backendRoot, env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`db:release failed (exit ${code}). ${err.split("\n").filter((l) => /error|refus/i.test(l)).slice(0, 3).join(" ").replace(/postgres(ql)?:\/\/\S+/g, "[url]")}`))));
  });
}

const work = await tempWork();
try {
  const started = performance.now();
  await step("target is an empty isolated restore database", () => assertIsolatedTarget(target));
  const entries = await fs.readdir(storageDir).catch(() => []);
  if (entries.length) throw new Error("The storage directory must be empty.");
  const runtimePasswordFile = path.join(path.dirname(path.resolve(storageDir)), "restore-runtime.password");
  if (await fs.stat(runtimePasswordFile).then(() => true).catch((error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  })) throw new Error("Choose a fresh restore work directory for the runtime credential.");
  const privateKey = await fs.readFile(keyFile, "utf8");
  const { info, manifest, paths } = await step("package integrity, recovery key and decryption", () => openPackage(packageDir, privateKey, work));
  if (manifest.kind === "ARCHIVE") throw new Error("Management archives do not restore a database.");
  console.log(`  backup ${info.backupId} · ${manifest.kind} · created ${manifest.createdAt} · migration ${manifest.database.migration} · complete: ${manifest.complete}`);
  const compat = await step("application and schema compatibility", () => assertCompatible(manifest, path.join(backendRoot, "migrations")));
  await step("database restored (single transaction)", () => restoreDatabase(target, paths.database, manifest));
  const files = manifest.kind === "FULL" ? await step("private files restored and checksummed", () => restoreFiles(manifest, paths.files, storageDir)) : { written: 0 };
  const neutralized = await step("external side effects neutralized", () => neutralize(target));
  const verified = await step("row counts and files verified against the manifest", () => verifyRestore(target, manifest, storageDir));
  if (verified.mismatches.length) throw new Error(`Verification found ${verified.mismatches.length} mismatch(es): ${JSON.stringify(verified.mismatches.slice(0, 5))}`);
  const runtimePassword = crypto.randomBytes(24).toString("hex");
  const runtimeUrl = new URL(target); runtimeUrl.username = "esdms_runtime"; runtimeUrl.password = runtimePassword;
  await step(`roles re-provisioned${compat.newerMigrations ? ` and ${compat.newerMigrations} newer migration(s) applied` : ""} (db:release)`, () =>
    release({ MIGRATION_DATABASE_URL: target, DATABASE_URL: runtimeUrl.toString(), ESDMS_RUNTIME_PASSWORD: runtimePassword }));
  await fs.writeFile(runtimePasswordFile, `${runtimePassword}\n`, { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ backupId: info.backupId, kind: manifest.kind, tables: verified.tables, rows: Object.values(manifest.database.tables).reduce((a, b) => a + Number(b), 0),
    filesRestored: files.written, filesVerified: verified.filesOk, recoveredCloud: files.recoveredCloud ?? 0, neutralized,
    seconds: Number(((performance.now() - started) / 1000).toFixed(2)), steps: Object.fromEntries(timings.map(([k, v]) => [k, Number(v.toFixed(2))])) }, null, 2));
} catch (error) {
  console.error(`✗ Restore stopped: ${error.message}`);
  process.exitCode = 1;
} finally {
  await fs.rm(work, { recursive: true, force: true });
}
