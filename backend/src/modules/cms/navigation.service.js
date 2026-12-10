import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { ConflictError, ForbiddenError } from "../../shared/errors/app-error.js";
import { MODULES } from "../../shared/modules/module-registry.js";
import { parse } from "./cms.service.js";

const KEY = "navigation.primary";
const paths = new Set(["/actions", "/announcements"]);
for (const module of MODULES) {
  if (module.status !== "implemented" || module.core || module.id === "backup") continue;
  for (const item of module.navigation) paths.add(item.path);
}

const label = z.string().trim().min(1).max(48).regex(/^[\p{L}\p{M}\p{N} &'().,–-]+$/u);
const entries = z.array(z.strictObject({
  path: z.string().refine((value) => paths.has(value), "Choose a supported navigation destination."),
  label: label.optional(),
  group: label.optional(),
  hidden: z.boolean().optional(),
})).max(paths.size).refine(
  (items) => new Set(items.map((item) => item.path)).size === items.length,
  "A destination can appear only once.",
);
const input = z.strictObject({ revision: z.number().int().positive(), entries });

function readEntries(value) {
  try {
    const result = entries.safeParse(JSON.parse(value));
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

export async function getNavigation() {
  const { rows: [row] } = await pool.query("SELECT value, revision FROM cms_settings WHERE key = $1", [KEY]);
  return { revision: row?.revision ?? null, entries: readEntries(row?.value) };
}

export async function getNavigationEditor() {
  const [settings, history] = await Promise.all([
    getNavigation(),
    pool.query(
      `SELECT a.created_at AS "createdAt", users.full_name AS actor,
              (a.metadata ->> 'revision')::integer AS revision
         FROM governance_audit_log a
         JOIN users ON users.id = a.actor_user_id
        WHERE a.action = 'CMS_SETTING_CHANGED' AND a.metadata ->> 'key' = $1
        ORDER BY revision DESC LIMIT 25`, [KEY]),
  ]);
  return { ...settings, paths: [...paths], history: history.rows };
}

export async function saveNavigation(actor, body) {
  if (!actor.permissions.has("cms.content.manage")) throw new ForbiddenError();
  const next = parse(input, body);
  return withTransaction(async (client) => {
    const { rows: [current] } = await client.query(
      "SELECT value, revision FROM cms_settings WHERE key = $1 FOR UPDATE", [KEY]);
    if (!current || current.revision !== next.revision) {
      throw new ConflictError("Navigation changed. Reload before saving.");
    }
    const value = JSON.stringify(next.entries);
    if (value === current.value) return next;
    const { rows: [{ revision }] } = await client.query(
      `UPDATE cms_settings SET value = $2, revision = revision + 1, updated_at = now(), updated_by_user_id = $3
        WHERE key = $1 RETURNING revision`, [KEY, value, actor.id]);
    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      action: "CMS_SETTING_CHANGED",
      metadata: { key: KEY, revision, before: readEntries(current.value), after: next.entries },
    });
    return { revision, entries: next.entries };
  });
}
