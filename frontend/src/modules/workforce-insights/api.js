import { apiClient } from "../../core/api/client.js";
import { buildQuery } from "../../core/api/query.js";

// Workforce Insights calls. The server enforces permission, site scope,
// module availability and filter validation.
export const insightsApi = {
  filters: () => apiClient.get("/workforce-insights/filters"),
  overview: (params) => apiClient.get(`/workforce-insights/overview${buildQuery(params)}`),
  people: (params) => apiClient.get(`/workforce-insights/overview/people${buildQuery(params)}`),
  calendar: (params) => apiClient.get(`/workforce-insights/calendar${buildQuery(params)}`),
  setup: (params) => apiClient.get(`/workforce-insights/setup${buildQuery(params)}`),
  thresholds: (params) => apiClient.get(`/workforce-insights/staffing${buildQuery(params)}`),
  setThreshold: (body) => apiClient.put("/workforce-insights/staffing", body),
  report: (key, params) => apiClient.getBlob(`/workforce-insights/reports/${key}${buildQuery(params)}`),
};

export const BUCKET_LABEL = {
  present: "Present", absent: "Absent", on_leave: "On leave", on_rotation: "On rotation", off_duty: "Off duty / holiday", other: "Other status",
  planned_leave: "Approved leave (planned)", planned_rotation: "Approved rotation (planned)", unmarked: "Not marked yet", not_enrolled: "Not in attendance", unknown: "Attendance unavailable",
};
export const BUCKETS = Object.keys(BUCKET_LABEL);
export const INSIGHT_PERMISSIONS = ["workforce_insights.overview", "workforce_insights.calendar", "workforce_insights.setup"];
