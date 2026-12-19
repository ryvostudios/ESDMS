import crypto from "node:crypto";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import QRCode from "qrcode";
import { z } from "zod";
import pool from "../../config/database.js";
import config from "../../config/env.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { enqueue } from "../../shared/notifications/outbox.repository.js";
import { seal, unseal } from "../../shared/storage/cloud-crypto.js";
import { base32Encode, stepAt, verifyTotp } from "../../shared/security/totp.js";
import { CEO_ROLE, IT_MANAGER_ROLE } from "../../shared/authorization/platform-authority.js";
import { ConflictError, ForbiddenError, NotFoundError, ServiceUnavailableError, ValidationError } from "../../shared/errors/app-error.js";

// TOTP MFA, step-up and privileged password recovery (docs/v2/DECISIONS.md
// V2-ADR-008). Never logs or returns secrets, codes or token values except
// the one-time displays the owner/initiator needs.

const STEP_UP_SECONDS = 10 * 60;
const RECOVERY_TTL_MINUTES = 60;
const MAX_RECOVERIES_PER_HOUR = 5;
const RECOVERY_CODE_COUNT = 10;
export const STEP_UP_COOKIE = "esdms_step_up";
export const STEP_UP_AUDIENCE = `${config.jwtAudience}:step-up`;
export const MFA_CHALLENGE_AUDIENCE = `${config.jwtAudience}:mfa`;

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function keySettings(env = process.env) {
  const key = env.SECURITY_MASTER_KEY;
  if (!key) throw new ServiceUnavailableError("Two-step verification is not configured on this server.");
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key, "base64").length !== 32) {
    throw new ServiceUnavailableError("Two-step verification is misconfigured on this server.");
  }
  return { key, keyVersion: env.SECURITY_KEY_VERSION || "1" };
}
const sealSecret = (userId, secret) => seal(secret.toString("base64"), `mfa:${userId}`, keySettings());
function unsealSecret(userId, envelope) {
  try {
    return Buffer.from(unseal(envelope, `mfa:${userId}`, keySettings()), "base64");
  } catch (error) {
    if (error.message?.startsWith("Two-step")) throw error;
    throw new ServiceUnavailableError("Two-step verification secrets cannot be decrypted. Check the server key configuration.");
  }
}

const normalizeRecoveryCode = (code) => code.toLowerCase().replace(/[^a-z2-7]/g, "");
function newRecoveryCodes() {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const raw = base32Encode(crypto.randomBytes(7)).toLowerCase().slice(0, 10);
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}

export const codeSchema = z.object({ code: z.string().trim().min(6).max(20) }).strict();
export const stepUpSchema = z.object({ password: z.string().min(1).max(200), code: z.string().trim().max(20).optional() }).strict();
export const disableSchema = stepUpSchema;
export const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export const recoverySchema = z.object({ userId: z.string().uuid(), reason: z.string().trim().min(3).max(500) }).strict();
export const tokenSchema = z.object({ token: z.string().trim().min(20).max(200) }).strict();
export const completeSchema = tokenSchema.extend({
  newPassword: z.string().min(12, "Password must be at least 12 characters.").max(200),
  code: z.string().trim().max(20).optional(),
}).strict();

export function parse(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new ValidationError("Invalid request.", z.flattenError(result.error));
  return result.data;
}

async function enrollment(executor, userId, lock = false) {
  const { rows } = await executor.query(`SELECT * FROM user_mfa WHERE user_id = $1${lock ? " FOR UPDATE" : ""}`, [userId]);
  return rows[0] ?? null;
}

export async function mfaEnabled(userId, executor = pool) {
  const row = await enrollment(executor, userId);
  return Boolean(row?.enabled_at);
}

// Verifies a TOTP (replay-protected) or consumes a recovery code. Must run
// inside the caller's transaction; returns false on any mismatch.
export async function verifySecondFactor(client, userId, code) {
  const row = await enrollment(client, userId, true);
  if (!row?.enabled_at || !code) return false;
  if (/^\d{6}$/.test(code)) {
    const step = verifyTotp(unsealSecret(userId, row.secret_sealed), code);
    if (step === null || step <= Number(row.last_used_step)) return false;
    await client.query("UPDATE user_mfa SET last_used_step = $2, updated_at = CURRENT_TIMESTAMP WHERE user_id = $1", [userId, step]);
    return true;
  }
  const hash = sha256(normalizeRecoveryCode(code));
  if (!row.recovery_code_hashes.includes(hash)) return false;
  await client.query(
    "UPDATE user_mfa SET recovery_code_hashes = array_remove(recovery_code_hashes, $2), updated_at = CURRENT_TIMESTAMP WHERE user_id = $1",
    [userId, hash],
  );
  await recordGovernanceAudit(client, {
    actorUserId: userId, targetUserId: userId, action: "MFA_RECOVERY_CODE_USED",
    metadata: { remaining: row.recovery_code_hashes.length - 1 },
  });
  return true;
}

export async function mfaStatus(user) {
  const row = await enrollment(pool, user.id);
  return {
    enabled: Boolean(row?.enabled_at),
    pending: Boolean(row && !row.enabled_at),
    enabledAt: row?.enabled_at ?? null,
    recoveryCodesRemaining: row?.enabled_at ? row.recovery_code_hashes.length : 0,
    configured: Boolean(process.env.SECURITY_MASTER_KEY),
  };
}

export async function startEnrollment(user) {
  keySettings();
  const existing = await enrollment(pool, user.id);
  if (existing?.enabled_at) throw new ConflictError("Two-step verification is already on.");
  const secret = crypto.randomBytes(20);
  const saved = await pool.query(
    `INSERT INTO user_mfa (user_id, secret_sealed) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET secret_sealed = EXCLUDED.secret_sealed, last_used_step = 0,
       recovery_code_hashes = '{}', updated_at = CURRENT_TIMESTAMP
     WHERE user_mfa.enabled_at IS NULL RETURNING user_id`,
    [user.id, sealSecret(user.id, secret)],
  );
  if (!saved.rowCount) throw new ConflictError("Two-step verification was enabled while setup was starting. Reload your security settings.");
  const base32 = base32Encode(secret);
  const label = encodeURIComponent(`D-set:${user.email}`);
  const otpauthUri = `otpauth://totp/${label}?secret=${base32}&issuer=D-set&algorithm=SHA1&digits=6&period=30`;
  return { secret: base32, otpauthUri, qrDataUrl: await QRCode.toDataURL(otpauthUri, { margin: 1, width: 220 }) };
}

export async function confirmEnrollment(user, { code }) {
  return withTransaction(async (client) => {
    const row = await enrollment(client, user.id, true);
    if (!row || row.enabled_at) throw new ConflictError("Start setting up two-step verification first.");
    const step = verifyTotp(unsealSecret(user.id, row.secret_sealed), code);
    if (step === null) throw new ValidationError("That code didn't match. Check your device's time and try the current code.");
    const codes = newRecoveryCodes();
    await client.query(
      `UPDATE user_mfa SET enabled_at = CURRENT_TIMESTAMP, last_used_step = $2, recovery_code_hashes = $3, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = $1`,
      [user.id, step, codes.map((c) => sha256(normalizeRecoveryCode(c)))],
    );
    await recordGovernanceAudit(client, { actorUserId: user.id, targetUserId: user.id, action: "MFA_ENABLED", metadata: {} });
    return { enabled: true, recoveryCodes: codes };
  });
}

async function verifyPassword(executor, userId, password) {
  const { rows } = await executor.query("SELECT password_hash FROM users WHERE id = $1", [userId]);
  return Boolean(rows[0]) && argon2.verify(rows[0].password_hash, password);
}

export async function disableMfa(user, { password, code }) {
  return withTransaction(async (client) => {
    if (!(await verifyPassword(client, user.id, password)) || !(await verifySecondFactor(client, user.id, code))) {
      throw new ForbiddenError("Password or code is incorrect.");
    }
    await client.query("DELETE FROM user_mfa WHERE user_id = $1", [user.id]);
    await recordGovernanceAudit(client, { actorUserId: user.id, targetUserId: user.id, action: "MFA_DISABLED", metadata: {} });
    return { enabled: false };
  });
}

// Re-verification for sensitive administration: password, plus a second
// factor whenever the user has MFA. Issues a short-lived HttpOnly claim
// bound to the current session version.
export async function stepUp(user, { password, code }) {
  return withTransaction(async (client) => {
    const passwordOk = await verifyPassword(client, user.id, password);
    const hasMfa = await mfaEnabled(user.id, client);
    const factorOk = !hasMfa || (await verifySecondFactor(client, user.id, code));
    if (!passwordOk || !factorOk) {
      // Audited on its own connection after this transaction rolls back.
      setImmediate(() => recordGovernanceAudit(pool, { actorUserId: user.id, targetUserId: user.id, action: "STEP_UP_FAILED", metadata: { mfa: hasMfa } }).catch(() => {}));
      throw new ForbiddenError(hasMfa ? "Password or code is incorrect." : "Password is incorrect.");
    }
    const token = jwt.sign({ sub: user.id, sv: user.sessionVersion, mfa: hasMfa }, config.jwtSecret, {
      expiresIn: STEP_UP_SECONDS, issuer: config.jwtIssuer, audience: STEP_UP_AUDIENCE,
    });
    return { token, mfa: hasMfa, expiresInSeconds: STEP_UP_SECONDS };
  });
}

async function notifySecurity(client, { targetUserId, siteId, eventType, payload, idempotencyKey }) {
  const { rows } = await client.query(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.is_active AND (u.id = $1 OR r.name = ANY($2::text[]))`,
    [targetUserId, [CEO_ROLE, IT_MANAGER_ROLE]],
  );
  await enqueue(client, rows.map((row) => ({
    channel: "IN_APP", eventType, entityType: "USER_ACCOUNT", entityId: targetUserId,
    recipientUserId: row.id, recipientSiteId: siteId, idempotencyKey: `${idempotencyKey}:${row.id}`, payload,
  })));
}

async function lockTarget(client, userId) {
  const { rows } = await client.query(
    `SELECT u.id, u.full_name, u.email, u.site_id, u.is_active, r.name AS role
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 FOR UPDATE OF u`,
    [userId],
  );
  if (!rows[0]) throw new NotFoundError("User not found.");
  return rows[0];
}

// Lost authenticator: remove another account's enrollment so the owner can
// enroll again. The CEO's MFA is never reset in the application (recovery
// codes or the operator procedure only); an IT Manager's only by the CEO.
export async function resetMfa(actor, userId, { reason }) {
  if (userId === actor.id) throw new ForbiddenError("Use your own security settings instead.");
  return withTransaction(async (client) => {
    const target = await lockTarget(client, userId);
    if (target.role === CEO_ROLE) throw new ForbiddenError("The CEO's two-step verification can't be reset here. Use a recovery code or the documented operator procedure.");
    if (target.role === IT_MANAGER_ROLE && actor.role !== CEO_ROLE) throw new ForbiddenError("Only the CEO can reset an IT Manager's two-step verification.");
    const removed = await client.query("DELETE FROM user_mfa WHERE user_id = $1 RETURNING user_id", [userId]);
    if (!removed.rowCount) throw new ValidationError("This account doesn't use two-step verification.");
    await client.query("UPDATE users SET session_version = session_version + 1 WHERE id = $1", [userId]);
    await recordGovernanceAudit(client, { actorUserId: actor.id, targetUserId: userId, action: "MFA_RESET", metadata: { reason } });
    await notifySecurity(client, {
      targetUserId: userId, siteId: target.site_id, eventType: "SECURITY_MFA_RESET",
      payload: { targetName: target.full_name, by: actor.fullName, reason }, idempotencyKey: `mfa-reset:${userId}:${Date.now()}`,
    });
    return { userId, mfaEnabled: false };
  });
}

// Start a password recovery. The initiator never learns or sets the new
// password; the owner sets it through the single-use link, and an MFA
// account also needs the owner's own code, so the initiator can't complete
// it alone. CEO and IT Manager accounts are recoverable here only with MFA.
export async function initiateRecovery(actor, { userId, reason }) {
  if (userId === actor.id) throw new ForbiddenError("You can't start a recovery for your own account.");
  return withTransaction(async (client) => {
    const target = await lockTarget(client, userId);
    if (!target.is_active) throw new ValidationError("This account is inactive.");
    const targetMfa = await mfaEnabled(userId, client);
    if ((target.role === CEO_ROLE || target.role === IT_MANAGER_ROLE) && !targetMfa) {
      throw new ConflictError("This protected account has no two-step verification, so a recovery started by someone else could be used to take it over. Use the documented operator procedure instead.");
    }
    const recent = await client.query(
      "SELECT count(*)::int AS n FROM password_recovery_tokens WHERE created_by_user_id = $1 AND created_at > now() - interval '1 hour'",
      [actor.id],
    );
    if (recent.rows[0].n >= MAX_RECOVERIES_PER_HOUR) throw new ConflictError("Too many recoveries started in the last hour. Try again later.");
    await client.query("UPDATE password_recovery_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL", [userId]);
    const token = crypto.randomBytes(32).toString("base64url");
    const { rows } = await client.query(
      `INSERT INTO password_recovery_tokens (user_id, token_hash, created_by_user_id, reason, expires_at)
       VALUES ($1, $2, $3, $4, now() + ($5 || ' minutes')::interval) RETURNING id, expires_at`,
      [userId, sha256(token), actor.id, reason, String(RECOVERY_TTL_MINUTES)],
    );
    // Every existing session of the account ends now.
    await client.query("UPDATE users SET session_version = session_version + 1 WHERE id = $1", [userId]);
    await recordGovernanceAudit(client, {
      actorUserId: actor.id, targetUserId: userId, action: "PASSWORD_RECOVERY_INITIATED",
      metadata: { recoveryId: rows[0].id, reason, ownerProofRequired: targetMfa, expiresAt: rows[0].expires_at },
    });
    await notifySecurity(client, {
      targetUserId: userId, siteId: target.site_id, eventType: "SECURITY_PASSWORD_RECOVERY_STARTED",
      payload: { targetName: target.full_name, by: actor.fullName, reason }, idempotencyKey: `recovery:${rows[0].id}`,
    });
    const base = config.appPublicUrl || config.frontendOrigins?.[0] || "";
    return {
      recoveryUrl: `${base.replace(/\/$/, "")}/recover#${token}`,
      expiresAt: rows[0].expires_at,
      ownerProofRequired: targetMfa,
      targetName: target.full_name,
    };
  });
}

async function lockToken(client, token) {
  // Consistent user → token → MFA order with recovery initiation/reset.
  const owner = (await client.query("SELECT user_id FROM password_recovery_tokens WHERE token_hash = $1", [sha256(token)])).rows[0];
  if (!owner) return null;
  const target = await lockTarget(client, owner.user_id);
  const { rows } = await client.query(
    `SELECT t.*, u.is_active FROM password_recovery_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 FOR UPDATE OF t`,
    [sha256(token)],
  );
  const row = rows[0];
  if (!row || row.used_at || row.revoked_at || new Date(row.expires_at) <= new Date() || !row.is_active) return null;
  return { ...row, targetRole: target.role };
}

export async function recoveryStatus({ token }) {
  return withTransaction(async (client) => {
    const row = await lockToken(client, token);
    if (!row) return { valid: false };
    const mfaRequired = await mfaEnabled(row.user_id, client);
    // A-3: an account promoted to a protected role after this link was
    // issued, and still without two-step verification, can't complete here
    // (completeRecovery refuses). Say so up front, neutrally: no role, no MFA
    // detail, and only someone holding a valid token ever gets this answer.
    if ((row.targetRole === CEO_ROLE || row.targetRole === IT_MANAGER_ROLE) && !mfaRequired) return { valid: false, operatorRequired: true };
    return { valid: true, mfaRequired, expiresAt: row.expires_at };
  });
}

export async function completeRecovery({ token, newPassword, code }) {
  return withTransaction(async (client) => {
    const row = await lockToken(client, token);
    if (!row) throw new ValidationError("This recovery link is invalid, expired or already used.");
    const hasMfa = await mfaEnabled(row.user_id, client);
    if ((row.targetRole === CEO_ROLE || row.targetRole === IT_MANAGER_ROLE) && !hasMfa) {
      throw new ConflictError("This protected account needs two-step verification before an application recovery can complete. Use the documented operator procedure.");
    }
    if (hasMfa && !(await verifySecondFactor(client, row.user_id, code))) {
      throw new ForbiddenError("Enter the current code from your authenticator app, or a recovery code.");
    }
    await client.query(
      `UPDATE users SET password_hash = $2, must_change_password = false, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [row.user_id, await argon2.hash(newPassword)],
    );
    await client.query("UPDATE password_recovery_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = $1", [row.id]);
    const target = await lockTarget(client, row.user_id);
    await recordGovernanceAudit(client, {
      actorUserId: row.user_id, targetUserId: row.user_id, action: "PASSWORD_RECOVERY_COMPLETED", metadata: { recoveryId: row.id },
    });
    await notifySecurity(client, {
      targetUserId: row.user_id, siteId: target.site_id, eventType: "SECURITY_PASSWORD_RECOVERY_COMPLETED",
      payload: { targetName: target.full_name }, idempotencyKey: `recovery-done:${row.id}`,
    });
    return { completed: true };
  });
}

// Stand-alone verification of the step-up cookie (middleware uses it).
export function readStepUp(token) {
  return jwt.verify(token, config.jwtSecret, { issuer: config.jwtIssuer, audience: STEP_UP_AUDIENCE });
}
