// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md, docs/v2/ENTITLEMENTS.md).
// Depends only on Workforce. Attendance is consumed through its documented
// read model when available; while it isn't, accrual pauses (events stay
// pending) and earned entitlement is untouched — no hard dependency.
export default Object.freeze({
  id: "rotation",
  name: "Rotation",
  category: "Workforce",
  description: "Rotation policies, attendance-based rotation entitlement, opening balances, adjustments and rotation reports.",
  status: "implemented",
  core: false,
  dependsOn: ["workforce"],
  siteScoped: true,
  apiPrefixes: ["/rotation-policies", "/employees/:id/rotation", "/me/rotation", "/rotation"],
  permissionPrefixes: ["rotation."],
  navigation: [{ label: "Rotation", path: "/workforce/rotation" }],
  configuration: ["rotation-policies"],
  reports: [
    { id: "rotation.balances", name: "Rotation balances" },
    { id: "rotation.accrual", name: "Rotation accrual history" },
    { id: "rotation.consumption", name: "Rotation consumption history" },
    { id: "rotation.expiring", name: "Upcoming rotation expiry" },
    { id: "rotation.expired", name: "Expired rotation entitlements" },
    { id: "rotation.opening", name: "Rotation opening balances and adjustments" },
    { id: "rotation.employee", name: "Employee rotation entitlement history" },
  ],
  notifications: {
    entityTypes: ["ROTATION_ENTITLEMENT"],
    events: ["ROTATION_ENTITLEMENT_EARNED", "ENTITLEMENT_EXPIRING", "ENTITLEMENT_ADJUSTED"],
  },
  // Phase 6 Action Center registration (not rendered yet).
  actions: [{ id: "rotation.reconciliation", label: "Rotation balances needing reconciliation", permission: "rotation.adjust" }],
  dashboard: [
    { id: "rotation.my-rotation", title: "My rotation", permissions: ["rotation.self.view"], requiresEmployee: true, scopes: ["self"],
      drillDown: "/workforce/me?tab=Rotation" },
  ],
});
