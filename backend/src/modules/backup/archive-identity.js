import argon2 from "argon2";
import crypto from "node:crypto";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { ConflictError, ValidationError } from "../../shared/errors/app-error.js";
import { canRun } from "../../shared/reports/center.service.js";
import { CONFIDENTIALITY, providerById, PROVIDERS } from "../../shared/reports/registry.js";
import { getUserProfileById } from "../../shared/users/user-profile.repository.js";

// Management archive service identity (docs/v2/BACKUP.md §3, T-06).
// A system role with no permissions, an inactive account with an unusable
// password, and explicit, audited individual grants limited to read/export
// permissions that some report actually uses. It produces archives through
// the ordinary report providers, so a removed permission or report is
// respected on the next run.

export const ARCHIVE_EMAIL = "archive.service@esdms.invalid";

// Permissions the archive identity may hold: those named by report
// providers, minus anything that acts on records or governs access.
const ACTION = /\.(approve|approve_department|manage|manage_um|create|create_um|edit|edit_draft|delete|delete_draft|submit|reject|cancel|purchase|pricing|grant|activate|deactivate|configure|run|receive|confirm|fallback_receive|mark|finalize|correct|allocate|adjust|assign|review|review_department|review_transferred|respond|retry|authorize|initiate|request|update|regenerate_temp_password|bulk_import|upload|download|verify|exit|return|publish|self\.[a-z_]+)$/;
const NEVER = /^(users\.|roles\.|it_authority\.|permission_overrides\.|cms\.|modules\.|security\.|backup\.|report_center\.)/;
export function allowedArchivePermissions() {
  const codes = new Set(PROVIDERS.flatMap((p) => [...p.permissions, ...(p.requires ?? [])]));
  codes.add("workforce.all_sites");
  codes.add("procurement.view_prices");
  return [...codes].filter((c) => !ACTION.test(c) && !NEVER.test(c)).sort();
}

export async function ensureArchiveIdentity(executor = pool) {
  const found = (await executor.query("SELECT id FROM users WHERE email = $1", [ARCHIVE_EMAIL])).rows[0];
  if (found) return found.id;
  const role = (await executor.query("SELECT id FROM roles WHERE name = 'ARCHIVE_SERVICE'")).rows[0];
  const site = (await executor.query("SELECT id FROM sites WHERE is_active ORDER BY created_at, id LIMIT 1")).rows[0];
  if (!role || !site) throw new ConflictError("The archive service identity can't be created yet (no site).");
  // An argon2 hash of 64 random bytes nobody keeps: the account can never
  // authenticate, and it's inactive besides.
  const hash = await argon2.hash(crypto.randomBytes(64).toString("hex"));
  return (await executor.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, site_id, is_active, must_change_password)
     VALUES ($1,$2,'Management archive service',$3,$4,false,false) ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`,
    [ARCHIVE_EMAIL, hash, role.id, site.id])).rows[0].id;
}

// The actor reports run as: effective permissions exactly as authentication
// computes them (role grants + GRANT − DENY), its site and department.
export async function archiveActor() {
  const id = await ensureArchiveIdentity();
  const p = await getUserProfileById(id);
  if (p.role !== "ARCHIVE_SERVICE" || p.is_active) throw new ConflictError("The archive identity has been altered; archives are refused until it's restored.");
  return { id: p.id, role: p.role, siteId: p.site_id, departmentId: p.department_id, employeeId: null, permissions: new Set(p.permissions), archive: true };
}

export async function archiveScope() {
  const actor = await archiveActor();
  const { rows: [u] } = await pool.query("SELECT s.name AS site, d.name AS department FROM users u JOIN sites s ON s.id = u.site_id LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1", [actor.id]);
  const { rows: sites } = await pool.query("SELECT id, name FROM sites WHERE is_active ORDER BY name");
  // Report metadata only (titles and levels), so the selection can be made
  // by staff who can't run these reports themselves.
  const reports = PROVIDERS.filter((p) => !p.self).map((p) => ({ id: p.id, title: p.title, category: p.category, confidentiality: p.confidentiality, available: canRun(actor, p),
    missing: [...(p.permissions.some((c) => actor.permissions.has(c)) ? [] : [p.permissions[0]]), ...(p.requires ?? []).filter((c) => !actor.permissions.has(c))] }));
  return { siteId: actor.siteId, departmentId: actor.departmentId, site: u.site, department: u.department, permissions: [...actor.permissions].sort(), allowed: allowedArchivePermissions(), sites, reports };
}

// Replaces the identity's grants, site and department. Every code must be
// on the allowed list; anything else is refused, not silently dropped.
export async function setArchiveScope(actor, { permissions, siteId, departmentId }) {
  const allowed = new Set(allowedArchivePermissions());
  const bad = (permissions ?? []).filter((c) => !allowed.has(c));
  if (bad.length) throw new ValidationError(`These permissions can't be given to the archive identity: ${bad.join(", ")}.`);
  return withTransaction(async (client) => {
    const id = await ensureArchiveIdentity(client);
    if (siteId) {
      const ok = (await client.query("SELECT 1 FROM sites WHERE id = $1 AND is_active", [siteId])).rowCount;
      if (!ok) throw new ValidationError("Unknown site.");
    }
    if (departmentId) {
      const ok = (await client.query("SELECT 1 FROM departments WHERE id = $1 AND ($2::uuid IS NULL OR site_id = $2)", [departmentId, siteId ?? null])).rowCount;
      if (!ok) throw new ValidationError("The department isn't at that site.");
    }
    await client.query("UPDATE users SET site_id = COALESCE($2, site_id), department_id = $3 WHERE id = $1", [id, siteId ?? null, departmentId ?? null]);
    await client.query("DELETE FROM user_permission_overrides WHERE user_id = $1 AND effect = 'GRANT'", [id]);
    for (const code of permissions ?? []) {
      await client.query(`INSERT INTO user_permission_overrides (user_id, permission_id, effect, granted_by_user_id, reason)
        SELECT $1, id, 'GRANT', $2, 'Management archive scope' FROM permissions WHERE code = $3`, [id, actor.id, code]);
    }
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetUserId: id, action: "ARCHIVE_SCOPE_CHANGED", metadata: { permissions, siteId: siteId ?? null, departmentId: departmentId ?? null } });
    return { updated: true };
  });
}

const RANK = Object.fromEntries(CONFIDENTIALITY.map((c, i) => [c, i]));

// Checks an archive selection against the identity's CURRENT permissions
// and the confidentiality ceiling. Returns the problems (empty = valid).
export async function checkArchiveSelection(reports, maxConfidentiality) {
  const actor = await archiveActor();
  const problems = [];
  if (!reports.length) problems.push({ problem: "No reports are selected for the archive." });
  for (const r of reports) {
    const p = providerById(r.id);
    if (!p) { problems.push({ id: r.id, problem: "This report no longer exists." }); continue; }
    if (p.self) problems.push({ id: r.id, title: p.title, problem: "Self-service reports can't be archived." });
    else if (!canRun(actor, p)) problems.push({ id: r.id, title: p.title, problem: "The archive identity doesn't have the permission this report needs." });
    if (RANK[p.confidentiality] > RANK[maxConfidentiality]) problems.push({ id: r.id, title: p.title, problem: `This report is ${p.confidentiality.toLowerCase()}, above the archive's allowed level.` });
  }
  return { actor, problems };
}
