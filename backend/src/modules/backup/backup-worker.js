import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pool from "../../config/database.js";
import { logServerError } from "../../shared/logging/safe-logger.js";
import { notifyCapability } from "../../shared/notifications/notify.js";
import { runExport } from "../../shared/reports/center.service.js";
import { connectionClient } from "../../shared/storage/cloud-store.js";
import { storageService } from "../../shared/storage/storage-service.js";
import { archiveActor, checkArchiveSelection } from "./archive-identity.js";
import { generateRecoveryPackage, packageArchive } from "./backup-generator.js";
import { DestinationError, DropboxDestination, GoogleDriveDestination, LocalDestination, OneDriveDestination, packageName, partHashes } from "./destinations.js";

// Backup worker (docs/v2/BACKUP.md §7). A separate process (npm run
// backup:worker), started by the external scheduler or an operator, with
// BACKUP_DATABASE_URL and the recipient public keys. Runs are claimed with a
// lease; a crashed worker's run is reclaimed after the lease expires and
// retried a bounded number of times. Nothing here runs inside a web request.

const LEASE_MINUTES = 30;
const workerId = `${os.hostname().slice(0, 40)}:${process.pid}`;

export async function openDestination(row, { fetchImpl } = {}) {
  if (row.provider === "local") return new LocalDestination({ root: process.env.BACKUP_LOCAL_DESTINATION_ROOT, folder: row.folder });
  const conn = (await pool.query("SELECT * FROM cloud_storage_connections WHERE id = $1", [row.connection_id])).rows[0];
  if (!conn || conn.status !== "connected" || !conn.credentials) throw new DestinationError("AUTH", "The destination's account isn't connected.");
  const { tokens } = await connectionClient(conn);
  const Cls = { dropbox: DropboxDestination, google_drive: GoogleDriveDestination, onedrive: OneDriveDestination }[row.provider];
  return new Cls({ token: tokens.accessToken, folder: row.folder, fetchImpl });
}

export async function claimRun(owner = workerId) {
  const { rows: [run] } = await pool.query(
    `UPDATE backup_runs SET status = 'RUNNING', stage = 'claimed', lease_owner = $1, lease_until = now() + make_interval(mins => $2),
            attempts = attempts + 1, started_at = COALESCE(started_at, now()), error = NULL
      WHERE id = (SELECT id FROM backup_runs
                   WHERE ((status = 'QUEUED' AND (lease_until IS NULL OR lease_until < now()))
                      OR (status IN ('RUNNING','UPLOADING','VERIFYING') AND lease_until < now()))
                     AND attempts < max_attempts
                   ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING *`, [owner, LEASE_MINUTES]);
  return run ?? null;
}

const setStage = (id, status, stage) => pool.query("UPDATE backup_runs SET status = $2, stage = $3, lease_until = now() + make_interval(mins => $4) WHERE id = $1", [id, status, stage, LEASE_MINUTES]);

async function generate(run, outDir) {
  const recipients = (process.env.BACKUP_RECIPIENT_PUBLIC_KEYS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (run.kind === "ARCHIVE") {
    const { rows: [settings] } = await pool.query("SELECT archive_reports, archive_max_confidentiality FROM backup_settings");
    const { actor, problems } = await checkArchiveSelection(settings.archive_reports, settings.archive_max_confidentiality);
    if (problems.length) throw Object.assign(new Error(`The archive scope isn't valid: ${problems.map((p) => `${p.title ?? p.id ?? ""} ${p.problem}`).join("; ").slice(0, 250)}`), { safe: true });
    const result = await runExport(actor, { format: "ZIP", reports: settings.archive_reports }, { trigger: "ARCHIVE" });
    const pkg = await packageArchive({ zip: result.buffer, recipients, outDir, manifest: { reports: settings.archive_reports.map((r) => r.id), exportReference: result.exportId, createdBy: "archive.service" } });
    return { ...pkg, summary: { complete: true, reports: settings.archive_reports.length, exportReference: result.exportId } };
  }
  return generateRecoveryPackage({ kind: run.kind, backupDatabaseUrl: process.env.BACKUP_DATABASE_URL, recipients, storage: storageService,
    appRevision: process.env.BUILD_REVISION ?? null, outDir, onStage: (stage) => setStage(run.id, "RUNNING", stage) });
}

async function notifyRun(run, eventType, entityType = "BACKUP_RUN") {
  try {
    const { rows: [settings] } = await pool.query("SELECT notify_on_failure FROM backup_settings");
    if (eventType !== "BACKUP_COMPLETED" && !settings?.notify_on_failure) return;
    const { rows: sites } = await pool.query("SELECT DISTINCT site_id FROM users WHERE is_active");
    const client = await pool.connect();
    try {
      for (const { site_id: siteId } of sites) {
        await notifyCapability(client, "backup.view", siteId, { eventType, entityType, entityId: run.id, payload: { kind: run.kind }, key: `${eventType}:${run.id}` });
      }
    } finally { client.release(); }
  } catch (error) {
    logServerError(error, undefined, { operation: "backup.notify" });
  }
}

// One run, start to finish. Returns the final status.
export async function processRun(run, { fetchImpl } = {}) {
  const outRoot = await fs.mkdtemp(path.join(process.env.BACKUP_WORK_DIR || os.tmpdir(), "esdms-pkg-"));
  await fs.chmod(outRoot, 0o700);
  const heartbeat = setInterval(() => pool.query("UPDATE backup_runs SET lease_until = now() + make_interval(mins => $2) WHERE id = $1 AND lease_owner = $3", [run.id, LEASE_MINUTES, workerId]).catch(() => {}), 60_000);
  heartbeat.unref();
  try {
    const outDir = path.join(outRoot, "package");
    const pkg = await generate(run, outDir);
    const parts = await partHashes(outDir, pkg.packageInfo.parts);
    const name = packageName(run.kind, pkg.packageInfo.createdAt, pkg.backupId);
    await pool.query("UPDATE backup_runs SET package_id = $2, key_ids = $3, size_bytes = $4, database_bytes = $5, file_count = $6, files_missing = $7, summary = $8 WHERE id = $1",
      [run.id, pkg.backupId, pkg.packageInfo.keys.map((k) => k.keyId), pkg.sizeBytes, pkg.summary.databaseBytes ?? null, pkg.summary.files ?? null, pkg.summary.filesMissing ?? null,
        JSON.stringify({ ...pkg.summary, packageName: name, parts })]);

    await setStage(run.id, "UPLOADING", "uploading");
    const { rows: dests } = await pool.query("SELECT * FROM backup_destinations WHERE enabled AND archived_at IS NULL ORDER BY role, created_at");
    if (!dests.length) throw Object.assign(new Error("No backup destination is configured."), { safe: true });
    let verified = 0;
    for (const d of dests) {
      await pool.query(`INSERT INTO backup_uploads (run_id, destination_id, status) VALUES ($1,$2,'UPLOADING')
        ON CONFLICT (run_id, destination_id) DO UPDATE SET status = 'UPLOADING', error = NULL`, [run.id, d.id]);
      try {
        const dest = await openDestination(d, { fetchImpl });
        const ref = await dest.putPackage(name, outDir, [...pkg.packageInfo.parts.map((p) => ({ file: p.file })), { file: "package.json" }]);
        await pool.query("UPDATE backup_uploads SET status = 'UPLOADED', remote_ref = $3, bytes = $4, uploaded_at = now() WHERE run_id = $1 AND destination_id = $2",
          [run.id, d.id, ref, parts.reduce((s, p) => s + p.bytes, 0)]);
        await setStage(run.id, "VERIFYING", `verifying ${d.label}`.slice(0, 60));
        const ok = await dest.verifyPackage(ref, parts, outRoot);
        await pool.query(`UPDATE backup_uploads SET status = $3::text, verified_at = CASE WHEN $3::text = 'VERIFIED' THEN now() END, error = CASE WHEN $3::text = 'FAILED' THEN 'Remote copy did not match' END
          WHERE run_id = $1 AND destination_id = $2`, [run.id, d.id, ok ? "VERIFIED" : "FAILED"]);
        await pool.query("UPDATE backup_destinations SET status = 'CONFIGURED', last_success_at = CASE WHEN $2::boolean THEN now() ELSE last_success_at END, last_error = CASE WHEN $2::boolean THEN NULL ELSE 'Verification failed' END WHERE id = $1", [d.id, ok]);
        if (ok) verified += 1;
      } catch (error) {
        const message = error instanceof DestinationError ? error.message : "Upload failed.";
        await pool.query("UPDATE backup_uploads SET status = 'FAILED', error = $3 WHERE run_id = $1 AND destination_id = $2", [run.id, d.id, message.slice(0, 200)]);
        await pool.query("UPDATE backup_destinations SET status = $2, last_error = $3 WHERE id = $1", [d.id, error?.kind === "AUTH" ? "DISCONNECTED" : "ERROR", message.slice(0, 200)]);
        if (error?.kind === "AUTH") await notifyRun({ ...run, id: d.id }, "BACKUP_DESTINATION_DISCONNECTED", "BACKUP_DESTINATION");
      }
    }
    const complete = run.kind !== "FULL" || pkg.summary.complete === true;
    const status = verified === 0 ? "VERIFICATION_FAILED" : verified < dests.length || !complete ? "PARTIAL" : "COMPLETED";
    const why = verified === 0 ? "No destination holds a verified copy." : !complete ? `${pkg.summary.filesMissing} referenced file(s) could not be included.` : verified < dests.length ? `${dests.length - verified} destination(s) failed.` : null;
    await pool.query("UPDATE backup_runs SET status = $2, stage = NULL, error = $3, verified_at = CASE WHEN $4::boolean THEN now() END, finished_at = now(), lease_owner = NULL, lease_until = NULL WHERE id = $1",
      [run.id, status, why, complete && verified > 0]);
    await notifyRun(run, status === "COMPLETED" ? "BACKUP_COMPLETED" : status === "VERIFICATION_FAILED" ? "BACKUP_VERIFICATION_FAILED" : "BACKUP_FAILED");
    return status;
  } catch (error) {
    if (!error.safe && !(error.stage)) logServerError(error, undefined, { operation: "backup.run", kind: run.kind });
    const message = error.safe || error.stage ? error.message : "The backup failed; see the worker log.";
    const retry = run.attempts < run.max_attempts && !["config"].includes(error.stage);
    await pool.query(`UPDATE backup_runs SET status = $2, stage = NULL, error = $3, lease_owner = NULL,
        lease_until = CASE WHEN $2 = 'QUEUED' THEN now() + make_interval(mins => $4) END, finished_at = CASE WHEN $2 = 'FAILED' THEN now() END WHERE id = $1`,
      [run.id, retry ? "QUEUED" : "FAILED", message.slice(0, 300), 5 * 2 ** (run.attempts - 1)]);
    if (!retry) await notifyRun(run, "BACKUP_FAILED");
    return retry ? "QUEUED" : "FAILED";
  } finally {
    clearInterval(heartbeat);
    await fs.rm(outRoot, { recursive: true, force: true });
  }
}

// Re-verifies existing uploads on request (verify_requested_at).
export async function processVerifications({ fetchImpl } = {}) {
  const { rows } = await pool.query("UPDATE backup_runs SET verify_requested_at = NULL WHERE verify_requested_at IS NOT NULL RETURNING id, kind, summary");
  for (const run of rows) {
    const { rows: uploads } = await pool.query("SELECT u.*, d.provider, d.folder, d.connection_id, d.label FROM backup_uploads u JOIN backup_destinations d ON d.id = u.destination_id WHERE u.run_id = $1 AND u.status IN ('UPLOADED','VERIFIED','FAILED') AND u.remote_ref IS NOT NULL AND u.deleted_at IS NULL", [run.id]);
    let ok = 0;
    for (const u of uploads) {
      try {
        const dest = await openDestination({ ...u, id: u.destination_id }, { fetchImpl });
        const good = await dest.verifyPackage(u.remote_ref, run.summary.parts);
        await pool.query("UPDATE backup_uploads SET status = $3, verified_at = CASE WHEN $3 = 'VERIFIED' THEN now() END, error = CASE WHEN $3 = 'FAILED' THEN 'Remote copy did not match' END WHERE run_id = $1 AND destination_id = $2",
          [run.id, u.destination_id, good ? "VERIFIED" : "FAILED"]);
        if (good) ok += 1;
      } catch (error) {
        await pool.query("UPDATE backup_uploads SET status = 'FAILED', verified_at = NULL, error = $3 WHERE run_id = $1 AND destination_id = $2", [run.id, u.destination_id, (error instanceof DestinationError ? error.message : "Verification failed.").slice(0, 200)]);
      }
    }
    await pool.query("UPDATE backup_runs SET verified_at = CASE WHEN $3::boolean THEN now() END, status = CASE WHEN $2 = 0 THEN 'VERIFICATION_FAILED' ELSE status END WHERE id = $1",
      [run.id, ok, ok > 0 && (run.kind !== "FULL" || run.summary?.complete === true)]);
    if (!ok) await notifyRun({ id: run.id, kind: "VERIFY" }, "BACKUP_VERIFICATION_FAILED");
  }
  return rows.length;
}

// Drains the queue: one run at a time, bounded per invocation.
export async function work({ maxRuns = 5, fetchImpl } = {}) {
  const results = [];
  await processVerifications({ fetchImpl });
  for (let i = 0; i < maxRuns; i += 1) {
    const run = await claimRun();
    if (!run) break;
    results.push({ id: run.id, kind: run.kind, status: await processRun(run, { fetchImpl }) });
  }
  return results;
}

