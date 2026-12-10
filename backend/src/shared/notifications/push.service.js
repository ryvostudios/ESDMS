import * as webpush from "web-push";
import { z } from "zod";
import pool from "../../config/database.js";
import { NotFoundError, ValidationError } from "../errors/app-error.js";
import { pushText } from "./registry.js";

// Browser/PWA push (docs/v2/NOTIFICATIONS.md §3). Standards-based Web Push
// (VAPID) via the maintained `web-push` library. Keys come only from the
// environment (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT) and are
// never committed or returned (only the public key is). Without them push
// is reported "not configured" and PUSH jobs are recorded DISABLED.

const STALE_MS = 24 * 3600 * 1000;

export function pushConfig(env = process.env) {
  const configured = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
  return { configured, publicKey: configured ? env.VAPID_PUBLIC_KEY : null };
}

const subscribeSchema = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith("https://"), "Push endpoints must be https."),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }).strict(),
  label: z.string().trim().max(120).optional(),
}).strict();

// One browser profile = one endpoint. If another account subscribed this
// same browser before (a shared device), the endpoint now belongs to the
// user who just signed in and opted in; the previous owner stops receiving.
export async function subscribe(user, body) {
  const r = subscribeSchema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError("Invalid push subscription.", z.flattenError(r.error));
  const s = r.data;
  const { rows: [row] } = await pool.query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device_label)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
       device_label = EXCLUDED.device_label, revoked_at = NULL, failure_count = 0, created_at = CURRENT_TIMESTAMP
     RETURNING id, device_label, created_at`,
    [user.id, s.endpoint, s.keys.p256dh, s.keys.auth, s.label ?? null]);
  return { id: row.id, label: row.device_label, createdAt: row.created_at };
}

// Endpoints are never returned, only an id and a label.
export async function devices(user) {
  const { rows } = await pool.query(
    "SELECT id, device_label, created_at, last_success_at FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC", [user.id]);
  return rows.map((d) => ({ id: d.id, label: d.device_label ?? "Browser", createdAt: d.created_at, lastDeliveredAt: d.last_success_at }));
}

export async function revoke(user, { id, endpoint }) {
  const { rowCount } = await pool.query(
    `UPDATE push_subscriptions SET revoked_at = CURRENT_TIMESTAMP
      WHERE user_id = $1 AND revoked_at IS NULL AND (($2::uuid IS NOT NULL AND id = $2) OR ($3::text IS NOT NULL AND endpoint = $3))`,
    [user.id, id ?? null, endpoint ?? null]);
  if (!rowCount && id) throw new NotFoundError("Device not found.");
  return { revoked: rowCount };
}

// Outbox delivery for one PUSH row. Returns the status to record.
export async function deliverPush(item, { sender = webpush, env = process.env, now = Date.now() } = {}) {
  if (now - new Date(item.created_at).getTime() > STALE_MS) return { status: "VOID" };
  const config = pushConfig(env);
  if (!config.configured) return { status: "DISABLED" };
  const { rows: subs } = await pool.query("SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL", [item.recipient_user_id]);
  if (!subs.length) return { status: "VOID" };
  const body = JSON.stringify(pushText(item));
  let delivered = 0;
  let failure = null;
  for (const s of subs) {
    try {
      await sender.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
        TTL: 3600, urgency: "normal", vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY } });
      delivered += 1;
      await pool.query("UPDATE push_subscriptions SET last_success_at = CURRENT_TIMESTAMP, failure_count = 0 WHERE id = $1", [s.id]);
    } catch (error) {
      // Gone or not found: the browser dropped this subscription for good.
      if ([404, 410].includes(error?.statusCode)) await pool.query("UPDATE push_subscriptions SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1", [s.id]);
      else {
        failure = error;
        await pool.query("UPDATE push_subscriptions SET failure_count = failure_count + 1 WHERE id = $1", [s.id]);
      }
    }
  }
  if (delivered) return { status: "SENT" };
  if (failure) throw failure;
  return { status: "VOID" };
}
