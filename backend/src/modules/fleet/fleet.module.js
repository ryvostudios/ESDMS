// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "fleet",
  name: "Fleet",
  category: "Operations",
  description: "Driver and vehicle master data.",
  status: "implemented",
  core: false,
  dependsOn: [],
  siteScoped: true,
  apiPrefixes: [
    "/drivers",
    "/vehicles"
  ],
  permissionPrefixes: [
    "driver.",
    "vehicle."
  ],
  navigation: [
    {
      label: "Drivers",
      path: "/fleet/drivers"
    },
    {
      label: "Vehicles",
      path: "/fleet/vehicles"
    }
  ],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: []
  }
});
