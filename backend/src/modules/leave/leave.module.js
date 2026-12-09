// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md, docs/v2/ENTITLEMENTS.md).
// Owns leave categories and the leave AND rotation request workflow. Rotation
// requests are charged through the shared ledger and need Rotation enabled;
// leave requests don't. Attendance is read when available.
export default Object.freeze({
  id: "leave",
  name: "Leave",
  category: "Workforce",
  description: "Leave categories and rules, entitlement allocation, leave and rotation requests, HR and Upper Management review, and leave reports.",
  status: "implemented",
  core: false,
  dependsOn: ["workforce"],
  siteScoped: true,
  apiPrefixes: ["/leave-types", "/employees/:id/leave", "/me/leave", "/leave"],
  permissionPrefixes: ["leave."],
  navigation: [
    { label: "Leave Review", path: "/workforce/leave-review" },
    { label: "Leave Settings", path: "/workforce/leave-admin" },
  ],
  configuration: ["leave-types"],
  reports: [
    { id: "leave.requests", name: "Leave and rotation requests" },
    { id: "leave.decisions", name: "Leave approval history" },
    { id: "leave.balances", name: "Leave balances by category" },
    { id: "leave.allocation", name: "Leave entitlement allocation" },
    { id: "leave.consumption", name: "Leave consumption" },
    { id: "leave.upcoming", name: "Upcoming approved leave and rotation" },
    { id: "leave.opening", name: "Leave opening balances and adjustments" },
    { id: "leave.employee", name: "Employee leave history" },
  ],
  notifications: {
    entityTypes: ["LEAVE_REQUEST", "LEAVE_ENTITLEMENT"],
    events: [
      "LEAVE_REQUEST_SUBMITTED", "ROTATION_REQUEST_SUBMITTED", "LEAVE_APPROVED", "LEAVE_REJECTED", "LEAVE_INFO_REQUESTED",
      "LEAVE_EMPLOYEE_RESPONDED", "LEAVE_REQUEST_TRANSFERRED", "LEAVE_REQUEST_RETURNED", "LEAVE_CANCELLATION_REQUESTED",
      "LEAVE_CANCELLATION_DECIDED", "LEAVE_MESSAGE", "LEAVE_ENTITLEMENT_ALLOCATED", "ENTITLEMENT_EXPIRING", "ENTITLEMENT_ADJUSTED",
      "LEAVE_UPCOMING", "ROTATION_UPCOMING", "EMPLOYEE_EXPECTED_RETURN",
    ],
  },
  // Phase 6 Action Center registration (not rendered yet).
  actions: [
    { id: "leave.review-queue", label: "Leave and rotation requests awaiting review", permission: "leave.review" },
    { id: "leave.transferred", label: "Requests transferred to you", permission: "leave.review_transferred" },
    { id: "leave.respond", label: "Questions waiting for your answer", permission: "leave.self.respond" },
  ],
  outstandingWork: {
    label: "leave or rotation requests awaiting a decision",
    sql: "SELECT count(*)::int AS n FROM leave_requests lr JOIN employees e ON e.id = lr.employee_id WHERE lr.status IN ('SUBMITTED','INFO_REQUESTED','CANCELLATION_REQUESTED') AND ($1::uuid IS NULL OR e.primary_site_id = $1)",
  },
});
