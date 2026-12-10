import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ZipArchive } from "archiver";
import { z } from "zod";
import pool from "../../config/database.js";
import config from "../../config/env.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { JOBS } from "../../shared/jobs/registry.js";
import { ensureSchedules, nextDue, validTimezone } from "../../shared/jobs/scheduler.js";
import { logServerError } from "../../shared/logging/safe-logger.js";
import { notifyCapability } from "../../shared/notifications/notify.js";
import { CONFIDENTIALITY, providerById } from "../../shared/reports/registry.js";
import { archiveScope, checkArchiveSelection, setArchiveScope } from "./archive-identity.js";
import { openDestination } from "./backup-worker.js";
import { DestinationError } from "./destinations.js";

// Backup & Recovery administration (docs/v2/BACKUP.md). Metadata only: no
// backup contents, database credentials, recovery keys or cloud tokens are
// ever returned. Generation happens in the backup worker, never here.

const parse = (schema, body, message = "Invalid request.") => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError(message, z.flattenError(r.error));
  return r.data;
};
const audit = (client, actor, action, metadata) => recordGovernanceAudit(client, { actorUserId: actor.id, action, metadata });
const KIND_LABEL = { FULL: "Full recovery backup", DATABASE_ONLY: "Database-only backup", ARCHIVE: "Management archive" };

const FULL_POINT = "kind = 'FULL' AND summary -> 'complete' = 'true'::jsonb AND verified_at IS NOT NULL AND status IN ('COMPLETED','PARTIAL')";

function runView(r) {
  return {
    id: r.id, kind: r.kind, kindLabel: KIND_LABEL[r.kind], trigger: r.trigger, status: r.status, stage: r.stage, attempts: r.attempts, maxAttempts: r.max_attempts,
    sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes), databaseBytes: r.database_bytes === null ? null : Number(r.database_bytes),
    fileCount: r.file_count, filesMissing: r.files_missing, error: r.error, keyIds: r.key_ids, complete: r.summary?.complete ?? null,
    migration: r.summary?.migration ?? null, rows: r.summary?.rows ?? null, verifiedAt: r.kind !== "FULL" || r.summary?.complete === true ? r.verified_at : null,
    restoreTestedAt: r.kind === "FULL" && r.summary?.complete === true ? r.restore_tested_at : null,
    restoreTest: r.kind === "FULL" && r.summary?.complete === true ? r.summary.restoreTest ?? null : null,
    createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at, uploads: r.uploads ?? [],
  };
}

async function runsWithUploads(where = "", params = [], limit = 30) {
  const { rows } = await pool.query(`SELECT * FROM backup_runs ${where} ORDER BY created_at DESC LIMIT ${Number(limit)}`, params);
  if (!rows.length) return [];
  const { rows: uploads } = await pool.query(
    `SELECT u.run_id, u.status, u.error, u.uploaded_at, u.verified_at, u.deleted_at, d.label, d.provider FROM backup_uploads u JOIN backup_destinations d ON d.id = u.destination_id WHERE u.run_id = ANY($1)`,
    [rows.map((r) => r.id)]);
  return rows.map((r) => runView({ ...r, uploads: uploads.filter((u) => u.run_id === r.id).map((u) => ({ destination: u.label, provider: u.provider, status: u.status, error: u.error, uploadedAt: u.uploaded_at, verifiedAt: u.verified_at, deletedAt: u.deleted_at })) }));
}

export async function overview() {
  await ensureSchedules();
  const [{ rows: [settings] }, { rows: schedules }, { rows: dests }, { rows: [last] }] = await Promise.all([
    pool.query("SELECT * FROM backup_settings"),
    pool.query("SELECT * FROM job_schedules WHERE job LIKE 'backup.%' ORDER BY job"),
    pool.query("SELECT id, provider, label, folder, role, enabled, status, last_verified_at, last_success_at, last_error, revision FROM backup_destinations WHERE archived_at IS NULL ORDER BY role, created_at"),
    pool.query(`SELECT
        (SELECT max(finished_at) FROM backup_runs WHERE kind = 'FULL' AND status = 'COMPLETED') AS last_complete,
        (SELECT max(verified_at) FROM backup_runs WHERE ${FULL_POINT}) AS last_verified,
        (SELECT max(restore_tested_at) FROM backup_runs WHERE kind = 'FULL' AND summary -> 'complete' = 'true'::jsonb) AS last_restore_test,
        (SELECT max(finished_at) FROM backup_runs WHERE kind = 'ARCHIVE' AND status = 'COMPLETED') AS last_archive`),
  ]);
  const full = schedules.find((s) => s.job === "backup.full");
  const warnings = [];
  if (!dests.some((d) => d.enabled)) warnings.push("No backup destination is configured, so nothing can be backed up yet.");
  if (!full?.enabled) warnings.push("The weekly full backup schedule is off.");
  if (!last.last_verified) warnings.push("There is no verified full recovery backup yet.");
  else if (Date.now() - new Date(last.last_verified).getTime() > 8 * 86_400_000) warnings.push("The last verified full backup is more than 8 days old.");
  if (!last.last_restore_test) warnings.push("No backup has been restore-tested yet. A checksum alone doesn't prove recovery.");
  if (dests.some((d) => d.status !== "CONFIGURED" && d.enabled)) warnings.push("A backup destination needs attention.");
  return {
    lastComplete: last.last_complete, lastVerified: last.last_verified, lastRestoreTest: last.last_restore_test, lastArchive: last.last_archive,
    ageDays: last.last_verified ? Math.floor((Date.now() - new Date(last.last_verified).getTime()) / 86_400_000) : null,
    nextFull: full?.enabled ? full.next_due_at : null, warnings,
    settings: { retentionDays: settings.retention_days, minVerifiedPoints: settings.min_verified_points, notifyOnFailure: settings.notify_on_failure,
      archiveReports: settings.archive_reports, archiveMaxConfidentiality: settings.archive_max_confidentiality, revision: settings.revision },
    schedules: schedules.map(scheduleView),
    destinations: dests.map((d) => ({ id: d.id, provider: d.provider, label: d.label, folder: d.folder, role: d.role, enabled: d.enabled, status: d.status,
      lastVerifiedAt: d.last_verified_at, lastSuccessAt: d.last_success_at, lastError: d.last_error, revision: d.revision })),
    runs: await runsWithUploads(),
    timezone: config.appTimezone,
  };
}

const scheduleView = (s) => ({ job: s.job, cadence: s.cadence, weekday: s.weekday, localTime: s.local_time, intervalMinutes: s.interval_minutes, timezone: s.timezone,
  enabled: s.enabled, nextDueAt: s.next_due_at, lastStartedAt: s.last_started_at, lastStatus: s.last_status, failures: s.consecutive_failures, revision: s.revision });

const settingsSchema = z.object({
  retentionDays: z.number().int().min(7).max(3650), minVerifiedPoints: z.number().int().min(1).max(50), notifyOnFailure: z.boolean(),
  archiveMaxConfidentiality: z.enum(CONFIDENTIALITY), revision: z.number().int().min(1),
  archiveReports: z.array(z.object({ id: z.string().max(80), filters: z.record(z.string(), z.unknown()).default({}) }).strict()).max(10),
}).strict();

export async function saveSettings(actor, body) {
  const input = parse(settingsSchema, body, "Invalid backup settings.");
  for (const r of input.archiveReports) if (!providerById(r.id)) throw new ValidationError(`Unknown report ${r.id}.`);
  if (input.archiveReports.length) {
    const { problems } = await checkArchiveSelection(input.archiveReports, input.archiveMaxConfidentiality);
    if (problems.length) {
      const error = new ValidationError("The archive can't include some of these reports with its current scope.");
      error.details = { problems };
      throw error;
    }
  }
  return withTransaction(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE backup_settings SET retention_days = $1, min_verified_points = $2, notify_on_failure = $3, archive_max_confidentiality = $4, archive_reports = $5,
              revision = revision + 1, updated_by_user_id = $6, updated_at = now() WHERE revision = $7`,
      [input.retentionDays, input.minVerifiedPoints, input.notifyOnFailure, input.archiveMaxConfidentiality, JSON.stringify(input.archiveReports), actor.id, input.revision]);
    if (!rowCount) throw new ConflictError("Someone else changed the backup settings. Reload and try again.");
    await audit(client, actor, "BACKUP_SETTINGS_CHANGED", { retentionDays: input.retentionDays, minVerifiedPoints: input.minVerifiedPoints, archiveReports: input.archiveReports.map((r) => r.id), archiveMaxConfidentiality: input.archiveMaxConfidentiality });
    return { saved: true };
  });
}

const scheduleSchema = z.object({
  enabled: z.boolean(), cadence: z.enum(["DAILY", "WEEKLY", "INTERVAL"]), weekday: z.number().int().min(0).max(6).nullable().optional(),
  localTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/).nullable().optional(), intervalMinutes: z.number().int().min(5).max(10080).nullable().optional(),
  timezone: z.string().max(64), revision: z.number().int().min(1),
}).strict();

// Backup schedules need backup.configure; other jobs notifications.manage.
export async function saveSchedule(actor, job, body) {
  if (!JOBS.some((j) => j.id === job)) throw new NotFoundError("Unknown job.");
  if (!actor.permissions.has(job.startsWith("backup.") ? "backup.configure" : "notifications.manage")) throw new ForbiddenError();
  const s = parse(scheduleSchema, body, "Invalid schedule.");
  if (!validTimezone(s.timezone)) throw new ValidationError("Unknown timezone.");
  if (s.cadence === "WEEKLY" && (s.weekday === null || s.weekday === undefined || !s.localTime)) throw new ValidationError("A weekly schedule needs a day and a time.");
  if (s.cadence === "DAILY" && !s.localTime) throw new ValidationError("A daily schedule needs a time.");
  if (s.cadence === "INTERVAL" && !s.intervalMinutes) throw new ValidationError("An interval schedule needs a number of minutes.");
  await ensureSchedules();
  return withTransaction(async (client) => {
    const row = { cadence: s.cadence, weekday: s.cadence === "WEEKLY" ? s.weekday : null, local_time: s.cadence === "INTERVAL" ? null : s.localTime, interval_minutes: s.cadence === "INTERVAL" ? s.intervalMinutes : null, timezone: s.timezone };
    const next = s.enabled ? nextDue(row, new Date()) : null;
    const { rowCount } = await client.query(
      `UPDATE job_schedules SET enabled = $2, cadence = $3, weekday = $4, local_time = $5, interval_minutes = $6, timezone = $7, next_due_at = $8, retry_at = NULL, retry_slot = NULL,
              consecutive_failures = 0, revision = revision + 1, updated_by_user_id = $9, updated_at = now() WHERE job = $1 AND revision = $10`,
      [job, s.enabled, row.cadence, row.weekday, row.local_time, row.interval_minutes, row.timezone, next, actor.id, s.revision]);
    if (!rowCount) throw new ConflictError("Someone else changed this schedule. Reload and try again.");
    await audit(client, actor, "JOB_SCHEDULE_CHANGED", { job, enabled: s.enabled, cadence: s.cadence, weekday: row.weekday, localTime: row.local_time, intervalMinutes: row.interval_minutes, timezone: s.timezone });
    return { nextDueAt: next };
  });
}

export async function schedules(actor) {
  await ensureSchedules();
  const { rows } = await pool.query("SELECT * FROM job_schedules ORDER BY job");
  return rows.filter((s) => (s.job.startsWith("backup.") ? actor.permissions.has("backup.view") : actor.permissions.has("notifications.manage"))).map(scheduleView);
}

// ------------------------------------------------------------ destinations
const destSchema = z.object({
  provider: z.enum(["local", "dropbox", "google_drive", "onedrive"]), label: z.string().trim().min(1).max(80),
  folder: z.string().trim().regex(/^[A-Za-z0-9 _./-]{1,200}$/).refine((f) => !f.includes("..") && !f.startsWith("/"), "Invalid folder"),
  role: z.enum(["PRIMARY", "SECONDARY"]).default("PRIMARY"),
}).strict();

export async function addDestination(actor, body) {
  const d = parse(destSchema, body, "Invalid destination.");
  return withTransaction(async (client) => {
    let connectionId = null;
    if (d.provider !== "local") {
      const conn = (await client.query("SELECT id, status FROM cloud_storage_connections WHERE provider = $1", [d.provider])).rows[0];
      if (!conn || conn.status !== "connected") throw new ConflictError("Connect this provider's account first (System Administration → Integrations → Cloud Storage).");
      connectionId = conn.id;
    } else if (!process.env.BACKUP_LOCAL_DESTINATION_ROOT && config.nodeEnv === "production") {
      throw new ConflictError("Local destinations aren't available on this server.");
    }
    const { rows: [row] } = await client.query(
      "INSERT INTO backup_destinations (provider, label, folder, connection_id, role, created_by_user_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [d.provider, d.label, d.folder, connectionId, d.role, actor.id]);
    await audit(client, actor, "BACKUP_DESTINATION_CHANGED", { operation: "add", destinationId: row.id, provider: d.provider, folder: d.folder, role: d.role });
    return { id: row.id };
  });
}

const destUpdate = z.object({ enabled: z.boolean().optional(), role: z.enum(["PRIMARY", "SECONDARY"]).optional(), label: z.string().trim().min(1).max(80).optional(), revision: z.number().int().min(1) }).strict();

// The folder and provider are fixed once created (a changed folder would
// strand earlier backups from retention); add a new destination instead.
export async function updateDestination(actor, id, body) {
  const u = parse(destUpdate, body, "Invalid change.");
  return withTransaction(async (client) => {
    const { rowCount } = await client.query(
      "UPDATE backup_destinations SET enabled = COALESCE($2, enabled), role = COALESCE($3, role), label = COALESCE($4, label), revision = revision + 1 WHERE id = $1 AND revision = $5 AND archived_at IS NULL",
      [id, u.enabled ?? null, u.role ?? null, u.label ?? null, u.revision]);
    if (!rowCount) throw new ConflictError("This destination changed or was removed. Reload and try again.");
    await audit(client, actor, "BACKUP_DESTINATION_CHANGED", { operation: "update", destinationId: id, enabled: u.enabled, role: u.role });
    return { updated: true };
  });
}

// Removing hides the destination from new backups; its backups and their
// records stay (nothing is deleted at the provider).
export async function removeDestination(actor, id) {
  return withTransaction(async (client) => {
    const { rowCount } = await client.query("UPDATE backup_destinations SET archived_at = now(), enabled = false WHERE id = $1 AND archived_at IS NULL", [id]);
    if (!rowCount) throw new NotFoundError("Destination not found.");
    await audit(client, actor, "BACKUP_DESTINATION_CHANGED", { operation: "remove", destinationId: id });
    return { removed: true };
  });
}

export async function testDestination(actor, id) {
  const row = (await pool.query("SELECT * FROM backup_destinations WHERE id = $1 AND archived_at IS NULL", [id])).rows[0];
  if (!row) throw new NotFoundError("Destination not found.");
  try {
    const dest = await openDestination(row);
    const r = await dest.check();
    await pool.query("UPDATE backup_destinations SET status = 'CONFIGURED', last_verified_at = now(), last_error = NULL WHERE id = $1", [id]);
    return { ok: true, account: r.account ?? null, freeBytes: r.freeBytes ?? null };
  } catch (error) {
    const message = error instanceof DestinationError ? error.message : "The destination couldn't be reached.";
    await pool.query("UPDATE backup_destinations SET status = $2, last_error = $3 WHERE id = $1", [id, error?.kind === "AUTH" ? "DISCONNECTED" : "ERROR", message.slice(0, 200)]);
    return { ok: false, error: message };
  }
}

// --------------------------------------------------------------- runs
export async function requestBackup(actor, body) {
  const { kind } = parse(z.object({ kind: z.enum(["FULL", "DATABASE_ONLY", "ARCHIVE"]) }).strict(), body);
  if (kind === "ARCHIVE") {
    const { rows: [s] } = await pool.query("SELECT archive_reports, archive_max_confidentiality FROM backup_settings");
    const { problems } = await checkArchiveSelection(s.archive_reports, s.archive_max_confidentiality);
    if (problems.length) throw new ConflictError(`The management archive isn't ready: ${problems[0].title ?? ""} ${problems[0].problem}`.trim());
  }
  return withTransaction(async (client) => {
    const active = (await client.query("SELECT 1 FROM backup_runs WHERE kind = $1 AND status IN ('QUEUED','RUNNING','UPLOADING','VERIFYING') FOR UPDATE", [kind])).rowCount;
    if (active) throw new ConflictError("A backup of this kind is already queued or running.");
    const { rows: [run] } = await client.query("INSERT INTO backup_runs (kind, trigger, requested_by_user_id) VALUES ($1, 'MANUAL', $2) RETURNING id", [kind, actor.id]);
    await audit(client, actor, "BACKUP_REQUESTED", { runId: run.id, kind, operation: "manual" });
    return { id: run.id, status: "QUEUED" };
  });
}

export async function retryRun(actor, id) {
  return withTransaction(async (client) => {
    const run = (await client.query("SELECT kind, status FROM backup_runs WHERE id = $1", [id])).rows[0];
    if (!run) throw new NotFoundError("Backup not found.");
    if (!["FAILED", "PARTIAL", "VERIFICATION_FAILED", "CANCELLED"].includes(run.status)) throw new ConflictError("Only a failed or incomplete backup can be retried.");
    const active = (await client.query("SELECT 1 FROM backup_runs WHERE kind = $1 AND status IN ('QUEUED','RUNNING','UPLOADING','VERIFYING')", [run.kind])).rowCount;
    if (active) throw new ConflictError("A backup of this kind is already queued or running.");
    const { rows: [next] } = await client.query("INSERT INTO backup_runs (kind, trigger, requested_by_user_id) VALUES ($1, 'RETRY', $2) RETURNING id", [run.kind, actor.id]);
    await audit(client, actor, "BACKUP_REQUESTED", { runId: next.id, kind: run.kind, operation: "retry", retryOf: id });
    return { id: next.id, status: "QUEUED" };
  });
}

export async function cancelRun(actor, id) {
  const { rowCount } = await pool.query("UPDATE backup_runs SET status = 'CANCELLED', finished_at = now(), error = 'Cancelled before it started' WHERE id = $1 AND status = 'QUEUED' AND lease_owner IS NULL", [id]);
  if (!rowCount) throw new ConflictError("Only a backup that hasn't started can be cancelled.");
  await audit(pool, actor, "BACKUP_REQUESTED", { runId: id, operation: "cancel" });
  return { cancelled: true };
}

export async function requestVerification(actor, id) {
  const { rowCount } = await pool.query("UPDATE backup_runs SET verify_requested_at = now() WHERE id = $1 AND package_id IS NOT NULL AND summary ? 'parts'", [id]);
  if (!rowCount) throw new ConflictError("This backup has nothing uploaded to verify.");
  await audit(pool, actor, "BACKUP_REQUESTED", { runId: id, operation: "verify" });
  return { queued: true };
}

export async function history(query) {
  const { kind } = parse(z.object({ kind: z.enum(["FULL", "DATABASE_ONLY", "ARCHIVE"]).optional() }).strict(), query);
  return runsWithUploads(kind ? "WHERE kind = $1" : "", kind ? [kind] : [], 100);
}

// Restore test results are recorded from the operator's drill (the restore
// itself runs offline with the custodian key, never through the API).
const restoreSchema = z.object({ seconds: z.number().min(0).max(86400), tables: z.number().int().min(0), rows: z.number().int().min(0), filesVerified: z.number().int().min(0),
  target: z.string().trim().min(3).max(120), notes: z.string().trim().max(500).optional() }).strict();
export async function recordRestoreTest(actor, id, body) {
  const t = parse(restoreSchema, body, "Invalid restore test result.");
  return withTransaction(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE backup_runs SET restore_tested_at = now(), summary = jsonb_set(summary, '{restoreTest}', $2::jsonb) WHERE id = $1 AND ${FULL_POINT}`,
      [id, JSON.stringify({ ...t, by: actor.id, at: new Date().toISOString() })]);
    if (!rowCount) throw new ConflictError("Only a full backup with complete data and a verified copy can be marked as restore-tested.");
    await audit(client, actor, "RECOVERY_AUTHORIZED", { runId: id, operation: "restore-tested", target: t.target, seconds: t.seconds });
    return { recorded: true };
  });
}

export async function authorizeRecovery(actor, id, body) {
  const { reason, target } = parse(z.object({ reason: z.string().trim().min(10).max(500), target: z.string().trim().min(3).max(120) }).strict(), body, "Give a reason and the target environment.");
  const run = (await pool.query("SELECT id, kind, status FROM backup_runs WHERE id = $1", [id])).rows[0];
  if (!run || run.kind !== "FULL") throw new NotFoundError("Full backup not found.");
  await audit(pool, actor, "RECOVERY_AUTHORIZED", { runId: id, operation: "authorize", target, reason });
  return { authorized: true, note: "Recorded. The restore itself runs offline with the custodian's recovery key (docs/v2/BACKUP.md §8)." };
}

// ------------------------------------------------------------ retention
// Deletes only ESDMS-owned packages recorded in backup_uploads, older than
// the retention period, never the newest `min_verified_points` verified full
// backups, and never while the newest full backup is unverified.
export async function retentionPlan() {
  const { rows: [s] } = await pool.query("SELECT retention_days, min_verified_points FROM backup_settings");
  const { rows: runs } = await pool.query(`SELECT id, kind, created_at, COALESCE((${FULL_POINT}), false) AS recovery_point
    FROM backup_runs WHERE status IN ('COMPLETED','PARTIAL','VERIFICATION_FAILED','FAILED') ORDER BY created_at DESC, id DESC`);
  const verifiedFull = runs.filter((r) => r.recovery_point);
  const protectedIds = new Set(verifiedFull.slice(0, s.min_verified_points).map((r) => r.id));
  const newestFull = runs.find((r) => r.kind === "FULL");
  const newestUnverified = newestFull && !newestFull.recovery_point;
  const cutoff = Date.now() - s.retention_days * 86_400_000;
  const { rows: uploads } = await pool.query(
    `SELECT u.run_id, u.destination_id, u.remote_ref, d.label, d.provider FROM backup_uploads u JOIN backup_destinations d ON d.id = u.destination_id
      WHERE u.deleted_at IS NULL AND u.remote_ref IS NOT NULL AND u.status IN ('UPLOADED','VERIFIED','FAILED')`);
  const plan = [];
  const kept = [];
  for (const u of uploads) {
    const run = runs.find((r) => r.id === u.run_id);
    if (!run) continue;
    const old = new Date(run.created_at).getTime() < cutoff;
    const reason = !old ? null : protectedIds.has(run.id) ? "One of the newest verified full backups" : (newestUnverified && run.recovery_point) ? "Kept until the newest full backup is verified" : null;
    if (old && !reason) plan.push({ runId: run.id, kind: run.kind, createdAt: run.created_at, destinationId: u.destination_id, destination: u.label, ref: u.remote_ref });
    else if (old) kept.push({ runId: run.id, kind: run.kind, createdAt: run.created_at, destination: u.label, reason });
  }
  return { retentionDays: s.retention_days, minVerifiedPoints: s.min_verified_points, delete: plan, kept };
}

export async function applyRetention(actor) {
  const plan = await retentionPlan();
  const results = [];
  for (const item of plan.delete) {
    try {
      const row = (await pool.query("SELECT * FROM backup_destinations WHERE id = $1", [item.destinationId])).rows[0];
      const dest = await openDestination(row);
      await dest.removePackage(item.ref);
      await pool.query("UPDATE backup_uploads SET status = 'DELETED', deleted_at = now() WHERE run_id = $1 AND destination_id = $2", [item.runId, item.destinationId]);
      results.push({ ...item, deleted: true });
    } catch (error) {
      results.push({ ...item, deleted: false, error: error instanceof DestinationError ? error.message : "Deletion failed." });
    }
  }
  const failed = results.filter((r) => !r.deleted).length;
  await audit(pool, actor, "BACKUP_RETENTION_APPLIED", { deleted: results.length - failed, failed, items: results.map((r) => ({ runId: r.runId, destination: r.destination, deleted: r.deleted })) });
  if (failed) {
    const client = await pool.connect();
    try { await notifyCapability(client, "backup.view", actor.siteId, { eventType: "BACKUP_RETENTION_FAILED", entityType: "BACKUP_RUN", entityId: results.find((r) => !r.deleted).runId, payload: {}, key: `retention-failed:${new Date().toISOString().slice(0, 13)}` }); }
    catch (e) { logServerError(e, undefined, { operation: "backup.retention.notify" }); }
    finally { client.release(); }
  }
  return { deleted: results.length - failed, failed, results };
}

// --------------------------------------------------------------- downloads
// Streams an encrypted package (as stored at a destination) as a ZIP. It
// stays encrypted: opening it needs the custodian's recovery key.
export async function streamPackage(actor, id, res) {
  const run = (await pool.query("SELECT * FROM backup_runs WHERE id = $1", [id])).rows[0];
  if (!run || !run.package_id) throw new NotFoundError("Backup not found.");
  const needed = run.kind === "ARCHIVE" ? "backup.archive.download" : "backup.recovery.download";
  if (!actor.permissions.has(needed)) throw new ForbiddenError();
  const upload = (await pool.query(
    `SELECT u.remote_ref, d.* FROM backup_uploads u JOIN backup_destinations d ON d.id = u.destination_id WHERE u.run_id = $1 AND u.status = 'VERIFIED' AND u.deleted_at IS NULL ORDER BY d.role LIMIT 1`, [id])).rows[0];
  if (!upload) throw new ConflictError("No verified copy of this backup is available to download.");
  const work = await fs.mkdtemp(path.join(process.env.BACKUP_WORK_DIR || os.tmpdir(), "esdms-dl-"));
  try {
    const dest = await openDestination(upload);
    await dest.fetchPackage(upload.remote_ref, work);
    await audit(pool, actor, "BACKUP_DOWNLOADED", { runId: id, kind: run.kind });
    res.set({ "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${upload.remote_ref}.zip"`, "Cache-Control": "private, no-store" });
    const archive = new ZipArchive({ zlib: { level: 0 } });
    const done = new Promise((resolve, reject) => { archive.on("error", reject); res.on("close", resolve); });
    archive.pipe(res);
    for (const f of await fs.readdir(work)) archive.file(path.join(work, f), { name: `${upload.remote_ref}/${f}` });
    await archive.finalize();
    await done;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

export async function auditHistory() {
  const { rows } = await pool.query(
    `SELECT a.action, a.created_at, u.full_name AS actor, a.metadata->>'operation' AS operation, a.metadata->>'kind' AS kind
       FROM governance_audit_log a JOIN users u ON u.id = a.actor_user_id
      WHERE a.action IN ('BACKUP_SETTINGS_CHANGED','BACKUP_DESTINATION_CHANGED','BACKUP_REQUESTED','BACKUP_RETENTION_APPLIED','BACKUP_DOWNLOADED','ARCHIVE_SCOPE_CHANGED','JOB_SCHEDULE_CHANGED','RECOVERY_AUTHORIZED')
      ORDER BY a.created_at DESC LIMIT 100`);
  return rows;
}

export { archiveScope, setArchiveScope };
