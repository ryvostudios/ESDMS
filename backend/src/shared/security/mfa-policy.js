// Mandatory two-step verification policy (docs/v2/DECISIONS.md V2-ADR-009).
// MFA_REQUIRED_ROLES is a comma-separated list of role names, e.g.
// "CEO,IT_MANAGER". Empty (the default) = not enforced. Read per request, so
// it changes with configuration only, never with code.
//
// Enforcement never blocks sign-in: an affected account without MFA can sign
// in, but every permission-protected action answers MFA_ENROLLMENT_REQUIRED
// until it enrolls. That is what keeps the policy from locking anyone out.
export function mfaRequiredRoles(env = process.env) {
  return new Set(String(env.MFA_REQUIRED_ROLES ?? "").split(",").map((role) => role.trim()).filter(Boolean));
}

export function mfaEnrollmentRequired(role, mfaEnabled, env = process.env) {
  return !mfaEnabled && mfaRequiredRoles(env).has(role);
}
