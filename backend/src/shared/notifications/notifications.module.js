// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Lifecycle state lives in module_states; everything else is declared here.
export default Object.freeze({
  id: "notifications",
  name: "Notifications",
  category: "Platform",
  description: "In-app notification feed and the durable delivery outbox used by business modules.",
  status: "implemented",
  core: true,
  dependsOn: [],
  siteScoped: false,
  apiPrefixes: [
    "/notifications"
  ],
  permissionPrefixes: [],
  navigation: [],
  configuration: [],
  reports: [],
  notifications: {
    entityTypes: []
  },
  dashboard: [
    { id: "notifications.recent", title: "Recent notifications", scopes: ["self"], optional: true },
  ],
});
