// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// The Reports & Exports Center only discovers and orchestrates reports;
// each business module owns its report providers, data and authorization.
// Disabling the center leaves every module's own export endpoints working.
export default Object.freeze({
  id: "report_center",
  name: "Reports & Exports",
  category: "Platform",
  description: "One place to find, configure and download the reports each module provides, combine them, and see your export history.",
  status: "implemented",
  core: false,
  dependsOn: [],
  siteScoped: false,
  apiPrefixes: ["/report-center"],
  permissionPrefixes: ["report_center."],
  navigation: [{ path: "/reports", label: "Reports & Exports" }],
  configuration: [],
  notifications: { entityTypes: [] },
});
