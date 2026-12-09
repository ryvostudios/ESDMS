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
      label: "Gate Pass Dashboard",
      path: "/gate-pass-dashboard"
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
  },
  dashboard: [
    { id: "gate_pass.office", title: "Gate passes", permissions: ["gate_pass.view_own", "gate_pass.view_site"], scopes: ["site"], optional: true, drillDown: "/gate-pass-dashboard",
      quickActions: [{ label: "Gate pass dashboard", to: "/gate-pass-dashboard" }, { label: "New gate pass", to: "/gate-passes/new", permissions: ["gate_pass.create"] }, { label: "Approvals", to: "/approvals", permissions: ["gate_pass.approve"] }] },
    { id: "gate_pass.guard", priority: 10, title: "Gate desk", permissions: ["gate_pass.verify", "gate_pass.exit", "gate_pass.return"], scopes: ["site"], drillDown: "/guard",
      quickActions: [{ label: "Verify a gate pass", to: "/guard/verify", primary: true, permissions: ["gate_pass.verify"] }, { label: "Gate desk", to: "/guard" }] },
  ],
});
