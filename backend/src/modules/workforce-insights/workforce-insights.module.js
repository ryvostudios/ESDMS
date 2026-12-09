// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md, docs/v2/DASHBOARDS.md).
// An aggregation layer: it owns no employee, attendance, leave or rotation
// records. It reads Workforce (hard dependency) and Attendance, Leave and
// Rotation through their documented read models when they're available.
export default Object.freeze({
  id: "workforce_insights",
  name: "Workforce Insights",
  category: "Workforce",
  description: "Combined workforce overview, availability calendar, staffing thresholds, setup exceptions and workforce summary reports.",
  status: "implemented",
  core: false,
  dependsOn: ["workforce"],
  siteScoped: true,
  apiPrefixes: ["/workforce-insights"],
  permissionPrefixes: ["workforce_insights."],
  navigation: [
    { label: "Workforce Overview", path: "/workforce/overview" },
    { label: "Workforce Calendar", path: "/workforce/calendar" },
    { label: "Workforce Setup", path: "/workforce/setup" },
  ],
  configuration: ["staffing-thresholds"],
  reports: [
    { id: "workforce_insights.summary", name: "Workforce summary (status by employee)" },
    { id: "workforce_insights.departments", name: "Department availability" },
  ],
  notifications: { entityTypes: [] },
  dashboard: [
    { id: "workforce_insights.summary", priority: 20, title: "Workforce today", permissions: ["workforce_insights.overview"], scopes: ["site", "company"], optional: true,
      drillDown: "/workforce/overview", quickActions: [{ label: "Workforce overview", to: "/workforce/overview" }] },
    { id: "workforce_insights.setup", title: "Workforce setup", permissions: ["workforce_insights.setup"], scopes: ["site", "company"], optional: true,
      drillDown: "/workforce/setup" },
    { id: "workforce_insights.calendar", title: "Who's away", permissions: ["workforce_insights.calendar"], scopes: ["site", "company"], optional: true,
      drillDown: "/workforce/calendar", quickActions: [{ label: "Workforce calendar", to: "/workforce/calendar" }] },
  ],
  actions: [{ id: "workforce_insights.setup", label: "Employees with incomplete workforce setup", permission: "workforce_insights.setup" }],
});
