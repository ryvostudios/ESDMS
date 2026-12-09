// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "workforce",
  name: "Workforce",
  category: "Workforce",
  description: "Employee records, profiles, documents, contracts, compensation, business history, imports and workforce reports.",
  status: "implemented",
  core: false,
  dependsOn: [],
  siteScoped: true,
  apiPrefixes: [
    "/employees",
    "/employment-types",
    "/workforce-config",
    "/documents",
    "/me/profile",
    "/me/documents",
    "/me/compensation",
    "/me/contracts",
    "/me/history",
    "/reports/workforce"
  ],
  permissionPrefixes: [
    "employees.",
    "employee_documents.",
    "compensation.",
    "contract.",
    "business_history.",
    "employment_types.",
    "profile.",
    "workforce."
  ],
  navigation: [
    {
      label: "My Workforce",
      path: "/workforce/me"
    },
    {
      label: "Workforce",
      path: "/workforce"
    },
    {
      label: "Employees",
      path: "/workforce/employees"
    },
    {
      label: "Workforce Ops",
      path: "/workforce/operations"
    },
    {
      label: "Reports",
      path: "/workforce/reports"
    }
  ],
  configuration: [
    "workforce"
  ],
  reports: [
    {
      id: "workforce.catalog",
      name: "Workforce XLSX report catalog"
    },
    {
      id: "workforce.documents_zip",
      name: "Employee documents ZIP export"
    }
  ],
  notifications: {
    entityTypes: [
      "EMPLOYEE_CONTRACT",
      "EMPLOYEE_DOCUMENT_REQUEST"
    ]
  },
  dashboard: [
    { id: "workforce.my-records", title: "My records", requiresEmployee: true, scopes: ["self"], optional: true, drillDown: "/workforce/me",
      quickActions: [{ label: "My Workforce", to: "/workforce/me" }] },
    { id: "workforce.employees", title: "Employees", permissions: ["employees.view"], scopes: ["site", "company"], optional: true, drillDown: "/workforce/employees",
      quickActions: [{ label: "Employees", to: "/workforce/employees", permissions: ["employees.view"] }, { label: "Add employee", to: "/workforce/employees/new", permissions: ["employees.create"] }] },
  ],
});
