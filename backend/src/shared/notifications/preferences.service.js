import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../audit/governance-audit.repository.js";
import { withTransaction } from "../db/with-transaction.js";
import { ValidationError } from "../errors/app-error.js";
import { pushConfig } from "./push.service.js";
import { CATEGORIES, EVENTS, PLANNED_CATEGORIES } from "./registry.js";

// Notification preferences (docs/v2/NOTIFICATIONS.md §3). A preference can
// only switch a delivery off; it never adds recipients or grants access.
// Mandatory events (security notices, direct assignments, required answers)
// can't be turned off by anyone. Built-in defaults: in-app on, push off.

const USER_CHANNELS = ["IN_APP", "PUSH"];
const itemSchema = z.object({ key: z.string().regex(/^(category|event):[A-Z0-9_]{2,60}$/), channel: z.enum(USER_CHANNELS), enabled: z.boolean() }).strict();
const saveSchema = z.object({ items: z.array(itemSchema).min(1).max(200) }).strict();

function validate(items) {
  for (const i of items) {
    const [kind, id] = i.key.split(":");
    if (kind === "category" && !CATEGORIES[id]) throw new ValidationError(`Unknown category ${id}.`);
    if (kind === "event") {
      const def = EVENTS.get(id);
      if (!def) throw new ValidationError(`Unknown notification ${id}.`);
      if (def.mandatory && !i.enabled) throw new ValidationError(`"${def.title}" is required and can't be turned off.`);
    }
  }
}

function shape(rows, defaults) {
  const value = (key, channel) => rows.find((r) => r.pref_key === key && r.channel === channel)?.enabled
    ?? defaults.find((d) => d.pref_key === key && d.channel === channel)?.enabled ?? channel === "IN_APP";
  return Object.entries(CATEGORIES).map(([id, label]) => ({
    id, label,
    channels: Object.fromEntries(USER_CHANNELS.map((c) => [c, value(`category:${id}`, c)])),
    events: [...EVENTS.values()].filter((e) => (typeof e.category === "function" ? id === "LEAVE" : e.category === id))
      .map((e) => ({ type: e.type, title: e.title, mandatory: e.mandatory, channels: Object.fromEntries(USER_CHANNELS.map((c) => [c, e.mandatory || value(`event:${e.type}`, c)])) })),
  }));
}

export async function getPreferences(user) {
  const [{ rows }, { rows: defaults }, { rows: [{ n }] }] = await Promise.all([
    pool.query("SELECT pref_key, channel, enabled FROM notification_preferences WHERE user_id = $1", [user.id]),
    pool.query("SELECT pref_key, channel, enabled FROM notification_defaults"),
    pool.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL", [user.id]),
  ]);
  const push = pushConfig();
  return {
    categories: shape(rows, defaults),
    channels: [
      { id: "IN_APP", label: "In the app", state: "AVAILABLE" },
      { id: "PUSH", label: "Browser and phone push", state: push.configured ? (n ? "AVAILABLE" : "NO_DEVICE") : "NOT_CONFIGURED" },
      { id: "EMAIL", label: "Email", state: "NOT_AVAILABLE", note: "Planned with a company system sender; not available yet." },
      { id: "WHATSAPP", label: "WhatsApp", state: "NOT_AVAILABLE", note: "Used only for operational documents (gate passes, IPOs, delivery challans), not personal notifications." },
    ],
    digest: { state: "NOT_AVAILABLE", note: "Digests aren't available yet; each notification arrives on its own." },
    planned: PLANNED_CATEGORIES,
  };
}

export async function savePreferences(user, body) {
  const r = saveSchema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError("Invalid preferences.", z.flattenError(r.error));
  validate(r.data.items);
  await withTransaction(async (client) => {
    for (const i of r.data.items) {
      await client.query(
        `INSERT INTO notification_preferences (user_id, pref_key, channel, enabled) VALUES ($1,$2,$3,$4)
         ON CONFLICT (user_id, pref_key, channel) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = CURRENT_TIMESTAMP`,
        [user.id, i.key, i.channel, i.enabled]);
    }
  });
  return getPreferences(user);
}

export async function getDefaults() {
  const { rows } = await pool.query("SELECT pref_key, channel, enabled FROM notification_defaults");
  return { categories: shape([], rows) };
}

// Company-wide defaults (notifications.manage). A user's own choice wins.
export async function saveDefaults(actor, body) {
  const r = saveSchema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError("Invalid defaults.", z.flattenError(r.error));
  validate(r.data.items);
  await withTransaction(async (client) => {
    for (const i of r.data.items) {
      await client.query(
        `INSERT INTO notification_defaults (pref_key, channel, enabled, updated_by_user_id) VALUES ($1,$2,$3,$4)
         ON CONFLICT (pref_key, channel) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = CURRENT_TIMESTAMP`,
        [i.key, i.channel, i.enabled, actor.id]);
    }
    await recordGovernanceAudit(client, { actorUserId: actor.id, action: "NOTIFICATION_DEFAULTS_CHANGED", metadata: { items: r.data.items } });
  });
  return getDefaults();
}
