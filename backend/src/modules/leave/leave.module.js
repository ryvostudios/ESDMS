// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "leave",
  name: "Leave",
  category: "Workforce",
  description: "Leave types, employee leave requests and approvals.",
  status: "implemented",
  core: false,
  dependsOn: [
    "workforce"
  ],
  siteScoped: true,
  apiPrefixes: [
    "/leave-types",
    "/employees/:id/leave",
    "/me/leave",
    "/leave"
  ],
  permissionPrefixes: [
    "leave."
  ],
  navigation: [],
  configuration: [
    "workforce"
  ],
  reports: [],
  notifications: {
    entityTypes: [
      "LEAVE_REQUEST"
    ]
  },
  outstandingWork: {
    label: "leave requests awaiting a decision",
    sql: "SELECT count(*)::int AS n FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.status = 'SUBMITTED' AND ($1::uuid IS NULL OR e.primary_site_id = $1)"
  }
});
