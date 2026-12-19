import pool from "../../config/database.js";
import {
  DEPARTMENT_EXPRESSION,
  PROFILE_SOURCE,
  USER_PROFILE_QUERY,
  effectivePermissionExists,
} from "./user-profile.query.js";

// ONE definition of "does this user effectively hold this permission":
// role grant, or individual GRANT, or an active capability bundle, minus an
// individual DENY. Parameterized only by the SQL expression naming the
// permission, so the per-user array projection below and the set-oriented
// eligibility query cannot drift apart on GRANT/DENY/bundle precedence —
// which is the reason recipient routing shared this projection in the first
// place.

// The authoritative department for a user, shared for the same reason: the
// effective-dated assignment wins, a transfer out narrows scope rather than
// leaving a stale value, and a cross-site mismatch resolves to NULL.


// Single source of truth for "who is this user and what can they do" — used
// by both the authenticate middleware (on every request) and login (so the
// token response and /auth/me response are never out of sync).
//
// Effective permissions = role permissions + individual grants - individual
// denials (docs/DECISIONS.md). A LATERAL subquery per user keeps this a
// single-row result without a GROUP BY across three joined tables; it's
// provably identical to the old role-only query when
// user_permission_overrides is empty, which it is for every user until the
// Workforce governance UI/API starts writing rows into it.
//
// WHO may act (role + permissions) stays Governance-controlled. WHERE they
// may act — department scope — is resolved here, once, for every request.
//
// For a User linked to an Employee, the authoritative department is that
// Employee's CURRENT effective-dated assignment, not a second department
// column on the user row. Those two could otherwise drift, and in practice
// always did: createLoginForEmployee never populated users.department_id at
// all, so an employee-linked Team Lead with a real Civil assignment arrived
// with departmentId = null and department-scope.js correctly — but
// uselessly — refused every departmental action.
//
// Precedence is deliberate:
//   linked Employee WITH a current assignment  -> that assignment's department
//                                                 (even when it is NULL, so a
//                                                 transfer out of a department
//                                                 narrows scope rather than
//                                                 leaving a stale value)
//   otherwise                                  -> users.department_id, which
//                                                 remains the explicit scope
//                                                 for non-employee accounts
//                                                 (bootstrap, service, future
//                                                 external users)
//
// "Current" uses the same effective-dated rule as the rest of Workforce
// (departments/positions/rotation repositories): the latest assignment whose
// effective_date has actually arrived, so a future-dated transfer does not
// move scope early. Missing scope stays NULL — never a fallback to
// all-departments; department-scope.js already treats NULL as restrictive.
//
// Department scope must never become cross-site reach. department-scope.js
// is keyed on department alone and never re-checks site, so if a linked
// Employee's current assignment names a department belonging to a DIFFERENT
// site than the User's own site_id, adopting it would hand that user another
// site's records. That state is reachable in practice, because the transfer
// path deliberately declines to move a privileged account's site scope on its
// own. Such an inconsistency resolves to NULL — restrictive denial rather than
// silently trusting mismatched data, and never a silent site move.
//
// site_id is deliberately NOT derived here. Employee site changes already
// have explicit, audited synchronisation in employees.service.js, which
// intentionally refuses to move a privileged account's site scope on its own
// (see the SITE_CHANGED branch). Overriding that here would silently reverse
// a documented decision.
async function selectUserProfiles(executor, userId = null) {
  const result = await executor.query(USER_PROFILE_QUERY, [userId]);

  return result.rows;
}

// Which ACTIVE users are eligible to perform this workflow action right now.
//
// Set-oriented on purpose. This used to load EVERY user profile — each with
// its full effective permission set aggregated across all ~93 permissions —
// and filter them in JavaScript, inside the caller's write transaction, while
// it held its row lock. Demand submit measured 23ms at 13 users and 250ms at
// 3013: linear in TOTAL user count regardless of how many were eligible, paid
// while concurrent transitions on the same record queued behind it.
//
// The rules are unchanged and still evaluated in the same place as
// authentication: active profile (user AND role AND site), effectively holds
// `capabilityCode`, and is in scope — CEO, or holds `allScopePermissionCode`
// if one is given, or matches `siteId` (and `departmentId` when narrowed).
export async function selectEligibleRecipientIds(
  executor,
  { capabilityCode, allScopePermissionCode = null, siteId, departmentId = null },
) {
  const result = await executor.query(
    `SELECT u.id
     ${PROFILE_SOURCE}
     JOIN permissions capability ON capability.code = $1
     LEFT JOIN permissions all_scope ON all_scope.code = $2::text
     WHERE u.is_active AND r.is_active AND s.is_active
       AND ${effectivePermissionExists("capability.id")}
       AND (
         r.name = 'CEO'
         OR (all_scope.id IS NOT NULL AND ${effectivePermissionExists("all_scope.id")})
         OR (
           u.site_id = $3::uuid
           AND ($4::uuid IS NULL OR ${DEPARTMENT_EXPRESSION} = $4::uuid)
         )
       )
     ORDER BY u.id`,
    [capabilityCode, allScopePermissionCode, siteId, departmentId],
  );

  return result.rows.map((row) => row.id);
}

export async function getUserProfileById(userId, executor = pool) {
  const rows = await selectUserProfiles(executor, userId);
  return rows[0] || null;
}

// The all-zero UUID. A real users.id is generated by gen_random_uuid(), which
// never produces it, so this matches no row — but the query still plans and
// initializes, and PostgreSQL checks table privileges and RLS for every
// relation in the range table at executor start, before a single row is read.
const SERVING_PROBE_USER_ID = "00000000-0000-0000-0000-000000000000";

// Readiness' authentication serving probe. It deliberately calls the REAL
// profile projection rather than a hand-written stand-in query: this is the
// exact statement /auth/login and every authenticated request depend on, so
// a table, join, RLS policy or privilege that authentication needs cannot be
// missing from the probe. If the connected role cannot execute it, this
// throws (PostgreSQL 42501 for a missing privilege or a deny-all RLS table)
// and readiness reports not-ready instead of certifying an instance where
// every login would return 500.
//
// Returns nothing: a zero-row result is the expected success case. Only the
// ability to execute is being asserted.
export async function probeUserProfileServing(executor = pool) {
  await selectUserProfiles(executor, SERVING_PROBE_USER_ID);
}

// A deactivated role or site must immediately stop granting operational
// authority, even if the user row itself is still marked active — the
// account can be individually fine while its role has been retired or its
// whole site taken offline.
export function isProfileActive(profile) {
  return Boolean(profile) && profile.is_active && profile.role_is_active && profile.site_is_active;
}

// Logout's actual revocation step (see auth.controller.js): every
// previously issued JWT for this user carries the session_version it was
// issued under, checked on every authenticated request — bumping it here
// makes all of them, including one an attacker captured earlier, fail
// their next use. Coarser than per-device sessions (this ends every
// session for the user, not just the current one), an accepted trade-off
// for the simpler mechanism — see docs/DECISIONS.md.
export async function bumpSessionVersion(userId) {
  await pool.query("UPDATE users SET session_version = session_version + 1 WHERE id = $1", [userId]);
}

// Every user's profile with effective permissions (same query as
// authentication). Used by the access reports; bounded by the user count.
export async function listUserProfiles(executor = pool) {
  return selectUserProfiles(executor, null);
}
