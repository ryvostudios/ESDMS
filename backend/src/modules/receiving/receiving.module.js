// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "receiving",
  name: "Receiving",
  category: "Supply Chain",
  description: "Physical receipt of delivered material, fallback custody and department confirmation.",
  status: "implemented",
  core: false,
  dependsOn: [
    "delivery_challan"
  ],
  siteScoped: true,
  apiPrefixes: [
    "/receiving"
  ],
  permissionPrefixes: [
    "receiving."
  ],
  navigation: [
    {
      label: "Receiving",
      path: "/receiving"
    }
  ],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: [
      "MATERIAL_RECEIPT"
    ]
  },
  outstandingWork: {
    label: "receipts awaiting handover or confirmation",
    sql: "SELECT count(*)::int AS n FROM material_receipts WHERE status IN ('AWAITING_HANDOVER','PENDING_CONFIRMATION') AND ($1::uuid IS NULL OR site_id = $1)"
  },
  dashboard: [
    { id: "receiving.shortcuts", title: "Receiving", permissions: ["receiving.view", "receiving.receive"], scopes: ["site"], optional: true, drillDown: "/receiving",
      quickActions: [{ label: "Receiving", to: "/receiving", permissions: ["receiving.view"] }] },
  ],
});
