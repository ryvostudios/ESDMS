// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "material_demand",
  name: "Material Demands",
  category: "Supply Chain",
  description: "Department demand lists, initial review and final approval. Final approval generates the IPO, so this module needs the IPO module.",
  status: "implemented",
  core: false,
  dependsOn: [
    "material_catalog",
    "ipo"
  ],
  siteScoped: true,
  apiPrefixes: [
    "/demands"
  ],
  permissionPrefixes: [
    "demand."
  ],
  navigation: [
    {
      label: "Demands",
      path: "/demands"
    }
  ],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: [
      "MATERIAL_DEMAND"
    ]
  },
  outstandingWork: {
    label: "demands in review, pricing or awaiting final approval",
    sql: "SELECT count(*)::int AS n FROM material_demands WHERE status IN ('PENDING_INITIAL_REVIEW','READY_FOR_PRICING','PENDING_FINAL_APPROVAL','PRICING_REVISION_REQUIRED','READY_FOR_IPO') AND ($1::uuid IS NULL OR site_id = $1)"
  },
  dashboard: [
    { id: "material_demand.shortcuts", title: "Material demands", permissions: ["demand.view", "demand.create"], scopes: ["site"], optional: true, drillDown: "/demands",
      quickActions: [{ label: "New demand", to: "/demands/new", permissions: ["demand.create"] }, { label: "Demands", to: "/demands", permissions: ["demand.view"] }] },
  ],
});
