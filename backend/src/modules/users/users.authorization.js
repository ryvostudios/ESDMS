import { ForbiddenError, NotFoundError } from "../../shared/errors/app-error.js";
import { getUserProfileById } from "../../shared/users/user-profile.repository.js";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";

import { CEO_ROLE, IT_MANAGER_ROLE, hasCompanyWideAdministration } from "../../shared/authorization/platform-authority.js";

export { CEO_ROLE, IT_MANAGER_ROLE };
export const UM_ROLE = "UPPER_MANAGEMENT";

// Protected roles are never assignable through the ordinary API — see
// docs/DECISIONS.md ("CEO cannot be created through ordinary
// public/user-management API"). Every other ACTIVE role is assignable,
// including company-defined roles, subject to isAssignableRole() below.
export const PROTECTED_ROLES = new Set([CEO_ROLE, IT_MANAGER_ROLE]);

// CEO accounts are protected from everyone; IT Manager accounts from everyone
// but the CEO (who approves and revokes that authority).
// Protected system identities: CEO accounts (dedicated flows only) and the
// inactive archive service identity that backups rely on (V2.1).
export const ARCHIVE_SERVICE_ROLE = "ARCHIVE_SERVICE";
export function isProtectedTarget(actor, targetRole) {
  return targetRole === CEO_ROLE || targetRole === ARCHIVE_SERVICE_ROLE || (targetRole === IT_MANAGER_ROLE && actor.role !== CEO_ROLE);
}

// A role may be given to a user at targetSiteId when it is active, not
// protected, company-wide or owned by that site, and the assigner could
// delegate every non-ordinary permission it carries.
export function isAssignableRole(actor, role, targetSiteId, nonOrdinaryCodes) {
  return Boolean(role) && role.is_active && !PROTECTED_ROLES.has(role.name) &&
    (role.site_id === null || role.site_id === targetSiteId) &&
    (role.name !== UM_ROLE || actor.permissions.has(UM_MANAGE_PERMISSION)) &&
    canDelegatePermissions(actor, nonOrdinaryCodes);
}

export const UM_CREATE_PERMISSION = "users.create_um";
export const UM_MANAGE_PERMISSION = "users.manage_um";

// Every governance write that targets an EXISTING user (role change,
// activate/deactivate, permission override grant/deny/removal) funnels
// through here first, so these invariants only need to be reasoned about
// once instead of per-endpoint:
//
//   - CEO accounts can never be touched through this API — full stop, for
//     every actor including another CEO. CEO membership changes are a
//     separate, more sensitive operation, deliberately out of scope for
//     this increment (see docs/DECISIONS.md).
//   - No actor can act on their own account here — closes "self-escalation
//     through a crafted payload" and accidental self-lockout in one rule.
//   - Touching an Upper Management account (as the current role, or as the
//     role being assigned) additionally requires the specific UM authority
//     permission for that operation — holding UPPER_MANAGEMENT itself
//     never implies it (see the governance-foundation migration).
//
// A blocked attempt is audited as PRIVILEGE_ESCALATION_ATTEMPT before the
// ForbiddenError is thrown, so a denied request is never invisible.
export async function guardGovernanceTarget(actor, targetUser, { action, umPermission } = {}) {
  const violations = [];

  if (isProtectedTarget(actor, targetUser.role)) violations.push("target_is_ceo");
  if (targetUser.id === actor.id) violations.push("self_target");
  if (
    umPermission &&
    (targetUser.role === UM_ROLE || umPermission.nextRole === UM_ROLE) &&
    !actor.permissions.has(umPermission.code)
  ) {
    violations.push("missing_um_authority");
  }

  if (violations.length === 0) return;

  await recordGovernanceAudit(pool, {
    actorUserId: actor.id,
    targetUserId: targetUser.id,
    action: "PRIVILEGE_ESCALATION_ATTEMPT",
    metadata: { attemptedAction: action, violations },
  });

  if (violations.includes("target_is_ceo")) {
    throw new ForbiddenError(
      targetUser.role === CEO_ROLE ? "CEO accounts cannot be modified through this API."
        : targetUser.role === ARCHIVE_SERVICE_ROLE ? "The archive service identity is a protected system account."
          : "IT Manager accounts can only be changed by the CEO.",
    );
  }
  if (violations.includes("self_target")) {
    throw new ForbiddenError("You cannot perform this action on your own account.");
  }
  throw new ForbiddenError("Managing an Upper Management account requires explicit UM authority.");
}

// Same authority rule as guardGovernanceTarget's UM branch, for the one
// governance write that has no existing target user yet: creating a new
// account with the Upper Management role.
export async function guardUmCreateAuthority(actor, requestedRole) {
  if (requestedRole !== UM_ROLE || actor.permissions.has(UM_CREATE_PERMISSION)) {
    return;
  }

  await recordGovernanceAudit(pool, {
    actorUserId: actor.id,
    action: "PRIVILEGE_ESCALATION_ATTEMPT",
    metadata: { attemptedAction: "USER_CREATED", violations: ["missing_um_authority"], requestedRole },
  });

  throw new ForbiddenError("Creating an Upper Management account requires explicit UM authority.");
}

// Delegation is bounded by effective authority, never by position/title.
// Authority to administer access is itself CEO-delegated, not transitive.
export function isReservedDelegationPermission(code) {
  return code === "cms.integrations.manage" || code.startsWith("users.") || code.startsWith("permission_overrides.") ||
    code === "roles.manage" || code.startsWith("modules.") || code.startsWith("it_authority.") || code.startsWith("security.") ||
    code.startsWith("employees.account.") || code.endsWith(".all_sites") ||
    code.endsWith(".all_departments");
}

// Confidential business-data authority (pay, contracts, employee documents,
// business history, workforce exports, procurement prices). Administering
// access is not the same as being entitled to hand out access to this data:
// the IT Manager can't delegate it at all, so it can't reach it through a
// proxy account or a custom role (docs/v2/DECISIONS.md V2-ADR-009).
const CONFIDENTIAL_PREFIXES = ["compensation.", "contract.", "employee_documents.", "business_history."];
const CONFIDENTIAL_CODES = new Set([
  "workforce.export", "procurement.view_prices", "procurement.pricing", "procurement.purchase",
  // Employee leave, rotation and entitlement data (reasons, medical
  // documents, balances): V2 Phase 4. Self-service and policy configuration
  // stay ordinary.
  "leave.view", "leave.review", "leave.review_department", "leave.approve", "leave.transfer", "leave.review_transferred",
  "leave.allocate", "leave.opening_balance.manage", "leave.adjust", "leave.export", "leave.audit.view",
  "rotation.view", "rotation.assign", "rotation.opening_balance.manage", "rotation.adjust", "rotation.export", "rotation.audit.view",
  // Workforce Insights (V2 Phase 5): names and counts of people on leave,
  // rotation and attendance. Staffing thresholds stay ordinary configuration.
  "workforce_insights.overview", "workforce_insights.calendar", "workforce_insights.setup", "workforce_insights.export",
]);
export function isConfidentialDataPermission(code) {
  return CONFIDENTIAL_CODES.has(code) || CONFIDENTIAL_PREFIXES.some((prefix) => code.startsWith(prefix));
}

// Protected administrative authority: never delegable by anyone but the CEO.
export function isProtectedAuthorityPermission(code) {
  return code.startsWith("it_authority.") || code.startsWith("security.");
}

// CEO: unrestricted.
// IT Manager (the delegated application administrator): ordinary and
//   administrative permissions, but never protected authority and never
//   confidential business-data authority.
// Everyone else: only what they hold, never reserved governance authority.
export function canDelegatePermissions(actor, codes) {
  if (actor.role === CEO_ROLE) return true;
  if (actor.role === IT_MANAGER_ROLE) {
    return codes.every((code) => !isProtectedAuthorityPermission(code) && !isConfidentialDataPermission(code));
  }
  return codes.every((code) => actor.permissions.has(code) && !isReservedDelegationPermission(code));
}

export function assertDelegablePermissions(actor, codes) {
  if (!canDelegatePermissions(actor, codes)) {
    throw new ForbiddenError("Delegation requires permissions you hold; governance and company-wide authority can only be delegated by CEO.");
  }
}

// Called inside the mutation transaction, AFTER locking the target User.
// No separate-connection audit while holding its FK row lock.
export async function assertLockedGovernanceTarget(client, actor, target, nextRole = target?.role) {
  if (!target || (!hasCompanyWideAdministration(actor) && target.site_id !== actor.siteId)) {
    throw new NotFoundError("User not found.");
  }
  if (isProtectedTarget(actor, target.role) || target.id === actor.id ||
      ((target.role === UM_ROLE || nextRole === UM_ROLE) && !actor.permissions.has(UM_MANAGE_PERMISSION))) {
    throw new ForbiddenError("This account is protected from this governance action.");
  }
  if (!hasCompanyWideAdministration(actor)) {
    const profile = await getUserProfileById(target.id, client);
    if (profile.permissions.some(isReservedDelegationPermission)) {
      throw new ForbiddenError("Only CEO can administer an account with delegated governance or company-wide authority.");
    }
  }
}
