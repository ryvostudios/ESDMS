import { apiClient } from "../../core/api/client.js";
import { buildQuery } from "../../core/api/query.js";

// Every attendance call in one place. The server enforces permissions,
// site/department scope and module state; nothing here is a security check.
export const attendanceApi = {
  sites: () => apiClient.get("/attendance/sites"),
  sheet: (siteId, date) => apiClient.get(`/attendance/sheet${buildQuery({ siteId, date })}`),
  saveSheet: (body) => apiClient.put("/attendance/sheet", body),
  finalize: (body) => apiClient.post("/attendance/sheet/finalize", body),
  overview: (siteId, date, month) => apiClient.get(`/attendance/overview${buildQuery({ siteId, date, month })}`),
  me: (month) => apiClient.get(`/attendance/me${buildQuery({ month })}`),
  requestCorrection: (body) => apiClient.post("/attendance/me/corrections", body),
  withdrawCorrection: (id) => apiClient.post(`/attendance/me/corrections/${id}/withdraw`, {}),
  corrections: (status, siteId) => apiClient.get(`/attendance/corrections${buildQuery({ status, siteId })}`),
  decide: (id, body) => apiClient.post(`/attendance/corrections/${id}/decide`, body),
  amend: (recordId, body) => apiClient.post(`/attendance/records/${recordId}/amend`, body),
  history: (recordId) => apiClient.get(`/attendance/records/${recordId}/history`),
  statuses: () => apiClient.get("/attendance/statuses"),
  createStatus: (body) => apiClient.post("/attendance/statuses", body),
  updateStatus: (id, body) => apiClient.put(`/attendance/statuses/${id}`, body),
  policy: (siteId) => apiClient.get(`/attendance/policy${buildQuery({ siteId })}`),
  updatePolicy: (body) => apiClient.put("/attendance/policy", body),
  holidays: (year) => apiClient.get(`/attendance/holidays${buildQuery({ year })}`),
  addHoliday: (body) => apiClient.post("/attendance/holidays", body),
  removeHoliday: (id) => apiClient.del(`/attendance/holidays/${id}`),
  eligibility: (siteId) => apiClient.get(`/attendance/eligibility${buildQuery({ siteId })}`),
  enroll: (body) => apiClient.post("/attendance/eligibility/enroll", body),
  endEligibility: (body) => apiClient.post("/attendance/eligibility/end", body),
  report: (key, params) => apiClient.getBlob(`/attendance/reports/${key}${buildQuery(params)}`),
};
