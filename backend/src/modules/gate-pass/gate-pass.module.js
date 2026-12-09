// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "gate_pass",
  name: "Gate Pass",
  category: "Operations",
  description: "Vehicle and driver movement requests, approvals, guard exit/return verification, PDFs and QR codes.",
  status: "implemented",
  core: false,
  dependsOn: [
    "fleet"
  ],
  siteScoped: true,
  apiPrefixes: [
    "/gate-passes"
  ],
  permissionPrefixes: [
    "gate_pass."
  ],
  navigation: [
    {
      label: "Gate Passes",
      path: "/gate-passes"
    },
    {
      label: "Gate Approvals",
      path: "/approvals"
    },
    {
      label: "Gate",
      path: "/guard"
    }
  ],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: [
      "GATE_PASS"
    ]
  },
  outstandingWork: {
    label: "gate passes awaiting approval or with a vehicle outside",
    sql: "SELECT count(*)::int AS n FROM gate_passes WHERE status IN ('PENDING_APPROVAL','APPROVED','VEHICLE_OUTSIDE') AND ($1::uuid IS NULL OR site_id = $1)"
  }
});
