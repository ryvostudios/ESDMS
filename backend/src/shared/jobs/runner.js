import crypto from "node:crypto";
import pool from "../../config/database.js";
import { logServerError } from "../logging/safe-logger.js";
import { effectiveStates } from "../modules/module-registry.js";
import { restrictedStateRows } from "../modules/module-state.repository.js";
import { currentDateInAppTimezone } from "../time/app-timezone.js";
import { JOBS } from "./registry.js";

// Bounded job runner. One job at a time per id across every process
// (pg_try_advisory_lock on a dedicated connection), state persisted in
// job_runs keyed by (job, company date). Used by the in-process timer, the
// CLI (npm run jobs:run) and the authenticated HTTP trigger for the Phase 8
// external scheduler. Not a production schedule by itself.

const UNAVAILABLE = new Set(["DISABLED", "MAINTENANCE"]);

export async function runJob(id, { trigger = "CLI", today = currentDateInAppTimezone(), slot = null } = {}) {
  const job = JOBS.find((j) => j.id === id);
  if (!job) throw new Error(`Unknown job ${id}`);
  const state = job.module === "notifications" ? "ENABLED" : effectiveStates(await restrictedStateRows(), null)[job.module];
  if (UNAVAILABLE.has(state)) return { job: id, skipped: "module unavailable" };
  const client = await pool.connect();
  try {
    const { rows: [{ locked }] } = await client.query("SELECT pg_try_advisory_lock(hashtext('job:' || $1)) AS locked", [id]);
    if (!locked) return { job: id, skipped: "already running" };
    try {
      await client.query(
        `INSERT INTO job_runs (job, run_key, status, trigger) VALUES ($1,$2,'RUNNING',$3)
         ON CONFLICT (job, run_key) DO UPDATE SET status = 'RUNNING', trigger = EXCLUDED.trigger, attempts = job_runs.attempts + 1,
           started_at = CURRENT_TIMESTAMP, finished_at = NULL, error = NULL`, [id, today, trigger]);
      try {
        const result = await job.run({ today, slot, trigger });
        await client.query("UPDATE job_runs SET status = 'SUCCEEDED', result = $3, finished_at = CURRENT_TIMESTAMP WHERE job = $1 AND run_key = $2",
          [id, today, JSON.stringify(result ?? {})]);
        return { job: id, status: "SUCCEEDED", result };
      } catch (error) {
        logServerError(error, undefined, { operation: `job.${id}` });
        await client.query("UPDATE job_runs SET status = 'FAILED', error = $3, finished_at = CURRENT_TIMESTAMP WHERE job = $1 AND run_key = $2",
          [id, today, "Job failed; see server log."]);
        return { job: id, status: "FAILED" };
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext('job:' || $1))", [id]);
    }
  } finally {
    client.release();
  }
}

// Every job except schedule-only ones (backups, outbox drain).
export async function runAll(options) {
  const results = [];
  for (const job of JOBS.filter((j) => !j.scheduledOnly)) results.push(await runJob(job.id, options));
  return results;
}

// In-process fallback timer (best effort; the real schedule is Phase 8).
export function startJobTimer(intervalMs = 5 * 60_000) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runAll({ trigger: "TIMER" }); } catch (error) { logServerError(error, undefined, { operation: "jobs.timer" }); } finally { running = false; }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

// Authenticates the external scheduler: a long random JOB_RUNNER_TOKEN,
// compared in constant time. Without it the HTTP trigger is disabled.
export function schedulerAuthorized(header, env = process.env) {
  const token = env.JOB_RUNNER_TOKEN;
  if (!token || token.length < 32 || typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
