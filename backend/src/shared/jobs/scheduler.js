import crypto from "node:crypto";
import pool from "../../config/database.js";
import config from "../../config/env.js";
import { logServerError } from "../logging/safe-logger.js";
import { notifyCapability } from "../notifications/notify.js";
import { JOBS } from "./registry.js";
import { runJob } from "./runner.js";

// Durable scheduler (docs/v2/BACKUP.md §7). Persistent schedules in
// job_schedules; `tick()` runs what is due through the locked runner.
//  - A due schedule is claimed by moving next_due_at in the same UPDATE, so
//    simultaneous ticks (CLI, HTTP, several instances) run it once.
//  - A missed slot (sleeping host, outage) runs ONCE on the next tick, then
//    the schedule moves to its next future slot: no burst of catch-up runs.
//  - Failures retry with exponential backoff up to max_attempts, then the
//    schedule records FAILED and notification managers are told.
//  - Local times are converted in the schedule's timezone, including DST
//    gaps (moved forward) and overlaps (earlier occurrence).

const pad = (n) => String(n).padStart(2, "0");

// Wall-clock parts of an instant in a timezone.
export function localParts(instant, tz) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(instant).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, second: Number(p.second), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}

function offsetMs(ms, tz) {
  const p = localParts(new Date(ms), tz);
  const [y, mo, d] = p.date.split("-").map(Number);
  const [h, mi] = p.time.split(":").map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, p.second) - Math.floor(ms / 1000) * 1000;
}

// The UTC instant of a local date and time. In a DST gap the result is the
// first valid instant after it; in an overlap, the earlier occurrence.
export function zonedToUtc(date, time, tz) {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Every offset in force around that day (two across a DST change).
  const offsets = new Set([offsetMs(guess - 86_400_000, tz), offsetMs(guess, tz), offsetMs(guess + 86_400_000, tz)]);
  const candidates = [...offsets].map((o) => guess - o);
  const exact = candidates.filter((c) => { const p = localParts(new Date(c), tz); return p.date === date && p.time === time; }).sort((a, b) => a - b);
  if (exact.length) return new Date(exact[0]);
  // Gap: the local time doesn't exist; step forward minute by minute.
  for (let m = 1; m <= 180; m += 1) {
    const t = new Date(Math.min(...candidates) + m * 60_000);
    const p = localParts(t, tz);
    if (p.date > date || (p.date === date && p.time > time)) return t;
  }
  return new Date(Math.min(...candidates));
}

const addDaysIso = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// The next slot strictly after `after`.
export function nextDue(s, after) {
  if (s.cadence === "INTERVAL") return new Date(after.getTime() + s.interval_minutes * 60_000);
  const start = localParts(after, s.timezone).date;
  for (let i = 0; i < 9; i += 1) {
    const date = addDaysIso(start, i);
    if (s.cadence === "WEEKLY" && new Date(`${date}T00:00:00Z`).getUTCDay() !== s.weekday) continue;
    const at = zonedToUtc(date, s.local_time, s.timezone);
    if (at > after) return at;
  }
  throw new Error("No next slot found.");
}

export function validTimezone(tz) {
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}

// Creates the default schedule of every registered job (DISABLED).
export async function ensureSchedules(executor = pool) {
  for (const j of JOBS.filter((x) => x.schedule)) {
    const s = j.schedule;
    await executor.query(
      `INSERT INTO job_schedules (job, cadence, weekday, local_time, interval_minutes, timezone, enabled) VALUES ($1,$2,$3,$4,$5,$6,false) ON CONFLICT (job) DO NOTHING`,
      [j.id, s.cadence, s.weekday ?? null, s.time ?? null, s.interval ?? null, config.appTimezone]);
  }
}

async function notifyFailure(job) {
  const client = await pool.connect();
  try {
    const { rows: sites } = await client.query("SELECT DISTINCT site_id FROM users WHERE is_active");
    const capability = job.startsWith("backup.") ? "backup.view" : "notifications.manage";
    for (const { site_id: siteId } of sites) {
      await notifyCapability(client, capability, siteId, { eventType: "SCHEDULED_JOB_FAILED", entityType: "JOB_SCHEDULE", entityId: "00000000-0000-0000-0000-000000000000",
        payload: { job }, key: `job-failed:${job}:${new Date().toISOString().slice(0, 13)}` });
    }
  } finally { client.release(); }
}

export async function tick({ now = new Date(), trigger = "SCHEDULE" } = {}) {
  await ensureSchedules();
  // Newly enabled schedules without a slot get one (no immediate run).
  const { rows: fresh } = await pool.query("SELECT * FROM job_schedules WHERE enabled AND next_due_at IS NULL");
  for (const s of fresh) await pool.query("UPDATE job_schedules SET next_due_at = $2 WHERE job = $1 AND next_due_at IS NULL", [s.job, nextDue(s, now)]);

  const { rows: due } = await pool.query("SELECT * FROM job_schedules WHERE enabled AND COALESCE(retry_at, next_due_at) <= $1 ORDER BY next_due_at", [now]);
  const results = [];
  for (const s of due) {
    // A retry re-runs the slot that failed, keeping its idempotency key.
    const runSlot = new Date(s.retry_at ? s.retry_slot : s.next_due_at);
    // Atomic claim: the UPDATE moves the slot into the future, so a
    // concurrent tick (blocked on the row, then re-checking WHERE) no longer
    // matches. Comparison is "due by now", not equality: PostgreSQL keeps
    // microseconds that JavaScript dates drop.
    const { rowCount } = await pool.query(
      `UPDATE job_schedules SET last_started_at = $2, retry_at = NULL, next_due_at = CASE WHEN retry_at IS NULL THEN $3 ELSE next_due_at END
        WHERE job = $1 AND enabled AND COALESCE(retry_at, next_due_at) <= $2`,
      [s.job, now, nextDue(s, now)]);
    if (!rowCount) continue;
    const slotDate = localParts(runSlot, s.timezone).date;
    let result;
    try {
      result = await runJob(s.job, { trigger, today: slotDate, slot: runSlot.toISOString() });
    } catch (error) {
      logServerError(error, undefined, { operation: `scheduler.${s.job}` });
      result = { job: s.job, status: "FAILED" };
    }
    if (result.status === "FAILED") {
      const failures = s.consecutive_failures + 1;
      const giveUp = failures >= s.max_attempts;
      await pool.query("UPDATE job_schedules SET last_status = 'FAILED', last_finished_at = now(), consecutive_failures = $2, retry_at = $3, retry_slot = $4 WHERE job = $1",
        [s.job, giveUp ? 0 : failures, giveUp ? null : new Date(now.getTime() + 2 ** failures * 60_000), giveUp ? null : runSlot]);
      if (giveUp) await notifyFailure(s.job).catch((e) => logServerError(e, undefined, { operation: "scheduler.notify" }));
    } else {
      await pool.query("UPDATE job_schedules SET last_status = $2, last_finished_at = now(), consecutive_failures = 0 WHERE job = $1", [s.job, result.skipped ? "SKIPPED" : "SUCCEEDED"]);
    }
    results.push({ job: s.job, status: result.status ?? "SKIPPED", skipped: result.skipped });
  }
  await pool.query("DELETE FROM scheduler_nonces WHERE received_at < now() - interval '1 day'").catch(() => {});
  return results;
}

// Signed scheduler requests: HMAC-SHA256 over "<timestamp>.<nonce>.<body>"
// with JOB_RUNNER_TOKEN, a timestamp within 5 minutes, and a single-use
// nonce. Returns a reason string when refused, null when accepted.
export async function verifySignedRequest({ timestamp, nonce, signature, body }, env = process.env, now = Date.now()) {
  const token = env.JOB_RUNNER_TOKEN;
  if (!token || token.length < 32) return "disabled";
  if (!/^\d{10,13}$/.test(timestamp ?? "") || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce ?? "") || !/^[0-9a-f]{64}$/.test(signature ?? "")) return "malformed";
  const ts = Number(timestamp.length === 13 ? timestamp : `${timestamp}000`);
  if (Math.abs(now - ts) > 5 * 60_000) return "stale";
  const expected = crypto.createHmac("sha256", token).update(`${timestamp}.${nonce}.${body ?? ""}`).digest();
  const given = Buffer.from(signature, "hex");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return "signature";
  const { rowCount } = await pool.query("INSERT INTO scheduler_nonces (nonce) VALUES ($1) ON CONFLICT DO NOTHING", [nonce]);
  return rowCount ? null : "replay";
}

export function signRequest(body, token, { timestamp = String(Date.now()), nonce = crypto.randomBytes(16).toString("hex") } = {}) {
  return { timestamp, nonce, signature: crypto.createHmac("sha256", token).update(`${timestamp}.${nonce}.${body ?? ""}`).digest("hex") };
}
