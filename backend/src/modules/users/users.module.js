// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "access_governance",
  name: "Users & Access",
  category: "Platform",
  description: "User accounts, roles, capability bundles and individual permission overrides.",
  status: "implemented",
  core: true,
  dependsOn: [
    "authentication"
  ],
  siteScoped: false,
  apiPrefixes: [
    "/users",
    "/roles",
    "/it-authority"
  ],
  permissionPrefixes: [
    "users.",
    "permission_overrides.",
    "roles.",
    "it_authority."
  ],
  navigation: [
    {
      label: "Users & Access",
      path: "/governance"
    }
  ],
  configuration: [
    "users",
    "roles"
  ],
  reports: [],
  notifications: {
    entityTypes: []
  }
});
