import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../audit/governance-audit.repository.js";
import { withTransaction } from "../db/with-transaction.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors/app-error.js";
import { definitionOf, present } from "./registry.js";
import { renderNotificationTemplate, templateInput, templateVariables } from "./template-format.js";

function eventFor(type) {
  const event = definitionOf(type);
  if (!event) throw new NotFoundError("Notification event not found.");
  return event;
}

function assertManager(actor) {
  if (!actor.permissions.has("notifications.manage")) throw new ForbiddenError();
}

const editable = (event) => !event.mandatory && event.channels.includes("IN_APP");

function parse(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) throw new ValidationError("Invalid notification wording.", z.flattenError(result.error));
  return result.data;
}

function sample(event, template) {
  const row = { event_type: event.type, entity_type: "SYNTHETIC", payload: { date: "2026-10-15" } };
  const { title, summary } = renderNotificationTemplate(event, row, present(row), template);
  return { title, summary };
}

export async function templateEditor(actor, type) {
  assertManager(actor);
  const event = eventFor(type);
  const { rows } = await pool.query(
    `SELECT v.revision, v.title, v.summary, v.created_at AS "createdAt", u.full_name AS actor
       FROM notification_template_versions v LEFT JOIN users u ON u.id = v.created_by_user_id
      WHERE v.event_type = $1 ORDER BY v.revision DESC LIMIT 25`, [type]);
  const latest = rows[0];
  const template = { title: latest?.title ?? null, summary: latest?.summary ?? null };
  return {
    event: type, description: event.title, editable: editable(event),
    variables: templateVariables(event), revision: latest?.revision ?? 0, template,
    preview: sample(event, template), history: rows,
  };
}

export function previewTemplate(actor, type, body) {
  assertManager(actor);
  const event = eventFor(type);
  return sample(event, parse(templateInput(event), body));
}

export async function saveTemplate(actor, type, body) {
  assertManager(actor);
  const event = eventFor(type);
  if (!editable(event)) throw new ForbiddenError("Only optional in-app notices can be edited.");
  const { revision, template } = parse(z.strictObject({ revision: z.number().int().nonnegative(), template: templateInput(event) }), body);
  return withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`notification-template:${type}`]);
    const { rows: [latest] } = await client.query(
      "SELECT revision, title, summary FROM notification_template_versions WHERE event_type = $1 ORDER BY revision DESC LIMIT 1", [type]);
    if ((latest?.revision ?? 0) !== revision) throw new ConflictError("Template changed. Reload before saving.");
    const before = { title: latest?.title ?? null, summary: latest?.summary ?? null };
    if (before.title === template.title && before.summary === template.summary) return { revision, template };
    const nextRevision = revision + 1;
    await client.query(
      `INSERT INTO notification_template_versions (event_type, revision, title, summary, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5)`, [type, nextRevision, template.title, template.summary, actor.id]);
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, action: "CMS_SETTING_CHANGED",
      metadata: { key: `notification.template.${type}`, revision: nextRevision, before, after: template },
    });
    return { revision: nextRevision, template };
  });
}
