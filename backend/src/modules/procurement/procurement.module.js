// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "procurement",
  name: "Procurement",
  category: "Supply Chain",
  description: "Estimated pricing, price visibility and procurement history exports.",
  status: "implemented",
  core: false,
  dependsOn: [
    "material_demand"
  ],
  siteScoped: true,
  apiPrefixes: [
    "/procurement/pricing",
    "/reports/procurement"
  ],
  permissionPrefixes: [
    "procurement."
  ],
  navigation: [
    {
      label: "Procurement",
      path: "/procurement/pricing"
    },
    {
      label: "Procurement History",
      path: "/procurement/history"
    }
  ],
  configuration: [],
  reports: [
    {
      id: "procurement.history",
      name: "Procurement history Excel export"
    }
  ],
  notifications: {
    entityTypes: []
  },
  outstandingWork: {
    label: "demands waiting for pricing or repricing",
    sql: "SELECT count(*)::int AS n FROM material_demands WHERE status IN ('READY_FOR_PRICING','PRICING_REVISION_REQUIRED') AND ($1::uuid IS NULL OR site_id = $1)"
  },
  dashboard: [
    { id: "procurement.shortcuts", title: "Procurement", permissions: ["procurement.pricing", "procurement.purchase", "procurement.view_prices"], scopes: ["company"], optional: true,
      drillDown: "/procurement/pricing", quickActions: [{ label: "Pricing", to: "/procurement/pricing", permissions: ["procurement.pricing"] }, { label: "Procurement history", to: "/procurement/history", permissions: ["procurement.view_prices"] }] },
  ],
});
