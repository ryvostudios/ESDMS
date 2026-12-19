import pool from "../../config/database.js";

// Only non-ENABLED rows can restrict anything, so the hot path reads just
// those. The table is tiny (one row per module per scope) and indexed.
export async function restrictedStateRows(executor = pool) {
  const { rows } = await executor.query(
    "SELECT module_id, site_id, state FROM module_states WHERE state <> 'ENABLED'",
  );
  return rows;
}

export async function allStateRows(executor = pool) {
  const { rows } = await executor.query(
    `SELECT ms.module_id, ms.site_id, s.name AS site_name, ms.state, ms.reason, ms.revision,
            ms.changed_at, u.full_name AS changed_by
       FROM module_states ms
       LEFT JOIN users u ON u.id = ms.changed_by_user_id
       LEFT JOIN sites s ON s.id = ms.site_id
      ORDER BY ms.module_id, ms.site_id NULLS FIRST`,
  );
  return rows;
}

export async function upsertState(client, { moduleId, siteId, state, reason, actorId }) {
  // Two partial unique indexes: one company-wide row, one row per site.
  const target = siteId === null ? "(module_id) WHERE site_id IS NULL" : "(module_id, site_id) WHERE site_id IS NOT NULL";
  const { rows } = await client.query(
    `INSERT INTO module_states (module_id, site_id, state, reason, changed_by_user_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ${target}
     DO UPDATE SET state = EXCLUDED.state, reason = EXCLUDED.reason,
       changed_by_user_id = EXCLUDED.changed_by_user_id, changed_at = CURRENT_TIMESTAMP,
       revision = module_states.revision + 1
     RETURNING revision`,
    [moduleId, siteId, state, reason, actorId],
  );
  return rows[0];
}
