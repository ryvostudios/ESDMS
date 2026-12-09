// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "organization",
  name: "Organization",
  category: "Platform",
  description: "Sites, departments and positions shared by every business module.",
  status: "implemented",
  core: true,
  dependsOn: [],
  siteScoped: false,
  apiPrefixes: [
    "/departments",
    "/positions"
  ],
  permissionPrefixes: [
    "departments.",
    "positions."
  ],
  navigation: [],
  configuration: [
    "organization"
  ],
  reports: [],
  notifications: {
    entityTypes: []
  }
});
