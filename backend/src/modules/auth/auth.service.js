import argon2 from "argon2";
import jwt from "jsonwebtoken";
import pool from "../../config/database.js";
import config from "../../config/env.js";
import { getUserProfileById, isProfileActive } from "../../shared/users/user-profile.repository.js";
import { withTransaction } from "../../shared/db/with-transaction.js";
import { MFA_CHALLENGE_AUDIENCE, mfaEnabled, verifySecondFactor } from "./security.service.js";
import { mfaEnrollmentRequired } from "../../shared/security/mfa-policy.js";

// A fixed, valid Argon2id hash of an arbitrary string — never a real
// password, never derived from any secret. Used only so a missing or
// deactivated account still pays Argon2's verification cost, keeping
// response time uniform regardless of whether the email exists. Without
// this, response latency alone would let an attacker enumerate valid
// emails (real accounts take ~argon2-verify-time longer than missing ones).
const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=65536,p=4,t=3$Qi26MXI97heIwfZvilM3AA$3AxkXENWudP7d3HPehPEIyLkPS1mhN5EKOqpFwKjSgo";

export async function loginUser(email, password, rememberMe = false) {
  const normalizedEmail = email.trim().toLowerCase();

  const result = await pool.query(
    `SELECT u.id, u.password_hash, u.is_active, r.is_active AS role_is_active, s.is_active AS site_is_active
     FROM users u
     JOIN roles r ON r.id = u.role_id
     JOIN sites s ON s.id = u.site_id
     WHERE LOWER(u.email) = $1
     LIMIT 1`,
    [normalizedEmail],
  );

  const authRow = result.rows[0];
  const isAccountUsable =
    Boolean(authRow) && authRow.is_active && authRow.role_is_active && authRow.site_is_active;

  // Always verify against something — real hash if usable, dummy hash if
  // not — so this call takes the same time either way.
  const passwordValid = await argon2.verify(
    isAccountUsable ? authRow.password_hash : DUMMY_PASSWORD_HASH,
    password,
  );

  if (!isAccountUsable || !passwordValid) {
    return null;
  }

  const profile = await getUserProfileById(authRow.id);

  // Two-step verification: the password alone yields only a short-lived,
  // purpose-bound challenge; the session is issued by completeMfaLogin().
  if (await mfaEnabled(profile.id)) {
    const challenge = jwt.sign({ sub: profile.id, sv: profile.session_version, rm: Boolean(rememberMe) }, config.jwtSecret, {
      expiresIn: 5 * 60, issuer: config.jwtIssuer, audience: MFA_CHALLENGE_AUDIENCE,
    });
    return { mfaRequired: true, challenge };
  }

  return issueSession(profile, rememberMe);
}

// The second login step: a valid, unexpired challenge for an unchanged
// session generation, plus a TOTP (replay-protected) or recovery code.
export async function completeMfaLogin(challenge, code) {
  let payload;
  try {
    payload = jwt.verify(challenge, config.jwtSecret, { issuer: config.jwtIssuer, audience: MFA_CHALLENGE_AUDIENCE });
  } catch {
    return null;
  }
  const profile = await getUserProfileById(payload.sub);
  if (!isProfileActive(profile) || profile.session_version !== payload.sv) return null;
  const ok = await withTransaction((client) => verifySecondFactor(client, profile.id, code));
  if (!ok) return null;
  return { ...issueSession(profile, payload.rm), rememberMe: payload.rm };
}

function issueSession(profile, rememberMe) {
  // V2.1: dormant-account monitoring. Best effort; never blocks a sign-in.
  pool.query("UPDATE users SET last_sign_in_at = now() WHERE id = $1", [profile.id]).catch(() => {});
  const token = jwt.sign(
    {
      sub: profile.id,
      role: profile.role,
      // Compared against the user's current session_version on every
      // authenticated request — logout bumps it, which invalidates this
      // exact token (and every other one issued before the bump) even
      // though it's still cryptographically valid and unexpired.
      sv: profile.session_version,
    },
    config.jwtSecret,
    {
      // "Remember me": a longer-lived token, opted into per-login — see
      // config/env.js. Everything else about the token (claims, revocation
      // via sv/session_version) is identical either way. Remember-me passes
      // a plain NUMBER of seconds (never a duration string) — jsonwebtoken
      // interprets a number as an unambiguous seconds count, avoiding the
      // string-parsing mismatch described in config/env.js.
      expiresIn: rememberMe
        ? config.rememberMeTtlSeconds
        : config.jwtExpiresIn,
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
    },
  );

  return {
    token,
    // Same shape as auth.controller.js's /auth/me — the frontend must see
    // an identical user object regardless of which endpoint produced it.
    // Omitting mustChangePassword here (a real bug caught by a live
    // browser smoke test, not the test suite — see docs/DECISIONS.md) let
    // a freshly-onboarded Employee's very first page render with no
    // opportunity to redirect to the forced password-change screen; the
    // requirement only surfaced as an ordinary failed API call.
    user: {
      id: profile.id,
      email: profile.email,
      fullName: profile.full_name,
      role: profile.role,
      departmentId: profile.department_id,
      siteId: profile.site_id,
      employeeId: profile.employee_id,
      mustChangePassword: profile.must_change_password,
      mfaEnrollmentRequired: mfaEnrollmentRequired(profile.role, profile.mfa_enabled),
      permissions: profile.permissions,
    },
  };
}
