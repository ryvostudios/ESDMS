// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "rotation",
  name: "Rotation",
  category: "Workforce",
  description: "Rotation policies and employee rotation balances.",
  status: "implemented",
  core: false,
  dependsOn: [
    "workforce"
  ],
  siteScoped: true,
  apiPrefixes: [
    "/rotation-policies",
    "/employees/:id/rotation",
    "/me/rotation"
  ],
  permissionPrefixes: [
    "rotation."
  ],
  navigation: [],
  configuration: [
    "workforce"
  ],
  reports: [],
  notifications: {
    entityTypes: []
  }
});
