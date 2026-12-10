import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { ConflictError } from "../../shared/errors/app-error.js";

export async function readStructuredSetting(key, decode) {
  const { rows: [row] } = await pool.query("SELECT value, revision FROM cms_settings WHERE key = $1", [key]);
  return { revision: row?.revision ?? null, value: decode(row?.value) };
}

export async function readSettingHistory(key) {
  const { rows } = await pool.query(
    `SELECT a.created_at AS "createdAt", users.full_name AS actor,
            (a.metadata ->> 'revision')::integer AS revision
       FROM governance_audit_log a JOIN users ON users.id = a.actor_user_id
      WHERE a.action = 'CMS_SETTING_CHANGED' AND a.metadata ->> 'key' = $1
      ORDER BY revision DESC LIMIT 25`, [key]);
  return rows;
}

export async function writeStructuredSetting(actor, key, { revision, value }, decode) {
  return withTransaction(async (client) => {
    const { rows: [current] } = await client.query(
      "SELECT value, revision FROM cms_settings WHERE key = $1 FOR UPDATE", [key]);
    if (!current || current.revision !== revision) {
      throw new ConflictError("Configuration changed. Reload before saving.");
    }
    const encoded = JSON.stringify(value);
    if (encoded === current.value) return { revision, value };
    const { rows: [next] } = await client.query(
      `UPDATE cms_settings SET value = $2, revision = revision + 1, updated_at = now(), updated_by_user_id = $3
        WHERE key = $1 RETURNING revision`, [key, encoded, actor.id]);
    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      action: "CMS_SETTING_CHANGED",
      metadata: { key, revision: next.revision, before: decode(current.value), after: value },
    });
    return { revision: next.revision, value };
  });
}
