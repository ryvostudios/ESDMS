import { formatDate } from "../../shared/utilities/datetime.js";

// Plain-English labels for request states and events (never internal codes).

export const STATUS = {
  SUBMITTED: { label: "Awaiting review", tone: "info", help: "Your request is with HR for review." },
  INFO_REQUESTED: { label: "Needs your answer", tone: "warning", help: "A reviewer asked a question. Answer it to continue." },
  APPROVED: { label: "Approved", tone: "success", help: "Approved. The days are reserved for you." },
  REJECTED: { label: "Not approved", tone: "danger", help: "This request wasn't approved." },
  CANCELLATION_REQUESTED: { label: "Cancellation requested", tone: "warning", help: "You asked to cancel. HR will confirm." },
  CANCELLED: { label: "Cancelled", tone: "neutral", help: "Cancelled or withdrawn. Unused days were given back." },
};

export const statusOf = (r) => {
  if (r.status === "SUBMITTED" && r.review_stage === "UM") return { label: "With Upper Management", tone: "info", help: "HR passed your request to Upper Management for a decision." };
  if (r.status === "CANCELLED" && !r.decided_at) return { label: "Withdrawn", tone: "neutral", help: "You withdrew this request before a decision." };
  return STATUS[r.status] ?? { label: r.status, tone: "neutral", help: "" };
};

export const EVENT = {
  SUBMITTED: "Request submitted",
  CHANGE_SUBMITTED: "Change to an approved request submitted",
  TRANSFERRED: "Passed to Upper Management for review",
  RETURNED: "Returned to HR",
  APPROVED: "Approved",
  REJECTED: "Not approved",
  WITHDRAWN: "Withdrawn",
  CANCELLATION_REQUESTED: "Cancellation requested",
  CANCELLATION_APPROVED: "Cancellation confirmed",
  CANCELLATION_REJECTED: "Cancellation not approved — absence still approved",
  REPLACED_BY_CHANGE: "Replaced by an approved change",
  ATTACHMENT_ADDED: "Document attached",
};

export const KIND = { LEAVE: "Leave", ROTATION: "Rotation" };
export const categoryOf = (r) => (r.kind === "ROTATION" ? "Rotation" : r.leave_type_name ?? r.leaveTypeName ?? "Leave");

export function days(n) {
  if (n === null || n === undefined) return "—";
  const v = Number(n);
  return `${Number.isInteger(v) ? v : v.toFixed(v * 10 === Math.round(v * 10) ? 1 : 2)} ${Math.abs(v) === 1 ? "day" : "days"}`;
}

export const WEEKDAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"]];

export const LEAVE_ADMIN_PERMISSIONS = ["leave.manage", "leave.allocate", "leave.opening_balance.manage", "leave.adjust", "leave.export", "leave.view"];
export const REVIEW_PERMISSIONS = ["leave.review", "leave.review_department", "leave.approve", "leave.review_transferred"];

export function describeRules(v) {
  if (!v) return "Rules not configured: requests aren't deducted from any balance.";
  const parts = [v.metered ? `${days(v.annualAllowanceDays)} per ${v.allocationBasis === "ANNIVERSARY" ? "joining-anniversary year" : "calendar year"}` : "Not limited by a balance"];
  parts.push(v.dayCounting === "WORKING" ? `counts working days${v.weeklyOffDays.length ? ` (off: ${WEEKDAYS.filter(([n]) => v.weeklyOffDays.includes(n)).map(([, l]) => l).join(", ")})` : ""}${v.excludePublicHolidays ? ", skips public holidays" : ""}` : "counts calendar days");
  if (v.metered) parts.push(!v.carryForward ? "unused days lapse at the end of the year" : v.expiryMonths ? `unused days expire ${v.expiryMonths} months after allocation` : "unused days never expire");
  if (v.halfDayAllowed) parts.push("half days allowed");
  parts.push(v.paid ? "paid" : "unpaid");
  if (v.requiresReason) parts.push("reason required");
  if (v.requiresDocument) parts.push("supporting document required");
  return `${parts.join(" · ")}. In force from ${formatDate(v.effectiveFrom)}.`;
}

