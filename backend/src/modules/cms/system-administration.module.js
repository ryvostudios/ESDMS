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
    "/cms",
    "/dashboard"
  ],
  permissionPrefixes: [
    "sites.",
    "business_options.",
    "units_of_measure.",
    "data_management.",
    "retention.",
    "cms.",
    "modules.",
    "dashboard."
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
    "help",
    "integrations",
    "audit",
    "system",
    "modules"
  ],
  notifications: {
    entityTypes: []
  },
  dashboard: [
    { id: "platform.attention", priority: 0, title: "Needs your attention", scopes: ["self", "site", "company"], drillDown: "/actions" },
    { id: "platform.system", title: "System status", permissions: ["modules.view", "modules.manage", "dashboard.configure"], scopes: ["company"], optional: true,
      drillDown: "/cms/overview", quickActions: [{ label: "System Administration", to: "/cms/overview", permissions: ["modules.view", "modules.manage", "dashboard.configure"] }] },
  ],
});
