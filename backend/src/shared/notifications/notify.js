import { enqueue } from "./outbox.repository.js";
import { resolveEligibleRecipients } from "./recipient-resolver.js";

// The entry point modules use to notify specific users or a capability.
// Recipients are decided by the producing module; enqueue() then applies
// preferences and push fan-out for every producer (delivery-policy.js).
// Idempotency keys make every notice safe to re-send.
export async function notifyUsers(client, userIds, { eventType, entityType, entityId, siteId, payload, key }) {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (!unique.length) return 0;
  await enqueue(client, unique.map((userId) => ({
    channel: "IN_APP", eventType, entityType, entityId, recipientUserId: userId, recipientSiteId: siteId,
    idempotencyKey: `${key}:${userId}`, payload,
  })));
  return unique.length;
}

export async function notifyCapability(client, capabilityCode, siteId, notice) {
  const ids = await resolveEligibleRecipients({ capabilityCode, siteId, executor: client });
  return notifyUsers(client, ids, { ...notice, siteId });
}
