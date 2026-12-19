import { apiClient } from "../api/client.js";

// Dashboard shell. The server decides which widgets a user gets; each widget
// then loads its own data from its module's authorized API.
export const dashboardApi = {
  get: () => apiClient.get("/dashboard"),
  attention: () => apiClient.get("/dashboard/attention"),
  savePreferences: (body) => apiClient.put("/dashboard/preferences", body),
  settings: () => apiClient.get("/dashboard/settings"),
  saveSettings: (body) => apiClient.put("/dashboard/settings", body),
};
