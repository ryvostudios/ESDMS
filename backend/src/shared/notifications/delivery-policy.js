import { categoryOf, definitionOf } from "./registry.js";

// Applied to every outbox write (outbox.repository.enqueue), so every
// producer — old or new — gets the same rules (docs/v2/NOTIFICATIONS.md §3):
// - an IN_APP row addressed to a user is dropped if that user (or the
//   company default) turned the event or its category off, unless the event
//   is mandatory;
// - a PUSH row is added for users with an active push subscription and push
//   enabled (default off), carrying no payload — the lock-screen text comes
//   from the registry's generic title.
// Role-addressed rows (shared by a role at a site) are left as they are.
// Preferences only ever remove deliveries; they never add recipients.
export async function applyDeliveryPolicy(client, notifications) {
  const userRows = notifications.filter((n) => n.channel === "IN_APP" && n.recipientUserId);
  if (!userRows.length) return notifications;
  const users = [...new Set(userRows.map((n) => n.recipientUserId))];
  const keys = [...new Set(userRows.flatMap((n) => [`event:${n.eventType}`, `category:${categoryOf(definitionOf(n.eventType), { entity_type: n.entityType })}`]))];
  // Sequential: one transaction client runs one query at a time.
  const { rows: prefs } = await client.query("SELECT user_id, pref_key, channel, enabled FROM notification_preferences WHERE user_id = ANY($1::uuid[]) AND pref_key = ANY($2)", [users, keys]);
  const { rows: defaults } = await client.query("SELECT pref_key, channel, enabled FROM notification_defaults WHERE pref_key = ANY($1)", [keys]);
  const { rows: subs } = await client.query("SELECT DISTINCT user_id FROM push_subscriptions WHERE user_id = ANY($1::uuid[]) AND revoked_at IS NULL", [users]);
  const hasPush = new Set(subs.map((s) => s.user_id));
  const setting = (userId, key, channel) =>
    prefs.find((p) => p.user_id === userId && p.pref_key === key && p.channel === channel)?.enabled
    ?? defaults.find((d) => d.pref_key === key && d.channel === channel)?.enabled;
  const enabled = (n, channel) => {
    const def = definitionOf(n.eventType);
    if (def?.mandatory) return true;
    const category = categoryOf(def, { entity_type: n.entityType });
    return setting(n.recipientUserId, `event:${n.eventType}`, channel) ?? setting(n.recipientUserId, `category:${category}`, channel) ?? channel === "IN_APP";
  };
  const out = [];
  for (const n of notifications) {
    if (n.channel !== "IN_APP" || !n.recipientUserId) { out.push(n); continue; }
    if (enabled(n, "IN_APP")) out.push(n);
    const def = definitionOf(n.eventType);
    if ((def?.channels ?? []).includes("PUSH") && hasPush.has(n.recipientUserId) && enabled(n, "PUSH")) {
      out.push({ channel: "PUSH", eventType: n.eventType, entityType: n.entityType, entityId: n.entityId, recipientUserId: n.recipientUserId,
        recipientSiteId: n.recipientSiteId, idempotencyKey: n.idempotencyKey ? `${n.idempotencyKey}:push` : null, payload: {} });
    }
  }
  return out;
}
