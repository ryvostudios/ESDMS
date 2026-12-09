// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "authentication",
  name: "Authentication",
  category: "Platform",
  description: "Sign-in, sessions, password change and session revocation.",
  status: "implemented",
  core: true,
  dependsOn: [],
  siteScoped: false,
  apiPrefixes: [
    "/auth",
    "/security"
  ],
  permissionPrefixes: [
    "security."
  ],
  navigation: [],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: []
  }
});
