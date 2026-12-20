import { apiClient } from "../../core/api/client.js";
import { buildQuery } from "../../core/api/query.js";

// Every leave call in one place. The server enforces permissions, scope,
// state transitions and module state; nothing here is a security check.
export const leaveApi = {
  types: () => apiClient.get("/leave-types"),
  createType: (body) => apiClient.post("/leave-types", body),
  updateType: (id, body) => apiClient.patch(`/leave-types/${id}`, body),
  addVersion: (id, body) => apiClient.post(`/leave-types/${id}/versions`, body),

  mine: () => apiClient.get("/me/leave"),
  myBalances: () => apiClient.get("/me/leave/balances"),
  preview: (body) => apiClient.post("/me/leave/preview", body),
  submit: (body, files = []) => {
    if (!files.length) return apiClient.post("/me/leave", body);
    const form = new FormData();
    form.append("data", JSON.stringify(body));
    for (const f of files) form.append("file", f);
    return apiClient.post("/me/leave", form);
  },
  withdraw: (id) => apiClient.post(`/me/leave/${id}/cancel`, {}),
  requestCancellation: (id, reason) => apiClient.post(`/me/leave/${id}/request-cancellation`, { reason }),
  respond: (id, message) => apiClient.post(`/me/leave/${id}/respond`, { message }),

  employeeBalances: (employeeId) => apiClient.get(`/employees/${employeeId}/leave/balances`),
  openingBalance: (employeeId, body) => apiClient.post(`/employees/${employeeId}/leave/opening-balance`, body),
  adjust: (employeeId, body) => apiClient.post(`/employees/${employeeId}/leave/adjust`, body),
  bulkAdjust: (body) => apiClient.post("/leave/adjustments/bulk", body),

  queue: (params) => apiClient.get(`/leave/queue${buildQuery(params)}`),
  detail: (id) => apiClient.get(`/leave/requests/${id}`),
  reviewers: (id, search) => apiClient.get(`/leave/requests/${id}/reviewers${buildQuery({ search })}`),
  requestInfo: (id, body) => apiClient.post(`/leave/requests/${id}/request-info`, body),
  message: (id, body) => apiClient.post(`/leave/requests/${id}/messages`, body),
  transfer: (id, body) => apiClient.post(`/leave/requests/${id}/transfer`, body),
  returnToHr: (id, body) => apiClient.post(`/leave/requests/${id}/return`, body),
  approve: (id, body) => apiClient.post(`/leave/requests/${id}/approve`, body),
  reject: (id, body) => apiClient.post(`/leave/requests/${id}/reject`, body),
  decideCancellation: (id, body) => apiClient.post(`/leave/requests/${id}/cancellation`, body),
  attach: (id, file, internal = false) => {
    const form = new FormData();
    if (internal) form.append("internal", "true");
    form.append("file", file);
    return apiClient.post(`/leave/requests/${id}/attachments`, form);
  },
  attachment: (id, attachmentId) => apiClient.getBlob(`/leave/requests/${id}/attachments/${attachmentId}`),

  allocationPreview: (body) => apiClient.post("/leave/allocations/preview", body),
  allocationApply: (body) => apiClient.post("/leave/allocations/apply", body),
  balances: (params) => apiClient.get(`/leave/balances${buildQuery(params)}`),
  settings: () => apiClient.get("/leave/settings"),
  saveSettings: (body) => apiClient.put("/leave/settings", body),
  openingTemplate: () => apiClient.getBlob("/leave/opening-balances/template"),
  importOpening: (file, mode) => {
    const form = new FormData();
    form.append("file", file);
    return apiClient.post(`/leave/opening-balances/import${buildQuery({ mode })}`, form);
  },
  reports: () => apiClient.get("/leave/reports"),
  report: (key, params) => apiClient.getBlob(`/leave/reports/${key}${buildQuery(params)}`),
};
