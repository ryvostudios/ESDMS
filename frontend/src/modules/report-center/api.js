import { apiClient } from "../../core/api/client.js";
import { buildQuery } from "../../core/api/query.js";

// Reports & Exports Center. The server decides which reports a user may
// run and validates every filter; files are generated on request.
export const reportCenterApi = {
  catalog: () => apiClient.get("/report-center/catalog"),
  options: () => apiClient.get("/report-center/options"),
  employees: (search) => apiClient.get(`/report-center/options/employees${buildQuery({ search })}`),
  export: (body) => apiClient.postBlob("/report-center/exports", body),
  history: (all) => apiClient.get(`/report-center/exports${buildQuery({ all: all ? "true" : undefined })}`),
  rerun: (id) => apiClient.postBlob(`/report-center/exports/${id}/rerun`),
  saved: () => apiClient.get("/report-center/saved"),
  save: (body) => apiClient.post("/report-center/saved", body),
  archiveSaved: (id) => apiClient.post(`/report-center/saved/${id}/archive`),
  runSaved: (id) => apiClient.postBlob(`/report-center/saved/${id}/run`),
};
