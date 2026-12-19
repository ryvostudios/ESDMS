import { randomUUID } from "node:crypto";
import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../shared/errors/app-error.js";
import { effectiveStates, MODULES } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { parse } from "./cms.service.js";

const MODULE_OPTIONS = MODULES.filter((module) => module.status === "implemented").map(({ id, name }) => ({ id, name }));
const AUDIENCES = ["ALL", "EMPLOYEE", "HR", "IT"];
const STATES = ["DRAFT", "PUBLISHED", "ARCHIVED"];
const CONTENT = z.strictObject({
  title: z.string().trim().min(1).max(120).regex(/^[^<>\u0000-\u001f\u007f]+$/),
  body: z.string().trim().min(1).max(6000).regex(/^[^<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+$/),
  moduleId: z.string().refine((id) => MODULE_OPTIONS.some((module) => module.id === id)).nullable(),
  audience: z.enum(AUDIENCES),
});
const QUERY = z.strictObject({ search: z.string().trim().max(80).optional() });
const FIELDS = `article_id AS id, revision, state, module_id AS "moduleId", title, audience, created_at AS "createdAt"`;

function searchPattern(query) {
  const { search } = parse(QUERY, query);
  return search ? `%${search.replace(/[%_\\]/g, "\\$&")}%` : null;
}

function readAudiences(actor) {
  const audiences = ["ALL"];
  if (actor.employeeId) audiences.push("EMPLOYEE");
  if (["workforce.configuration.manage", "leave.review"].some((code) => actor.permissions.has(code))) audiences.push("HR");
  if (["cms.system.view", "cms.content.manage"].some((code) => actor.permissions.has(code))) audiences.push("IT");
  return audiences;
}

function assertEditor(actor) {
  if (!actor.permissions.has("cms.content.manage")) throw new ForbiddenError();
}

export async function publishedHelp(actor, query) {
  const search = searchPattern(query);
  const modules = effectiveStates(await restrictedStateRows(), actor.siteId);
  const available = MODULE_OPTIONS.map(({ id }) => id).filter((id) => ["ENABLED", "READ_ONLY"].includes(modules[id]));
  const { rows } = await pool.query(
    `WITH visible AS (
       SELECT DISTINCT ON (article_id) * FROM help_article_versions
        WHERE state <> 'DRAFT' ORDER BY article_id, revision DESC
     )
     SELECT ${FIELDS}, body FROM visible WHERE state = 'PUBLISHED'
       AND (module_id IS NULL OR module_id = ANY($1::text[])) AND audience = ANY($2::text[])
       AND ($3::text IS NULL OR title ILIKE $3 OR body ILIKE $3)
       ORDER BY title, article_id LIMIT 50`,
    [available, readAudiences(actor), search],
  );
  return rows;
}

export async function helpEditor(actor, query) {
  assertEditor(actor);
  const { rows } = await pool.query(
    `WITH latest AS (
       SELECT DISTINCT ON (article_id) * FROM help_article_versions ORDER BY article_id, revision DESC
     )
     SELECT ${FIELDS} FROM latest WHERE ($1::text IS NULL OR title ILIKE $1)
     ORDER BY created_at DESC, article_id LIMIT 100`,
    [searchPattern(query)],
  );
  return { articles: rows, modules: MODULE_OPTIONS, audiences: AUDIENCES };
}

export async function helpHistory(actor, id) {
  assertEditor(actor);
  const { rows } = await pool.query(
    `SELECT ${FIELDS}, body FROM help_article_versions
      WHERE article_id = $1 ORDER BY revision DESC LIMIT 25`, [id]);
  if (!rows.length) throw new NotFoundError("Help article not found.");
  return rows;
}

export async function saveHelp(actor, id, input) {
  assertEditor(actor);
  const request = id === null
    ? { revision: 0, state: "DRAFT", content: parse(CONTENT, input) }
    : parse(z.strictObject({ revision: z.number().int().positive(), state: z.enum(STATES), content: CONTENT }), input);
  const articleId = id ?? randomUUID();
  return withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`help-article:${articleId}`]);
    const { rows: [latest] } = await client.query(
      "SELECT revision, state FROM help_article_versions WHERE article_id = $1 ORDER BY revision DESC LIMIT 1", [articleId]);
    if (id !== null && !latest) throw new NotFoundError("Help article not found.");
    if ((latest?.revision ?? 0) !== request.revision) throw new ConflictError("Help article changed. Reload before saving.");
    if (latest?.state === "ARCHIVED" && request.state === "PUBLISHED") {
      throw new ConflictError("Save an archived article as a draft before republishing.");
    }
    const { moduleId, audience, title, body } = request.content;
    const { rows: [row] } = await client.query(
      `INSERT INTO help_article_versions (article_id, revision, state, module_id, audience, title, body, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING ${FIELDS}, body`,
      [articleId, request.revision + 1, request.state, moduleId, audience, title, body, actor.id]);
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, action: "CMS_SETTING_CHANGED",
      metadata: { key: "help.article", articleId, revision: row.revision, before: latest?.state ?? null, after: row.state, moduleId, audience },
    });
    return row;
  });
}
