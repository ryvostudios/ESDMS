// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "system_administration",
  name: "System Administration",
  category: "Platform",
  description: "IT administration: module management, branding, content, integrations, audit center and system health.",
  status: "implemented",
  core: true,
  dependsOn: [
    "access_governance"
  ],
  siteScoped: false,
  apiPrefixes: [
    "/cms"
  ],
  permissionPrefixes: [
    "cms.",
    "modules."
  ],
  navigation: [
    {
      label: "System Administration",
      path: "/cms"
    }
  ],
  configuration: [
    "permissions",
    "branding",
    "content",
    "integrations",
    "audit",
    "system",
    "modules"
  ],
  reports: [],
  notifications: {
    entityTypes: []
  }
});
