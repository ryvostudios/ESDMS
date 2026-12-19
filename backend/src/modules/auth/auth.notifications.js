// Security notices. Mandatory and retained as security history. Never a
// recovery link, code or secret (those are handed over separately).
export const events = [
  { type: "SECURITY_PASSWORD_RECOVERY_STARTED", module: "authentication", category: "SECURITY", title: "A password recovery was started for an account", mandatory: true, priority: "HIGH", retention: "SECURITY", link: () => "/security" },
  { type: "SECURITY_PASSWORD_RECOVERY_COMPLETED", module: "authentication", category: "SECURITY", title: "An account password was reset", mandatory: true, priority: "HIGH", retention: "SECURITY", link: () => "/security" },
  { type: "SECURITY_MFA_RESET", module: "authentication", category: "SECURITY", title: "Two-step verification was reset for an account", mandatory: true, priority: "HIGH", retention: "SECURITY", link: () => "/security" },
];
