// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md, docs/v2/ATTENDANCE.md).
// Depends only on Workforce (who works where, and when). Leave is read when
// it is available and simply omitted when it isn't: no hard dependency.
export default Object.freeze({
  id: "attendance",
  name: "Attendance",
  category: "Workforce",
  description: "On-site daily attendance for enrolled employees: daily sheets, finalization, corrections, calendars, overview and Excel reports.",
  status: "implemented",
  core: false,
  dependsOn: ["workforce"],
  siteScoped: true,
  apiPrefixes: ["/attendance"],
  permissionPrefixes: ["attendance."],
  navigation: [
    { label: "Attendance", path: "/attendance" },
    { label: "My Attendance", path: "/attendance/me" },
  ],
  configuration: ["attendance-settings"],
  reports: [
    { id: "attendance.daily", name: "Daily attendance" },
    { id: "attendance.monthly-register", name: "Monthly attendance register" },
    { id: "attendance.annual-summary", name: "Annual attendance summary" },
    { id: "attendance.employee", name: "Employee attendance" },
    { id: "attendance.department", name: "Department attendance" },
    { id: "attendance.corrections", name: "Attendance correction history" },
    { id: "attendance.missing", name: "Missing attendance submissions" },
  ],
  notifications: { entityTypes: ["ATTENDANCE_SESSION", "ATTENDANCE_CORRECTION"] },
  outstandingWork: {
    label: "draft attendance sheets or pending correction requests",
    sql: `SELECT ((SELECT count(*) FROM attendance_sessions WHERE status = 'DRAFT' AND ($1::uuid IS NULL OR site_id = $1))
                + (SELECT count(*) FROM attendance_correction_requests c JOIN attendance_records r ON r.id = c.record_id
                    WHERE c.status = 'PENDING' AND ($1::uuid IS NULL OR r.site_id = $1)))::int AS n`,
  },
  dashboard: [
    { id: "attendance.sheet-today", priority: 10, title: "Today's attendance sheet", permissions: ["attendance.mark", "attendance.finalize"], scopes: ["site"],
      drillDown: "/attendance", quickActions: [{ label: "Take attendance", to: "/attendance", primary: true, permissions: ["attendance.mark"] }] },
    { id: "attendance.my-day", title: "My attendance", permissions: ["attendance.self.view"], requiresEmployee: true, scopes: ["self"], optional: true,
      drillDown: "/attendance/me", quickActions: [{ label: "View my attendance", to: "/attendance/me" }] },
  ],
});
