// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "ipo",
  name: "IPOs",
  category: "Supply Chain",
  description: "Internal purchase orders, numbering and purchasing progress.",
  status: "implemented",
  core: false,
  dependsOn: [
    "procurement",
    "material_demand"
  ],
  siteScoped: true,
  apiPrefixes: [
    "/ipos"
  ],
  permissionPrefixes: [
    "ipo."
  ],
  navigation: [
    {
      label: "IPOs",
      path: "/ipos"
    }
  ],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: [
      "IPO"
    ]
  },
  outstandingWork: {
    label: "IPOs not yet fully purchased",
    sql: "SELECT count(*)::int AS n FROM ipos WHERE status IN ('GENERATED','ACKNOWLEDGED','PURCHASING') AND ($1::uuid IS NULL OR site_id = $1)"
  }
});
