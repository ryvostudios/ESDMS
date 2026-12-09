import pool from "../../config/database.js";
import config from "../../config/env.js";
import { effectiveStates, MODULES } from "../../shared/modules/module-registry.js";
import { restrictedStateRows } from "../../shared/modules/module-state.repository.js";
import { CEO_ROLE, IT_MANAGER_ROLE } from "../../shared/authorization/platform-authority.js";
import { systemInfo } from "./cms.service.js";

// IT Administration → System overview. Every value is read from the running
// system at request time; nothing is assumed healthy. Components that don't
// exist yet are reported as "not implemented", never as "ok".

const SECURITY_ACTIONS = [
  "PRIVILEGE_ESCALATION_ATTEMPT", "STEP_UP_FAILED", "MFA_ENABLED", "MFA_DISABLED", "MFA_RESET", "MFA_RECOVERY_CODE_USED",
  "PASSWORD_RECOVERY_INITIATED", "PASSWORD_RECOVERY_COMPLETED", "IT_AUTHORITY_GRANTED", "IT_AUTHORITY_REVOKED", "MODULE_STATE_CHANGED",
];

export async function overview(actor) {
  const [system, outbox, stateRows, privileged] = await Promise.all([
    systemInfo(),
    pool.query(
      `SELECT channel, status, count(*)::int AS n FROM notification_outbox
        WHERE status IN ('PENDING','PROCESSING','FAILED','UNCERTAIN') GROUP BY channel, status ORDER BY channel, status`,
    ),
    restrictedStateRows(),
    pool.query(
      `SELECT r.name AS role, count(*)::int AS total, count(m.enabled_at)::int AS with_mfa
         FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN user_mfa m ON m.user_id = u.id
        WHERE u.is_active AND r.name = ANY($1::text[]) GROUP BY r.name`,
      [[CEO_ROLE, IT_MANAGER_ROLE]],
    ),
  ]);

  const companyStates = effectiveStates(stateRows, null);
  const moduleCounts = {};
  for (const module of MODULES) moduleCounts[companyStates[module.id]] = (moduleCounts[companyStates[module.id]] ?? 0) + 1;
  const privilegedByRole = Object.fromEntries(privileged.rows.map((row) => [row.role, row]));
  const failedJobs = outbox.rows.filter((row) => row.status === "FAILED" || row.status === "UNCERTAIN").reduce((sum, row) => sum + row.n, 0);

  const security = actor.permissions.has("cms.audit.view")
    ? (await pool.query(
      `SELECT g.action, g.created_at, a.full_name AS actor, t.full_name AS target
         FROM governance_audit_log g JOIN users a ON a.id = g.actor_user_id LEFT JOIN users t ON t.id = g.target_user_id
        WHERE g.action = ANY($1::text[]) ORDER BY g.created_at DESC, g.id DESC LIMIT 15`,
      [SECURITY_ACTIONS],
    )).rows
    : null;

  const warnings = [];
  if (!system.ready) warnings.push({ level: "danger", text: "The database is not ready for this backend revision. Run the reviewed database release." });
  if (!process.env.SECURITY_MASTER_KEY) warnings.push({ level: "warning", text: "Two-step verification isn't configured (SECURITY_MASTER_KEY is missing), so privileged recovery is unavailable." });
  if (!privilegedByRole[IT_MANAGER_ROLE]?.total) warnings.push({ level: "info", text: "No IT Manager is assigned." });
  for (const role of [CEO_ROLE, IT_MANAGER_ROLE]) {
    const row = privilegedByRole[role];
    if (row && row.with_mfa < row.total) {
      warnings.push({ level: "warning", text: `${row.total - row.with_mfa} of ${row.total} ${role === CEO_ROLE ? "CEO" : "IT Manager"} account(s) don't use two-step verification.` });
    }
  }
  if (failedJobs > 0) warnings.push({ level: "warning", text: `${failedJobs} background job(s) failed or have an uncertain outcome and need review.` });
  if (config.isProduction && config.storageProvider === "local") warnings.push({ level: "danger", text: "Production is using local file storage." });
  warnings.push({ level: "info", text: "Backup & Recovery is not implemented yet (V2 Phase 8). No automatic backups are running." });

  return {
    revision: { backend: system.backendRevision, environment: system.environment },
    database: {
      ready: system.ready, schemaCompatible: system.schemaCompatible, runtimeAccessHealthy: system.runtimeAccessHealthy,
      latestMigration: system.latestMigration, expectedMigration: system.expectedMigration,
    },
    storage: { provider: config.storageProvider, verified: false },
    notifications: { whatsapp: config.whatsapp.enabled ? "configured (delivery not verified here)" : "simulated / not configured", queue: outbox.rows },
    modules: { counts: moduleCounts, total: MODULES.length },
    privilegedAccounts: [CEO_ROLE, IT_MANAGER_ROLE].map((role) => ({ role, total: privilegedByRole[role]?.total ?? 0, withMfa: privilegedByRole[role]?.with_mfa ?? 0 })),
    backups: { status: "not_implemented" },
    securityEvents: security,
    warnings,
    generatedAt: new Date().toISOString(),
  };
}
