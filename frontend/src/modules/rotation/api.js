import { apiClient } from "../../core/api/client.js";
import { buildQuery } from "../../core/api/query.js";

// Every rotation call in one place. The server enforces permissions, site
// scope and module state; nothing here is a security check.
export const rotationApi = {
  mine: () => apiClient.get("/me/rotation"),
  myLedger: () => apiClient.get("/me/rotation/ledger"),
  employee: (id) => apiClient.get(`/employees/${id}/rotation`),
  ledger: (id) => apiClient.get(`/employees/${id}/rotation/ledger`),
  policies: () => apiClient.get("/rotation-policies"),
  createPolicy: (body) => apiClient.post("/rotation-policies", body),
  updatePolicy: (id, body) => apiClient.patch(`/rotation-policies/${id}`, body),
  thresholdHistory: (id) => apiClient.get(`/rotation-policies/${id}/threshold-history`),
  addVersion: (id, body) => apiClient.post(`/rotation-policies/${id}/versions`, body),
  simulate: (body) => apiClient.post("/rotation-policies/simulate", body),
  balances: (params) => apiClient.get(`/rotation/balances${buildQuery(params)}`),
  enroll: (id, body) => apiClient.post(`/employees/${id}/rotation/enrollment`, body),
  confirmOpening: (id, body) => apiClient.post(`/employees/${id}/rotation/opening-balance`, body),
  adjust: (id, body) => apiClient.post(`/employees/${id}/rotation/adjust`, body),
  bulkAdjust: (body) => apiClient.post("/rotation/adjustments/bulk", body),
  runAccrual: (id) => apiClient.post(`/employees/${id}/rotation/accrual/run`, {}),
  resolve: (lotId, note) => apiClient.post(`/rotation/lots/${lotId}/resolve`, { note }),
  openingTemplate: () => apiClient.getBlob("/rotation/opening-balances/template"),
  importOpening: (file, mode) => {
    const form = new FormData();
    form.append("file", file);
    return apiClient.post(`/rotation/opening-balances/import${buildQuery({ mode })}`, form);
  },
  reports: () => apiClient.get("/rotation/reports"),
  report: (key, params) => apiClient.getBlob(`/rotation/reports/${key}${buildQuery(params)}`),
};

export const CATEGORY_LABEL = { PRESENT: "Present", HALF_DAY: "Half day", PUBLIC_HOLIDAY: "Public holiday", LEAVE: "Approved leave", OFF_DUTY: "Off duty", ROTATION: "On rotation", ABSENT: "Absent", OTHER: "Other" };

export function days(n) {
  if (n === null || n === undefined) return "—";
  const v = Number(n);
  return `${Number.isInteger(v) ? v : Math.round(v * 100) / 100} ${Math.abs(v) === 1 ? "day" : "days"}`;
}

// The employee-facing explanation of how a policy works.
export function explain(v) {
  if (!v) return null;
  const counted = Object.entries(v.categoryCredits).filter(([, n]) => n > 0)
    .map(([k, n]) => (n === 1 ? CATEGORY_LABEL[k] : `${CATEGORY_LABEL[k]} (${n} day)`));
  const expiry = v.expiryMonths ? `Each earned entitlement can be used for ${v.expiryMonths} months from the day it's earned` : "Earned rotation days don't expire";
  return `Every ${days(v.requiredDays)} of finalized attendance counted as ${counted.join(", ") || "nothing yet"} earns ${days(v.earnedDays)} of rotation. ${expiry}; unused days carry forward and add up${v.maxBalanceDays ? `, up to ${days(v.maxBalanceDays)}` : ""}.`;
}

export const ROTATION_ADMIN_PERMISSIONS = ["rotation.manage", "rotation.view", "rotation.assign", "rotation.opening_balance.manage", "rotation.adjust", "rotation.export"];
