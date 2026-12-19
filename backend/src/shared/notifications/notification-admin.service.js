import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../audit/governance-audit.repository.js";
import { ConflictError, NotFoundError } from "../errors/app-error.js";
import { pushConfig } from "./push.service.js";
import { PLANNED_CATEGORIES, catalog } from "./registry.js";
import { isWhatsAppDeliveryEnabled } from "./whatsapp-provider.js";

// Notification Management (notifications.manage). Metadata only: event
// types, channels, statuses and counts — never payloads, recipients'
// phone numbers or provider credentials.

export function eventCatalog() {
  return { events: catalog(), plannedCategories: PLANNED_CATEGORIES };
}

// Honest provider states: CONFIGURED / NOT_CONFIGURED / SIMULATED /
// NOT_AVAILABLE, plus whether delivery has actually been seen. Nothing here
// claims production verification.
export async function health() {
  const { rows } = await pool.query(
    `SELECT channel, status, count(*)::int AS n FROM notification_outbox WHERE created_at > now() - interval '7 days' GROUP BY 1, 2 ORDER BY 1, 2`);
  const { rows: [push] } = await pool.query("SELECT count(*) FILTER (WHERE revoked_at IS NULL)::int AS active, max(last_success_at) AS last FROM push_subscriptions");
  const whatsapp = isWhatsAppDeliveryEnabled();
  const pc = pushConfig();
  return {
    providers: [
      { channel: "IN_APP", state: "CONFIGURED", verification: "Delivered inside D-SET; no external provider." },
      { channel: "PUSH", state: pc.configured ? "CONFIGURED" : "NOT_CONFIGURED",
        verification: pc.configured ? (push.last ? `Last delivery accepted by a push service: ${push.last.toISOString()}` : "Configured but no delivery seen yet") : "VAPID keys are not set on this server.",
        activeDevices: push.active },
      { channel: "WHATSAPP", state: whatsapp ? "CONFIGURED" : "SIMULATED", verification: whatsapp ? "Official provider configured; production delivery not verified by D-SET." : "Simulated: messages are recorded, nothing is sent." },
      { channel: "EMAIL", state: "NOT_AVAILABLE", verification: "Not implemented. A company system sender is planned separately from Company Mail (Phase 10)." },
    ],
    activity: rows,
  };
}

export async function failures() {
  const { rows } = await pool.query(
    `SELECT id, channel, event_type, entity_type, status, attempts, last_error, created_at FROM notification_outbox
      WHERE status IN ('FAILED','UNCERTAIN') ORDER BY created_at DESC LIMIT 100`);
  return rows.map((r) => ({ ...r, retryable: r.status === "FAILED" && r.channel !== "IN_APP" }));
}

// Only a definite failure can be retried. UNCERTAIN external deliveries may
// already have reached someone, so they are never resent from here.
export async function retry(actor, id) {
  const { rows: [row] } = await pool.query("SELECT id, channel, status, event_type FROM notification_outbox WHERE id = $1", [id]);
  if (!row) throw new NotFoundError("Delivery not found.");
  if (row.status === "UNCERTAIN") throw new ConflictError("This delivery may already have been received, so it can't be resent automatically.");
  if (row.status !== "FAILED" || row.channel === "IN_APP") throw new ConflictError("Only a failed external or background delivery can be retried.");
  const updated = await pool.query("UPDATE notification_outbox SET status = 'PENDING', attempts = 0, last_error = NULL, locked_at = NULL WHERE id = $1 AND status = 'FAILED'", [id]);
  if (!updated.rowCount) throw new ConflictError("This delivery was already retried or changed. Refresh the list.");
  await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "NOTIFICATION_RETRIED", metadata: { outboxId: id, channel: row.channel, eventType: row.event_type } });
  return { retried: true };
}

// V2.1 Phase D: give up on a failed or uncertain delivery. VOID is final: the
// dispatcher never picks it up again, so it can never be sent twice.
export async function voidDelivery(actor, id, reason) {
  const { rows: [row] } = await pool.query(
    "UPDATE notification_outbox SET status = 'VOID', locked_at = NULL WHERE id = $1 AND status IN ('FAILED','UNCERTAIN') RETURNING id, channel, event_type",
    [id],
  );
  if (!row) throw new ConflictError("Only a failed or uncertain delivery can be voided.");
  await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "NOTIFICATION_VOIDED", metadata: { outboxId: id, channel: row.channel, eventType: row.event_type, reason } });
  return { voided: true };
}

export async function jobRuns() {
  const { rows } = await pool.query("SELECT job, run_key, status, trigger, attempts, result, error, started_at, finished_at FROM job_runs ORDER BY started_at DESC LIMIT 100");
  return rows;
}
