import pool from "../../config/database.js";
import argon2 from "argon2";
import { hasCompanyWideAdministration } from "../../shared/authorization/platform-authority.js";
import crypto from "node:crypto";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { ValidationError, ConflictError, NotFoundError, ForbiddenError } from "../../shared/errors/app-error.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { findDepartmentById } from "../departments/departments.repository.js";
import {
  listRolePermissionCodes,
  listBundlePermissionCodes,
  findUserById,
  findRoleByName,
  listActiveRoles,
  emailExists,
  insertUser,
  updateUserRoleId,
  setUserActiveState,
  listUsersForSite,
  findPermissionByCode,
  listOverridesForUser,
  upsertOverride,
  deleteOverride,
  lockUserById,
  replacePasswordAndBumpSession,
  listCapabilityBundles,
  listBundleAssignmentsForUser,
  findCapabilityBundleByCode,
  insertBundleAssignment,
  deleteBundleAssignment,
} from "./users.repository.js";
import { getUserProfileById } from "../../shared/users/user-profile.repository.js";
import {
  assertDelegablePermissions,
  assertLockedGovernanceTarget,
  canDelegatePermissions,
  isReservedDelegationPermission,
  PROTECTED_ROLES,
  isProtectedTarget,
  isAssignableRole,
  guardGovernanceTarget,
  guardUmCreateAuthority,
  CEO_ROLE,
  UM_ROLE,
  UM_MANAGE_PERMISSION,
} from "./users.authorization.js";

// Explicit user-management authority includes the existing ordinary EMPLOYEE
// baseline (also used by Workforce onboarding), independently of the manager
// holding those operational permissions. All other role powers need a ceiling.
const ORDINARY_ROLE_PERMISSIONS = new Set([
  "profile.self.view", "profile.self.edit", "leave.self.create", "leave.self.view", "leave.self.cancel",
  "dc.view", "demand.view", "material_catalog.view", "receiving.receive", "receiving.view",
]);

// An actor without site-wide/company-wide reach can only create users
// within their own site — and an explicit mismatch is a denial, not a
// silent override, mirroring gate-pass.authorization.js's
// resolveCreateDepartmentId for the same reason (a caller who genuinely
// believed they were targeting a different site should see that, not have
// it silently discarded). CEO is company-wide, so may target any site.
function resolveCreateSiteId(actor, requestedSiteId) {
  if (hasCompanyWideAdministration(actor)) {
    return requestedSiteId || actor.siteId;
  }

  if (requestedSiteId && requestedSiteId !== actor.siteId) {
    throw new ForbiddenError("You can only create users within your own site.");
  }

  return actor.siteId;
}

async function assertDepartmentUsable(departmentId, siteId) {
  if (!departmentId) return;

  const department = await findDepartmentById(departmentId);
  if (!department || !department.is_active || department.site_id !== siteId) {
    throw new ValidationError("Invalid department.");
  }
}

export async function createUser(actor, input) {
  if (PROTECTED_ROLES.has(input.role)) throw new ForbiddenError("Role is not assignable.");
  await guardUmCreateAuthority(actor, input.role);

  const siteId = resolveCreateSiteId(actor, input.siteId);

  const role = await findRoleByName(input.role);
  if (!role || !role.is_active) {
    throw new ValidationError("Invalid or inactive role.");
  }
  if (role.site_id !== null && role.site_id !== siteId) throw new ForbiddenError("This role belongs to another site.");

  assertDelegablePermissions(actor, (await listRolePermissionCodes(role.id)).filter((code) => !ORDINARY_ROLE_PERMISSIONS.has(code)));

  if (await emailExists(input.email)) {
    throw new ConflictError("A user with this email already exists.");
  }

  await assertDepartmentUsable(input.departmentId, siteId);

  // ESDMS-001: no invitation infrastructure — a governance-created account
  // gets a server-generated temporary password and must_change_password,
  // reusing the same forced-first-login-change mechanism Workforce
  // onboarding already relies on. The creator never chooses/sees a
  // permanent shared credential; the plaintext value below is returned in
  // this response only and is never logged or persisted anywhere.
  const temporaryPassword = crypto.randomBytes(16).toString("base64url");
  const passwordHash = await argon2.hash(temporaryPassword);

  return withTransaction(async (client) => {
    const created = await insertUser(client, {
      email: input.email,
      fullName: input.fullName,
      passwordHash,
      roleId: role.id,
      siteId,
      departmentId: input.departmentId || null,
    });

    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId: created.id,
      action: "USER_CREATED",
      metadata: { role: input.role, siteId },
    });

    return { ...created, temporaryPassword };
  });
}

export async function listUsers(actor) {
  const siteId = hasCompanyWideAdministration(actor) ? null : actor.siteId;
  return listUsersForSite(siteId);
}

export async function getUser(actor, targetUserId) {
  const target = await findUserById(targetUserId);
  if (!target) throw new NotFoundError("User not found.");

  if (!hasCompanyWideAdministration(actor) && target.site_id !== actor.siteId) {
    // Same data-minimization posture as Gate Pass record-level checks:
    // a wrong-site id looks identical to a nonexistent one.
    throw new NotFoundError("User not found.");
  }

  return target;
}

export async function changeUserRole(actor, targetUserId, nextRole) {
  if (PROTECTED_ROLES.has(nextRole)) throw new ForbiddenError("Role is not assignable.");
  const target = await getUser(actor, targetUserId);

  await guardGovernanceTarget(actor, target, {
    action: "USER_ROLE_CHANGED",
    umPermission: { code: UM_MANAGE_PERMISSION, nextRole },
  });

  if (target.role === nextRole) {
    throw new ValidationError("User already has this role.");
  }

  const role = await findRoleByName(nextRole);
  if (!role || !role.is_active) {
    throw new ValidationError("Invalid or inactive role.");
  }
  if (role.site_id !== null && role.site_id !== target.site_id) throw new ForbiddenError("This role belongs to another site.");

  return withGovernanceMutation(actor, targetUserId, "USER_ROLE_CHANGED", async (client) => {
    await assertLockedGovernanceTarget(client, actor, await lockUserById(client, targetUserId), nextRole);
    assertDelegablePermissions(actor, (await listRolePermissionCodes(role.id, client)).filter((code) => !ORDINARY_ROLE_PERMISSIONS.has(code)));
    await updateUserRoleId(client, targetUserId, role.id);

    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId,
      action: "USER_ROLE_CHANGED",
      metadata: { previousRole: target.role, nextRole },
    });

    return { id: targetUserId, role: nextRole };
  });
}

async function setUserActive(actor, targetUserId, isActive) {
  const target = await getUser(actor, targetUserId);

  await guardGovernanceTarget(actor, target, {
    action: isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
    umPermission: { code: UM_MANAGE_PERMISSION, nextRole: target.role },
  });

  if (target.is_active === isActive) {
    throw new ValidationError(`User is already ${isActive ? "active" : "inactive"}.`);
  }

  return withGovernanceMutation(actor, targetUserId, "USER_ACTIVE_STATE_CHANGED", async (client) => {
    await assertLockedGovernanceTarget(client, actor, await lockUserById(client, targetUserId));
    await setUserActiveState(client, targetUserId, isActive);

    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId,
      action: isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
      metadata: {},
    });

    return { id: targetUserId, isActive };
  });
}

// V2.1 Phase A: Sign out everywhere. Every credential the platform issues
// (session cookie JWT, step-up confirmation, pending MFA sign-in challenge)
// carries session_version and is compared on each use, so one increment
// ends them all on their next request. There are no refresh tokens. Push
// subscriptions are device registrations, revoked here as well.
export async function revokeUserSessions(actor, targetUserId, reason) {
  const target = await getUser(actor, targetUserId);
  await guardGovernanceTarget(actor, target, {
    action: "SESSIONS_REVOKED",
    umPermission: { code: UM_MANAGE_PERMISSION, nextRole: target.role },
  });

  return withGovernanceMutation(actor, targetUserId, "SESSIONS_REVOKED", async (client) => {
    await assertLockedGovernanceTarget(client, actor, await lockUserById(client, targetUserId));
    await client.query("UPDATE users SET session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1", [targetUserId]);
    const push = await client.query(
      "UPDATE push_subscriptions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND revoked_at IS NULL",
      [targetUserId],
    );
    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId,
      action: "SESSIONS_REVOKED",
      metadata: { reason, pushSubscriptionsRevoked: push.rowCount },
    });
    return { id: targetUserId, sessionsRevoked: true, pushSubscriptionsRevoked: push.rowCount };
  });
}

// V2.1 Phase B account administration. Same protections as every
// governance write (protected identities, self-target, UM authority,
// row lock, site scope) plus: the actor must be able to delegate every
// non-ordinary permission the target holds, because controlling an account's
// credentials is controlling its authority.
async function governAccount(actor, targetUserId, action, mutate) {
  const target = await getUser(actor, targetUserId);
  await guardGovernanceTarget(actor, target, { action, umPermission: { code: UM_MANAGE_PERMISSION, nextRole: target.role } });
  return withGovernanceMutation(actor, targetUserId, action, async (client) => {
    const locked = await lockUserById(client, targetUserId);
    await assertLockedGovernanceTarget(client, actor, locked);
    const profile = await getUserProfileById(targetUserId, client);
    // Include grants and bundles scheduled to start later: controlling the
    // credentials now must not hand over authority the account gains later.
    const scheduled = await client.query(
      `SELECT p.code FROM user_permission_overrides o JOIN permissions p ON p.id = o.permission_id
        WHERE o.user_id = $1 AND o.effect = 'GRANT' AND (o.expires_at IS NULL OR o.expires_at > now())
       UNION
       SELECT p.code FROM user_permission_bundle_assignments a
         JOIN permission_bundle_permissions bp ON bp.bundle_id = a.bundle_id JOIN permissions p ON p.id = bp.permission_id
        WHERE a.user_id = $1 AND (a.expires_at IS NULL OR a.expires_at > now())`,
      [targetUserId],
    );
    const authority = new Set([...profile.permissions, ...scheduled.rows.map((row) => row.code)]);
    assertDelegablePermissions(actor, [...authority].filter((code) => !ORDINARY_ROLE_PERMISSIONS.has(code)));
    return mutate(client, locked);
  });
}

export const changeUserEmail = (actor, targetUserId, { email, reason }) =>
  governAccount(actor, targetUserId, "USER_EMAIL_CHANGED", async (client) => {
    const previous = (await client.query("SELECT email FROM users WHERE id = $1", [targetUserId])).rows[0].email;
    if (previous.toLowerCase() === email) throw new ValidationError("This is already the user's email address.");
    const taken = await client.query("SELECT 1 FROM users WHERE LOWER(email) = $1 AND id <> $2", [email, targetUserId]);
    if (taken.rowCount) throw new ConflictError("This email address is already in use.");
    await client.query("UPDATE users SET email = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1", [targetUserId, email]);
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetUserId, action: "USER_EMAIL_CHANGED", metadata: { previous, next: email, reason } });
    return { id: targetUserId, email };
  }).catch((error) => {
    if (error?.code === "23505") throw new ConflictError("This email address is already in use.");
    throw error;
  });

// V2.1 Phase D: correct an account's name, department or site. A site move
// is company-wide authority, and an account linked to an employee follows
// that employee's assignment instead (Workforce transfer).
export const changeUserDetails = (actor, targetUserId, input) =>
  governAccount(actor, targetUserId, "USER_DETAILS_CHANGED", async (client, locked) => {
    const current = (await client.query(
      "SELECT u.full_name, u.site_id, u.department_id, EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id) AS linked FROM users u WHERE u.id = $1",
      [targetUserId])).rows[0];
    const siteId = input.siteId ?? current.site_id;
    if (siteId !== current.site_id) {
      if (!hasCompanyWideAdministration(actor)) throw new ForbiddenError("Moving an account to another site requires company-wide administration.");
      if (current.linked) throw new ValidationError("This account follows its employee record; transfer the employee instead.");
      const site = await client.query("SELECT 1 FROM sites WHERE id = $1 AND is_active", [siteId]);
      if (!site.rowCount) throw new ValidationError("Choose an active site.");
    }
    const departmentId = input.departmentId !== undefined ? input.departmentId : (siteId === current.site_id ? current.department_id : null);
    await assertDepartmentUsable(departmentId, siteId);
    const next = { fullName: input.fullName ?? current.full_name, siteId, departmentId };
    await client.query("UPDATE users SET full_name = $2, site_id = $3, department_id = $4, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [targetUserId, next.fullName, next.siteId, next.departmentId]);
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, targetUserId, action: "USER_DETAILS_CHANGED",
      metadata: { reason: input.reason, previous: { fullName: current.full_name, siteId: current.site_id, departmentId: current.department_id }, next },
    });
    return { id: targetUserId, ...next };
  });

// Sites and departments the actor may put an account in.
export async function assignmentOptions(actor) {
  const scope = hasCompanyWideAdministration(actor) ? null : actor.siteId;
  const sites = await pool.query("SELECT id, code, name FROM sites WHERE is_active AND ($1::uuid IS NULL OR id = $1) ORDER BY name", [scope]);
  const departments = await pool.query("SELECT id, name, site_id FROM departments WHERE is_active AND ($1::uuid IS NULL OR site_id = $1) ORDER BY name", [scope]);
  return { sites: sites.rows, departments: departments.rows };
}

export const requirePasswordChange = (actor, targetUserId, { reason }) =>
  governAccount(actor, targetUserId, "PASSWORD_CHANGE_REQUIRED", async (client) => {
    await client.query(
      "UPDATE users SET must_change_password = true, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
      [targetUserId],
    );
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetUserId, action: "PASSWORD_CHANGE_REQUIRED", metadata: { reason } });
    return { id: targetUserId, mustChangePassword: true };
  });

// The temporary password is returned once and never stored or audited.
export const resetUserPassword = (actor, targetUserId, { reason }) =>
  governAccount(actor, targetUserId, "USER_PASSWORD_RESET", async (client) => {
    const temporaryPassword = crypto.randomBytes(16).toString("base64url");
    await client.query(
      `UPDATE users SET password_hash = $2, must_change_password = true, session_version = session_version + 1,
              updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [targetUserId, await argon2.hash(temporaryPassword)],
    );
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetUserId, action: "USER_PASSWORD_RESET", metadata: { reason } });
    return { id: targetUserId, temporaryPassword };
  });

export const activateUser = (actor, targetUserId) => setUserActive(actor, targetUserId, true);
export const deactivateUser = (actor, targetUserId) => setUserActive(actor, targetUserId, false);

// Recovery path for a Governance-created account whose one-time temporary
// password was lost before first login — NOT a general password reset.
//
// guardGovernanceTarget runs first, unlocked, exactly like every other
// caller in this module (changeUserRole/setUserActive/assertOverridable) —
// its escalation-attempt audit write goes through a separate pool
// connection, which is only safe when no lock is held on the target row.
// Holding a FOR UPDATE lock on that row here and then calling it would
// deadlock: the audit INSERT needs a foreign-key share lock on the very
// row this transaction holds exclusively, while this transaction is
// awaiting that same INSERT before it can rollback and release the lock.
//
// The transaction below re-locks and re-reads the target immediately
// before mutating, and re-checks the same protected-status conditions
// against that fresh snapshot (without re-invoking guardGovernanceTarget)
// so a concurrent role/active change or first-login completion between
// the check above and the lock can't race the eligibility check — same
// reasoning as lockLinkedUserRoleAndActive in employees.service.js. The
// plaintext temporary password is returned once here and never persisted
// or audited — only the fact that a regeneration happened is recorded.
export async function regenerateTemporaryPassword(actor, targetUserId) {
  const target = await getUser(actor, targetUserId);

  await guardGovernanceTarget(actor, target, {
    action: "USER_TEMP_PASSWORD_REGENERATED",
    umPermission: { code: UM_MANAGE_PERMISSION, nextRole: target.role },
  });

  return withGovernanceMutation(actor, targetUserId, "USER_TEMP_PASSWORD_REGENERATED", async (client) => {
    const locked = await lockUserById(client, targetUserId);
    if (!locked) throw new NotFoundError("User not found.");

    // Re-run site-scope authorization against the freshly locked row, not
    // the pre-transaction snapshot from getUser() above: a delegated,
    // site-scoped actor's authority over this target can change (a site
    // transfer) between that initial read and this lock. Same
    // data-minimization posture as getUser's own site check — a target
    // that has moved out of scope looks identical to one that doesn't
    // exist, and nothing is audited here (this is an ordinary 404, not a
    // caught escalation attempt) — which also avoids the deadlock risk
    // described above of writing an audit row over a second pool
    // connection while this row's lock is held.
    if (!hasCompanyWideAdministration(actor) && locked.site_id !== actor.siteId) {
      throw new NotFoundError("User not found.");
    }

    if (
      isProtectedTarget(actor, locked.role) ||
      locked.id === actor.id ||
      ((locked.role === UM_ROLE || target.role === UM_ROLE) && !actor.permissions.has(UM_MANAGE_PERMISSION))
    ) {
      throw new ForbiddenError();
    }

    await assertLockedGovernanceTarget(client, actor, locked);
    const profile = await getUserProfileById(targetUserId, client);
    assertDelegablePermissions(actor, profile.permissions.filter((code) => !ORDINARY_ROLE_PERMISSIONS.has(code)));

    if (!locked.must_change_password) {
      throw new ValidationError(
        "This account has already completed its first login. This is not a general password reset feature.",
      );
    }

    const temporaryPassword = crypto.randomBytes(16).toString("base64url");
    const passwordHash = await argon2.hash(temporaryPassword);

    await replacePasswordAndBumpSession(client, targetUserId, passwordHash);

    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId,
      action: "USER_TEMP_PASSWORD_REGENERATED",
      metadata: {},
    });

    return { id: targetUserId, temporaryPassword };
  });
}

export async function getPermissionOverview(actor, targetUserId) {
  const target = await getUser(actor, targetUserId);
  // Reuses the exact same effective-permissions computation authenticate.js
  // relies on for every request — never a second, potentially-diverging
  // implementation of the same rule.
  const profile = await getUserProfileById(targetUserId);
  const overrides = await listOverridesForUser(targetUserId);
  const [availableBundles, assignedBundles] = await Promise.all([
    listCapabilityBundles(),
    listBundleAssignmentsForUser(targetUserId),
  ]);

  const assignableRoles = [];
  for (const role of await listActiveRoles()) {
    const codes = (await listRolePermissionCodes(role.id)).filter((code) => !ORDINARY_ROLE_PERMISSIONS.has(code));
    if (isAssignableRole(actor, role, target.site_id, codes)) assignableRoles.push(role.name);
  }

  return {
    canManage: hasCompanyWideAdministration(actor) || !profile.permissions.some(isReservedDelegationPermission),
    assignableRoles,
    userId: target.id,
    role: target.role,
    effectivePermissions: profile.permissions,
    overrides: overrides.map((row) => ({
      permissionCode: row.permission_code,
      effect: row.effect,
      canEdit: canDelegatePermissions(actor, [row.permission_code]) &&
        (actor.role === CEO_ROLE || row.effect !== "DENY" || row.granted_by_user_id === actor.id),
      reason: row.reason,
      grantedBy: { id: row.granted_by_user_id, fullName: row.granted_by_full_name },
      createdAt: row.created_at,
      startsAt: row.starts_at,
      expiresAt: row.expires_at,
    })),
    availableBundles: availableBundles.map((row) => ({
      code: row.code,
      displayName: row.display_name,
      description: row.description,
      permissionCodes: row.permission_codes,
      canDelegate: canDelegatePermissions(actor, row.permission_codes),
    })),
    assignedBundles: assignedBundles.map((row) => ({
      code: row.code,
      displayName: row.display_name,
      assignedAt: row.assigned_at,
      startsAt: row.starts_at,
      expiresAt: row.expires_at,
      assignedBy: { id: row.assigned_by_user_id, fullName: row.assigned_by_full_name },
    })),
  };
}

async function assertOverridable(actor, targetUserId) {
  const target = await getUser(actor, targetUserId);

  await guardGovernanceTarget(actor, target, {
    action: "PERMISSION_OVERRIDE",
    umPermission: { code: UM_MANAGE_PERMISSION, nextRole: target.role },
  });

  return target;
}

// V2.1 Phase B: temporary delegation. Only a GRANT can be time-limited; the
// window is enforced at request time by the effective-permission query.
function delegationWindow({ startsAt, expiresAt } = {}, effect = "GRANT") {
  const start = startsAt ? new Date(startsAt) : null;
  const end = expiresAt ? new Date(expiresAt) : null;
  if ((start || end) && effect !== "GRANT") throw new ValidationError("Only a grant can be time-limited.");
  if (end && end <= new Date()) throw new ValidationError("The expiry must be in the future.");
  if (start && end && end <= start) throw new ValidationError("The expiry must be after the start.");
  return { startsAt: start, expiresAt: end };
}
const windowMetadata = ({ startsAt, expiresAt }) => ({ startsAt: startsAt?.toISOString() ?? null, expiresAt: expiresAt?.toISOString() ?? null });

export async function setPermissionOverride(actor, targetUserId, permissionCode, effect, reason, window = {}) {
  const span = delegationWindow(window, effect);
  const target = await assertOverridable(actor, targetUserId);

  const permission = await findPermissionByCode(permissionCode);
  if (!permission) {
    throw new ValidationError("Unknown permission code.");
  }

  return withGovernanceMutation(actor, target.id, "PERMISSION_OVERRIDE", async (client) => {
    await assertLockedGovernanceTarget(client, actor, await lockUserById(client, target.id));
    assertDelegablePermissions(actor, [permissionCode]);
    await assertOverrideEditable(client, actor, target.id, permission.id);
    await upsertOverride(client, {
      userId: target.id,
      permissionId: permission.id,
      effect,
      grantedByUserId: actor.id,
      reason,
      ...span,
    });

    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId: target.id,
      action: effect === "GRANT" ? "PERMISSION_GRANTED" : "PERMISSION_DENIED",
      metadata: { permissionCode, reason: reason || null, ...windowMetadata(span) },
    });

    return { userId: target.id, permissionCode, effect };
  });
}

export async function removePermissionOverride(actor, targetUserId, permissionCode) {
  const target = await assertOverridable(actor, targetUserId);

  const permission = await findPermissionByCode(permissionCode);
  if (!permission) {
    throw new ValidationError("Unknown permission code.");
  }

  return withGovernanceMutation(actor, target.id, "PERMISSION_OVERRIDE_REMOVED", async (client) => {
    await assertLockedGovernanceTarget(client, actor, await lockUserById(client, target.id));
    assertDelegablePermissions(actor, [permissionCode]);
    await assertOverrideEditable(client, actor, target.id, permission.id);
    const removed = await deleteOverride(client, target.id, permission.id);
    if (!removed) {
      throw new NotFoundError("No override exists for this permission.");
    }

    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId: target.id,
      action: "PERMISSION_OVERRIDE_REMOVED",
      metadata: { permissionCode },
    });

    return { userId: target.id, permissionCode };
  });
}

export async function assignCapabilityBundle(actor, targetUserId, bundleCode, window = {}) {
  const span = delegationWindow(window);
  const target = await assertOverridable(actor, targetUserId);
  const bundle = await findCapabilityBundleByCode(bundleCode);
  if (!bundle || !bundle.is_active) throw new ValidationError("Unknown or inactive capability bundle.");

  return withGovernanceMutation(actor, target.id, "CAPABILITY_BUNDLE_ASSIGNED", async (client) => {
    await assertLockedGovernanceTarget(client, actor, await lockUserById(client, target.id));
    assertDelegablePermissions(actor, await listBundlePermissionCodes(bundle.id, client));
    const assigned = await insertBundleAssignment(client, {
      userId: target.id,
      bundleId: bundle.id,
      assignedByUserId: actor.id,
      ...span,
    });
    if (!assigned) throw new ConflictError("This capability bundle is already assigned.");

    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId: target.id,
      action: "CAPABILITY_BUNDLE_ASSIGNED",
      metadata: { bundleCode: bundle.code, ...windowMetadata(span) },
    });
    return { userId: target.id, bundleCode: bundle.code };
  });
}

export async function removeCapabilityBundle(actor, targetUserId, bundleCode) {
  const target = await assertOverridable(actor, targetUserId);
  const bundle = await findCapabilityBundleByCode(bundleCode);
  if (!bundle) throw new ValidationError("Unknown capability bundle.");

  return withGovernanceMutation(actor, target.id, "CAPABILITY_BUNDLE_REMOVED", async (client) => {
    await assertLockedGovernanceTarget(client, actor, await lockUserById(client, target.id));
    assertDelegablePermissions(actor, await listBundlePermissionCodes(bundle.id, client));
    const removed = await deleteBundleAssignment(client, target.id, bundle.id);
    if (!removed) throw new NotFoundError("This capability bundle is not assigned.");

    await recordGovernanceAudit(client, {
      actorUserId: actor.id,
      targetUserId: target.id,
      action: "CAPABILITY_BUNDLE_REMOVED",
      metadata: { bundleCode: bundle.code },
    });
    return { userId: target.id, bundleCode: bundle.code };
  });
}

async function assertOverrideEditable(client, actor, userId, permissionId) {
  if (actor.role === CEO_ROLE) return;
  const result = await client.query(
    "SELECT effect, granted_by_user_id FROM user_permission_overrides WHERE user_id = $1 AND permission_id = $2",
    [userId, permissionId],
  );
  const existing = result.rows[0];
  if (existing?.effect === "DENY" && existing.granted_by_user_id !== actor.id) {
    throw new ForbiddenError("Only CEO or the author of this restriction can replace or remove it.");
  }
}

// Denial auditing must run AFTER rollback: an audit FK written on a second
// connection while the target is locked would deadlock against our own lock.
async function withGovernanceMutation(actor, targetUserId, action, callback) {
  try {
    return await withTransaction(callback);
  } catch (error) {
    if (error instanceof ForbiddenError) {
      await withTransaction((client) => recordGovernanceAudit(client, {
        actorUserId: actor.id, targetUserId, action: "PRIVILEGE_ESCALATION_ATTEMPT",
        metadata: { attemptedAction: action, violations: ["delegated_authority_boundary"] },
      }));
    }
    throw error;
  }
}

// V2.1 Phase F: every temporary or scheduled delegation that is still in
// force or yet to start, across the actor's scope. Revoking uses the normal
// per-user endpoints (and their takeover protection).
export async function listDelegations(actor) {
  const siteId = hasCompanyWideAdministration(actor) ? null : actor.siteId;
  const { rows } = await pool.query(
    `SELECT 'PERMISSION' AS kind, p.code, p.description AS label, o.starts_at, o.expires_at, o.reason,
            u.id AS user_id, u.full_name, u.email, g.full_name AS granted_by
       FROM user_permission_overrides o JOIN permissions p ON p.id = o.permission_id
       JOIN users u ON u.id = o.user_id JOIN users g ON g.id = o.granted_by_user_id
      WHERE (o.starts_at IS NOT NULL OR o.expires_at IS NOT NULL) AND (o.expires_at IS NULL OR o.expires_at > now())
        AND ($1::uuid IS NULL OR u.site_id = $1)
     UNION ALL
     SELECT 'BUNDLE', b.code, b.display_name, a.starts_at, a.expires_at, NULL,
            u.id, u.full_name, u.email, g.full_name
       FROM user_permission_bundle_assignments a JOIN permission_bundles b ON b.id = a.bundle_id
       JOIN users u ON u.id = a.user_id LEFT JOIN users g ON g.id = a.assigned_by_user_id
      WHERE (a.starts_at IS NOT NULL OR a.expires_at IS NOT NULL) AND (a.expires_at IS NULL OR a.expires_at > now())
        AND ($1::uuid IS NULL OR u.site_id = $1)
     ORDER BY expires_at NULLS LAST, full_name`, [siteId]);
  return rows.map((r) => ({ ...r, status: r.starts_at && new Date(r.starts_at) > new Date() ? "SCHEDULED" : "ACTIVE" }));
}

// V2.1 Phase F: deactivate several accounts. Each runs the normal single-user
// deactivation (takeover protection, last-CEO and protected-identity rules)
// and reports its own result.
export async function bulkDeactivate(actor, userIds) {
  const results = [];
  for (const id of [...new Set(userIds)]) {
    try { await deactivateUser(actor, id); results.push({ userId: id, ok: true }); }
    catch (error) { results.push({ userId: id, ok: false, error: error.message }); }
  }
  return { succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}
