import { apiClient } from "./client.js";
import { buildQuery } from "./query.js";

// Notification center, preferences, push devices, Action Center and
// announcements. The server decides visibility; nothing here grants access.
export const listNotifications = (params) => apiClient.get(`/notifications${buildQuery(params)}`);
export const notificationsApi = {
  list: listNotifications,
  unreadCount: () => apiClient.get("/notifications/unread-count"),
  markRead: (id) => apiClient.post(`/notifications/${id}/read`),
  markAllRead: (category) => apiClient.post("/notifications/read-all", category ? { category } : {}),
  preferences: () => apiClient.get("/notifications/preferences"),
  savePreferences: (items) => apiClient.put("/notifications/preferences", { items }),
  pushConfig: () => apiClient.get("/notifications/push/config"),
  devices: () => apiClient.get("/notifications/push/devices"),
  subscribe: (body) => apiClient.post("/notifications/push/subscriptions", body),
  unsubscribe: (endpoint) => apiClient.post("/notifications/push/unsubscribe", { endpoint }),
  removeDevice: (id) => apiClient.del(`/notifications/push/devices/${id}`),
  admin: {
    health: () => apiClient.get("/notifications/admin/health"),
    catalog: () => apiClient.get("/notifications/admin/catalog"),
    failures: () => apiClient.get("/notifications/admin/failures"),
    retry: (id) => apiClient.post(`/notifications/admin/failures/${id}/retry`),
    voidDelivery: (id, reason) => apiClient.post(`/notifications/admin/failures/${id}/void`, { reason }),
    defaults: () => apiClient.get("/notifications/admin/defaults"),
    saveDefaults: (items) => apiClient.put("/notifications/admin/defaults", { items }),
    jobs: () => apiClient.get("/notifications/admin/jobs"),
    template: (type) => apiClient.get(`/notifications/admin/templates/${type}`),
    previewTemplate: (type, body) => apiClient.post(`/notifications/admin/templates/${type}/preview`, body),
    saveTemplate: (type, body) => apiClient.put(`/notifications/admin/templates/${type}`, body),
  },
};
export const actionsApi = {
  list: (params) => apiClient.get(`/actions${buildQuery(params)}`),
  summary: () => apiClient.get("/actions/summary"),
};
export const announcementsApi = {
  current: () => apiClient.get("/announcements"),
  manage: () => apiClient.get("/announcements/manage"),
  create: (body) => apiClient.post("/announcements", body),
  update: (id, body) => apiClient.patch(`/announcements/${id}`, body),
  publish: (id, revision) => apiClient.post(`/announcements/${id}/publish`, { revision }),
  archive: (id) => apiClient.post(`/announcements/${id}/archive`),
};
