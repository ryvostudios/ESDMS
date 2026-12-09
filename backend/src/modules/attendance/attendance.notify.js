import { enqueue } from "../../shared/notifications/outbox.repository.js";
import { resolveEligibleRecipients } from "../../shared/notifications/recipient-resolver.js";

// Attendance notifications go through the shared durable outbox (IN_APP).
// Idempotency keys make every notice safe to re-send on retry: the outbox
// ignores a duplicate key.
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
