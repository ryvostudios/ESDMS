// V2.1 Phase D/F: security and administrative-activity monitoring. Read-only
// aggregates; never secrets, password hashes or audit metadata payloads.
// Company-wide administrators see everything; others see their own site.
import pool from "../../config/database.js";
import { hasCompanyWideAdministration } from "../../shared/authorization/platform-authority.js";

const SECURITY_ACTIONS = [
  "PRIVILEGE_ESCALATION_ATTEMPT", "SESSIONS_REVOKED", "USER_PASSWORD_RESET", "PASSWORD_CHANGE_REQUIRED",
  "USER_EMAIL_CHANGED", "USER_DEACTIVATED", "USER_ACTIVATED", "USER_CREATED", "USER_ROLE_CHANGED",
  "PERMISSION_GRANTED", "PERMISSION_DENIED", "PERMISSION_OVERRIDE_REMOVED", "CAPABILITY_BUNDLE_ASSIGNED",
  "CAPABILITY_BUNDLE_REMOVED", "RECOVERY_AUTHORIZED", "MFA_RESET", "USER_TEMP_PASSWORD_REGENERATED",
];

export async function securityOverview(actor) {
  const site = hasCompanyWideAdministration(actor) ? null : actor.siteId;
  const [accounts, privileged, expiring, events, attempts, recent] = await Promise.all([
    pool.query(
      `SELECT count(*) FILTER (WHERE u.is_active)::int AS active,
              count(*) FILTER (WHERE NOT u.is_active)::int AS inactive,
              count(*) FILTER (WHERE u.is_active AND u.must_change_password)::int AS must_change_password,
              count(*) FILTER (WHERE u.is_active AND (u.last_sign_in_at IS NULL OR u.last_sign_in_at < now() - interval '90 days'))::int AS dormant_90_days
         FROM users u JOIN roles r ON r.id = u.role_id
        WHERE r.name <> 'ARCHIVE_SERVICE' AND ($1::uuid IS NULL OR u.site_id = $1)`, [site]),
    pool.query(
      `SELECT r.name AS role, count(*)::int AS holders,
              count(*) FILTER (WHERE m.enabled_at IS NULL)::int AS without_mfa
         FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN user_mfa m ON m.user_id = u.id
        WHERE u.is_active AND r.name IN ('CEO','IT_MANAGER','UPPER_MANAGEMENT') AND ($1::uuid IS NULL OR u.site_id = $1)
        GROUP BY r.name ORDER BY r.name`, [site]),
    pool.query(
      `SELECT u.full_name, p.code AS grant_code, o.expires_at, 'permission' AS kind
         FROM user_permission_overrides o JOIN users u ON u.id = o.user_id JOIN permissions p ON p.id = o.permission_id
        WHERE o.effect = 'GRANT' AND o.expires_at BETWEEN now() AND now() + interval '7 days' AND ($1::uuid IS NULL OR u.site_id = $1)
       UNION ALL
       SELECT u.full_name, b.code, a.expires_at, 'bundle'
         FROM user_permission_bundle_assignments a JOIN users u ON u.id = a.user_id JOIN permission_bundles b ON b.id = a.bundle_id
        WHERE a.expires_at BETWEEN now() AND now() + interval '7 days' AND ($1::uuid IS NULL OR u.site_id = $1)
        ORDER BY expires_at LIMIT 50`, [site]),
    pool.query(
      `SELECT action, count(*)::int AS n FROM governance_audit_log
        WHERE created_at > now() - interval '30 days' AND action = ANY($2) AND ($1::uuid IS NULL OR scope_site_id = $1)
        GROUP BY action ORDER BY n DESC`, [site, SECURITY_ACTIONS]),
    pool.query(
      `SELECT a.created_at, u.full_name AS actor_name, a.metadata->>'attemptedAction' AS attempted_action
         FROM governance_audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
        WHERE a.action = 'PRIVILEGE_ESCALATION_ATTEMPT' AND a.created_at > now() - interval '30 days' AND ($1::uuid IS NULL OR a.scope_site_id = $1)
        ORDER BY a.created_at DESC LIMIT 20`, [site]),
    pool.query(
      `SELECT a.created_at, a.action, u.full_name AS actor_name, t.full_name AS target_name
         FROM governance_audit_log a LEFT JOIN users u ON u.id = a.actor_user_id LEFT JOIN users t ON t.id = a.target_user_id
        WHERE a.action = ANY($2) AND ($1::uuid IS NULL OR a.scope_site_id = $1)
        ORDER BY a.created_at DESC LIMIT 50`, [site, SECURITY_ACTIONS]),
  ]);
  return {
    scope: site ? "site" : "company",
    accounts: accounts.rows[0],
    privileged: privileged.rows,
    expiringAccess: expiring.rows,
    events30Days: events.rows,
    escalationAttempts: attempts.rows,
    recentActivity: recent.rows,
    signInThrottle: "Repeated failed sign-ins are slowed for 15 minutes per network and email. D-SET has no account lockout to clear, and a password reset does not lift the throttle.",
  };
}
