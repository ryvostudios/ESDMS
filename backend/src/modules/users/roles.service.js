import { DELEGATION_WINDOW_OPEN } from "../../shared/users/user-profile.query.js";
import { z } from "zod";
import pool from "../../config/database.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { moduleForPermission } from "../../shared/modules/module-registry.js";
import { PROTECTED_ROLES, canDelegatePermissions, isConfidentialDataPermission, isProtectedAuthorityPermission, isReservedDelegationPermission } from "./users.authorization.js";
import { hasCompanyWideAdministration } from "../../shared/authorization/platform-authority.js";
import { ROLE_TEMPLATES } from "./role-templates.js";

// Company-defined roles (docs/v2/DECISIONS.md V2-ADR-006).
// - System roles (the original eight) are read-only; duplicate to customise.
// - A role can only contain permissions its editor may delegate
//   (canDelegatePermissions: held + not reserved; CEO unrestricted).
// - Roles created below company level belong to the editor's site and can
//   only be assigned there; company-wide roles are a company-wide authority.

const NAME = z.string().trim().min(2).max(60).regex(/^[A-Za-z][A-Za-z0-9 &()/'-]*$/, "Use letters, numbers, spaces and - & ( ) / ' only.");
const RESERVED_NAMES = new Set(["ceo", "it_manager", "it manager", "system administrator", "system_administrator", "admin"]);

export const roleInputSchema = z.object({
  name: NAME,
  description: z.string().trim().max(500).default(""),
  fieldAudience: z.enum(["NONE", "HR", "MANAGEMENT"]).default("NONE"),
  siteId: z.string().uuid().nullable().optional(),
  permissions: z.array(z.string().min(3).max(100)).max(300),
  templateKey: z.string().max(60).optional(),
}).strict();
export const roleUpdateSchema = roleInputSchema.omit({ siteId: true, templateKey: true }).extend({ revision: z.number().int().positive() }).strict();
export const previewSchema = z.object({ permissions: z.array(z.string().max(100)).max(300), userId: z.string().uuid().optional() }).strict();

export function parse(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) throw new ValidationError("Invalid role.", z.flattenError(result.error));
  return result.data;
}

const companyWide = (actor) => hasCompanyWideAdministration(actor);

// Which audiences an editor may hand out: their own, or none. Only the CEO
// may give any audience: field visibility is confidential-data authority,
// which the IT Manager's administration role doesn't include.
function assertAudience(actor, audience) {
  if (audience === "NONE" || actor.role === "CEO") return;
  if (audience !== actor.fieldAudience) {
    throw new ForbiddenError("You can only give a role your own field visibility, or none.");
  }
}

function roleScopeFilter(actor) {
  return companyWide(actor) ? null : actor.siteId;
}

async function rolesWithPermissions(executor, whereSql = "", params = []) {
  const { rows } = await executor.query(
    `SELECT r.id, r.name, r.description, r.is_system, r.is_active, r.field_audience, r.site_id, s.name AS site_name,
            r.revision, r.created_at, r.updated_at,
            COALESCE(array_agg(p.code ORDER BY p.code) FILTER (WHERE p.code IS NOT NULL), '{}') AS permissions
       FROM roles r
       LEFT JOIN sites s ON s.id = r.site_id
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
      ${whereSql}
      GROUP BY r.id, s.name
      ORDER BY r.is_system DESC, r.name`,
    params,
  );
  return rows;
}

function present(actor, row, userCount) {
  const isProtected = PROTECTED_ROLES.has(row.name);
  const editable = !row.is_system && (companyWide(actor) || row.site_id === actor.siteId) && canDelegatePermissions(actor, row.permissions);
  return {
    id: row.id, name: row.name, description: row.description, isSystem: row.is_system, isProtected,
    isActive: row.is_active, fieldAudience: row.field_audience, siteId: row.site_id, siteName: row.site_name,
    revision: row.revision, permissions: row.permissions, userCount,
    editable,
    duplicable: !isProtected && canDelegatePermissions(actor, row.permissions),
  };
}

async function userCounts(executor, siteId) {
  const { rows } = await executor.query(
    `SELECT role_id, count(*)::int AS n FROM users WHERE is_active AND ($1::uuid IS NULL OR site_id = $1) GROUP BY role_id`,
    [siteId],
  );
  return new Map(rows.map((row) => [row.role_id, row.n]));
}

export async function listRoles(actor) {
  const scope = roleScopeFilter(actor);
  const rows = await rolesWithPermissions(pool, "WHERE ($1::uuid IS NULL OR r.site_id IS NULL OR r.site_id = $1)", [scope]);
  const counts = await userCounts(pool, scope);
  return rows.map((row) => present(actor, row, counts.get(row.id) ?? 0));
}

// The complete human-readable catalog, grouped by module, including
// permissions the viewer cannot grant — with why.
export async function permissionCatalog(actor) {
  const { rows } = await pool.query("SELECT code, display_name, category, help_text, description FROM permissions ORDER BY code");
  const groups = new Map();
  for (const row of rows) {
    const module = moduleForPermission(row.code);
    const key = module?.id ?? "other";
    if (!groups.has(key)) groups.set(key, { moduleId: key, moduleName: module?.name ?? "Other", category: module?.category ?? "Other", permissions: [] });
    const reserved = isReservedDelegationPermission(row.code);
    groups.get(key).permissions.push({
      code: row.code,
      label: row.display_name || row.code,
      help: row.help_text || row.description || "",
      held: actor.permissions.has(row.code),
      grantable: canDelegatePermissions(actor, [row.code]),
      protected: reserved,
      confidential: isConfidentialDataPermission(row.code),
      reason: canDelegatePermissions(actor, [row.code])
        ? null
        : isProtectedAuthorityPermission(row.code)
          ? "Protected authority: only the CEO can grant it."
          : isConfidentialDataPermission(row.code) && companyWide(actor)
            ? "Confidential business data (pay, contracts, documents, prices) can only be granted by the CEO or by someone who holds it."
            : reserved && !companyWide(actor)
              ? "Governance and company-wide authority can only be granted by the CEO."
              : "You can only grant permissions you hold yourself.",
    });
  }
  return [...groups.values()].sort((a, b) => a.category.localeCompare(b.category) || a.moduleName.localeCompare(b.moduleName));
}

export function listTemplates(actor) {
  return ROLE_TEMPLATES.map((template) => ({
    ...template,
    grantable: template.permissions.filter((code) => canDelegatePermissions(actor, [code])),
  }));
}

async function permissionIds(executor, codes) {
  const unique = [...new Set(codes)];
  const { rows } = await executor.query("SELECT id, code FROM permissions WHERE code = ANY($1::text[])", [unique]);
  if (rows.length !== unique.length) {
    const known = new Set(rows.map((row) => row.code));
    throw new ValidationError(`Unknown permission: ${unique.filter((code) => !known.has(code)).join(", ")}`);
  }
  return rows;
}

function assertName(name) {
  if (RESERVED_NAMES.has(name.toLowerCase()) || RESERVED_NAMES.has(name.toLowerCase().replaceAll(" ", "_"))) {
    throw new ValidationError("This role name is reserved.");
  }
}

function assertCeiling(actor, codes) {
  if (!canDelegatePermissions(actor, codes)) {
    const blocked = codes.filter((code) => !canDelegatePermissions(actor, [code]));
    throw new ForbiddenError(`You can't include permissions you aren't allowed to grant: ${blocked.join(", ")}.`);
  }
}

async function audit(client, actor, action, role, extra = {}) {
  await recordGovernanceAudit(client, {
    actorUserId: actor.id,
    action,
    metadata: { roleId: role.id, roleName: role.name, siteId: role.site_id ?? null, ...extra },
  });
}

export async function createRole(actor, input) {
  assertName(input.name);
  assertAudience(actor, input.fieldAudience);
  assertCeiling(actor, input.permissions);
  const siteId = companyWide(actor) ? (input.siteId ?? null) : actor.siteId;
  if (!companyWide(actor) && input.siteId !== undefined && input.siteId !== actor.siteId) {
    throw new ForbiddenError("You can only create roles for your own site.");
  }
  if (input.templateKey && !ROLE_TEMPLATES.some((template) => template.key === input.templateKey)) {
    throw new ValidationError("Unknown role template.");
  }
  return withTransaction(async (client) => {
    const ids = await permissionIds(client, input.permissions);
    const inserted = await client.query(
      `INSERT INTO roles (name, description, field_audience, site_id, created_by_user_id, is_system, is_active)
       VALUES ($1, $2, $3, $4, $5, false, true) RETURNING id, name, site_id`,
      [input.name, input.description, input.fieldAudience, siteId, actor.id],
    ).catch((error) => {
      if (error.code === "23505") throw new ConflictError("A role with this name already exists.");
      throw error;
    });
    const role = inserted.rows[0];
    for (const { id } of ids) await client.query("INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)", [role.id, id]);
    await audit(client, actor, "ROLE_CREATED", role, { permissions: input.permissions, templateKey: input.templateKey ?? null, fieldAudience: input.fieldAudience });
    return { id: role.id };
  });
}

async function lockEditableRole(client, actor, roleId) {
  const { rows } = await client.query("SELECT * FROM roles WHERE id = $1 FOR UPDATE", [roleId]);
  const role = rows[0];
  if (!role || (!companyWide(actor) && role.site_id !== null && role.site_id !== actor.siteId)) throw new NotFoundError("Role not found.");
  if (role.is_system) throw new ForbiddenError("System roles can't be changed. Duplicate the role to customise it.");
  if (!companyWide(actor) && role.site_id !== actor.siteId) throw new ForbiddenError("Company-wide roles can only be changed by a company-wide administrator.");
  const current = (await rolesWithPermissions(client, "WHERE r.id = $1", [roleId]))[0].permissions;
  assertCeiling(actor, current);
  return { role, current };
}

export async function updateRole(actor, roleId, input) {
  assertName(input.name);
  assertAudience(actor, input.fieldAudience);
  assertCeiling(actor, input.permissions);
  return withTransaction(async (client) => {
    const { role, current } = await lockEditableRole(client, actor, roleId);
    if (role.revision !== input.revision) throw new ConflictError("This role was changed by someone else. Reload and try again.");
    const ids = await permissionIds(client, input.permissions);
    await client.query(
      "UPDATE roles SET name = $2, description = $3, field_audience = $4, revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [roleId, input.name, input.description, input.fieldAudience],
    ).catch((error) => {
      if (error.code === "23505") throw new ConflictError("A role with this name already exists.");
      throw error;
    });
    await client.query("DELETE FROM role_permissions WHERE role_id = $1", [roleId]);
    for (const { id } of ids) await client.query("INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)", [roleId, id]);
    const next = new Set(input.permissions);
    await audit(client, actor, "ROLE_UPDATED", { ...role, name: input.name }, {
      added: input.permissions.filter((code) => !current.includes(code)),
      removed: current.filter((code) => !next.has(code)),
      previousName: role.name !== input.name ? role.name : undefined,
      fieldAudience: input.fieldAudience,
    });
    return { id: roleId };
  });
}

export async function setRoleArchived(actor, roleId, archived) {
  return withTransaction(async (client) => {
    const { role } = await lockEditableRole(client, actor, roleId);
    if (role.is_active === !archived) throw new ValidationError(archived ? "Role is already archived." : "Role is already active.");
    if (archived) {
      const { rows } = await client.query("SELECT count(*)::int AS n FROM users WHERE role_id = $1 AND is_active", [roleId]);
      if (rows[0].n > 0) throw new ConflictError(`${rows[0].n} active user(s) still have this role. Give them another role first.`);
    }
    await client.query("UPDATE roles SET is_active = $2, revision = revision + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1", [roleId, !archived]);
    await audit(client, actor, archived ? "ROLE_ARCHIVED" : "ROLE_RESTORED", role);
    return { id: roleId, isActive: !archived };
  });
}

export async function getRole(actor, roleId) {
  const scope = roleScopeFilter(actor);
  const row = (await rolesWithPermissions(pool, "WHERE r.id = $1 AND ($2::uuid IS NULL OR r.site_id IS NULL OR r.site_id = $2)", [roleId, scope]))[0];
  if (!row) throw new NotFoundError("Role not found.");
  const users = await pool.query(
    `SELECT u.id, u.full_name, u.email, u.is_active, s.name AS site_name
       FROM users u JOIN sites s ON s.id = u.site_id
      WHERE u.role_id = $1 AND ($2::uuid IS NULL OR u.site_id = $2)
      ORDER BY u.full_name LIMIT 500`,
    [roleId, scope],
  );
  const history = await pool.query(
    `SELECT g.action, g.created_at, g.metadata, u.full_name AS actor
       FROM governance_audit_log g JOIN users u ON u.id = g.actor_user_id
      WHERE g.action IN ('ROLE_CREATED','ROLE_UPDATED','ROLE_ARCHIVED','ROLE_RESTORED') AND g.metadata->>'roleId' = $1
      ORDER BY g.created_at DESC, g.id DESC LIMIT 100`,
    [roleId],
  );
  return {
    ...present(actor, row, users.rows.filter((user) => user.is_active).length),
    users: users.rows.map((user) => ({ id: user.id, fullName: user.full_name, email: user.email, isActive: user.is_active, siteName: user.site_name })),
    history: history.rows,
  };
}

// What a user would effectively hold with these role permissions: role ∪
// individual GRANTs ∪ capability bundles − individual DENYs (DENY wins),
// mirroring effectivePermissionExists() in user-profile.query.js.
export async function previewEffective(actor, { permissions, userId }) {
  const rolePermissions = new Set(permissions);
  if (!userId) return { effective: [...rolePermissions].sort(), denied: [], fromOverrides: [], fromBundles: [] };
  const scope = roleScopeFilter(actor);
  const user = await pool.query("SELECT id FROM users WHERE id = $1 AND ($2::uuid IS NULL OR site_id = $2)", [userId, scope]);
  if (!user.rowCount) throw new NotFoundError("User not found.");
  const overrides = await pool.query(
    `SELECT p.code, o.effect FROM user_permission_overrides o JOIN permissions p ON p.id = o.permission_id
      WHERE o.user_id = $1 AND ${DELEGATION_WINDOW_OPEN("o")}`,
    [userId],
  );
  const bundles = await pool.query(
    `SELECT DISTINCT p.code FROM user_permission_bundle_assignments uba
       JOIN permission_bundles b ON b.id = uba.bundle_id AND b.is_active
       JOIN permission_bundle_permissions bp ON bp.bundle_id = b.id
       JOIN permissions p ON p.id = bp.permission_id
      WHERE uba.user_id = $1 AND ${DELEGATION_WINDOW_OPEN("uba")}`,
    [userId],
  );
  const grants = overrides.rows.filter((row) => row.effect === "GRANT").map((row) => row.code);
  const denies = new Set(overrides.rows.filter((row) => row.effect === "DENY").map((row) => row.code));
  const all = new Set([...rolePermissions, ...grants, ...bundles.rows.map((row) => row.code)]);
  return {
    effective: [...all].filter((code) => !denies.has(code)).sort(),
    denied: [...denies].filter((code) => all.has(code)).sort(),
    fromOverrides: grants.filter((code) => !rolePermissions.has(code)).sort(),
    fromBundles: bundles.rows.map((row) => row.code).filter((code) => !rolePermissions.has(code)).sort(),
  };
}
