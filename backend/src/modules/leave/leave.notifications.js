// Notification event definitions for leave AND rotation requests. Never
// reasons, messages or attachments: category and dates only.
const span = (p) => [p.leaveType ?? (p.kind === "ROTATION" ? "Rotation" : null), p.startDate && `${p.startDate}${p.endDate && p.endDate !== p.startDate ? ` – ${p.endDate}` : ""}`].filter(Boolean).join(", ") || null;
const mine = () => "/workforce/me?tab=Leave";
const review = () => "/workforce/leave-review";
// Notices to reviewers about someone else's request: full detail only while the reader can still review.
const REVIEWERS = ["leave.review", "leave.review_department", "leave.approve", "leave.review_transferred"];
export const events = [
  { type: "LEAVE_REQUEST_SUBMITTED", module: "leave", category: "LEAVE", title: "New leave request to review", describe: span, link: review, access: REVIEWERS },
  { type: "ROTATION_REQUEST_SUBMITTED", module: "leave", category: "ROTATION", title: "New rotation request to review", describe: span, link: review, access: REVIEWERS },
  { type: "LEAVE_APPROVED", module: "leave", category: "LEAVE", title: "Your request was approved", describe: span, link: mine },
  { type: "LEAVE_REJECTED", module: "leave", category: "LEAVE", title: "Your request wasn't approved", describe: span, link: mine },
  { type: "LEAVE_INFO_REQUESTED", module: "leave", category: "LEAVE", title: "A question about your request", describe: span, link: mine, mandatory: true, priority: "HIGH" },
  { type: "LEAVE_EMPLOYEE_RESPONDED", module: "leave", category: "LEAVE", title: "An employee answered your question", describe: span, link: review, mandatory: true, access: REVIEWERS },
  { type: "LEAVE_REQUEST_TRANSFERRED", module: "leave", category: "LEAVE", title: "A request was transferred to you", describe: span, link: review, mandatory: true, priority: "HIGH", access: REVIEWERS },
  { type: "LEAVE_REQUEST_RETURNED", module: "leave", category: "LEAVE", title: "A request was returned to HR", describe: span, link: review, access: REVIEWERS },
  { type: "LEAVE_CANCELLATION_REQUESTED", module: "leave", category: "LEAVE", title: "Cancellation requested", describe: span, link: review, access: REVIEWERS },
  { type: "LEAVE_CANCELLATION_DECIDED", module: "leave", category: "LEAVE", title: "Your cancellation request was decided", describe: span, link: mine },
  { type: "LEAVE_MESSAGE", module: "leave", category: "LEAVE", title: "New message about your request", describe: span, link: mine },
  { type: "LEAVE_ENTITLEMENT_ALLOCATED", module: "leave", category: "LEAVE", title: "Leave entitlement added", describe: (p) => (p.days ? `${p.days} day(s)` : null), link: mine },
  { type: "LEAVE_UPCOMING", module: "leave", category: "LEAVE", title: "Your leave starts soon", describe: span, link: mine },
  { type: "ROTATION_UPCOMING", module: "leave", category: "ROTATION", title: "Your rotation starts soon", describe: span, link: mine },
  { type: "EMPLOYEE_EXPECTED_RETURN", module: "leave", category: "LEAVE", title: "An employee is due back", describe: (p) => (p.returnOn ? `Due back ${p.returnOn}` : null), link: () => "/workforce/calendar", access: REVIEWERS },
  { type: "ENTITLEMENT_EXPIRING", module: "leave", category: (row) => (row.entity_type === "ROTATION_ENTITLEMENT" ? "ROTATION" : "LEAVE"), title: "Some of your days expire soon",
    describe: (p) => (p.expiresOn ? `${p.days ?? ""} day(s) expire on ${p.expiresOn}`.trim() : null), link: (row) => (row.entity_type === "ROTATION_ENTITLEMENT" ? "/workforce/me?tab=Rotation" : mine()) },
  { type: "ENTITLEMENT_ADJUSTED", module: "leave", category: (row) => (row.entity_type === "ROTATION_ENTITLEMENT" ? "ROTATION" : "LEAVE"), title: "Your balance was adjusted by HR",
    link: (row) => (row.entity_type === "ROTATION_ENTITLEMENT" ? "/workforce/me?tab=Rotation" : mine()) },
];
