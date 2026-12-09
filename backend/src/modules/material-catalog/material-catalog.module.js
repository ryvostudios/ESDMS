// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "material_catalog",
  name: "Material Catalog",
  category: "Supply Chain",
  description: "Company items, units of measure and department material catalogs.",
  status: "implemented",
  core: false,
  dependsOn: [],
  siteScoped: true,
  apiPrefixes: [
    "/material-catalog"
  ],
  permissionPrefixes: [
    "material_catalog."
  ],
  navigation: [
    {
      label: "Material Catalog",
      path: "/material-catalog"
    }
  ],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: []
  }
});
