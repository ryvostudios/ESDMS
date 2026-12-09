// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "delivery_challan",
  name: "Delivery Challans",
  category: "Supply Chain",
  description: "Delivery challans issued against IPOs.",
  status: "implemented",
  core: false,
  dependsOn: [
    "ipo"
  ],
  siteScoped: true,
  apiPrefixes: [
    "/delivery-challans"
  ],
  permissionPrefixes: [
    "dc."
  ],
  navigation: [
    {
      label: "Delivery Challans",
      path: "/delivery-challans"
    }
  ],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: [
      "DELIVERY_CHALLAN"
    ]
  },
  outstandingWork: {
    label: "finalized delivery challans not yet fully received",
    sql: "SELECT count(*)::int AS n FROM delivery_challans WHERE status IN ('FINALIZED','RECEIVING') AND ($1::uuid IS NULL OR site_id = $1)"
  }
});
