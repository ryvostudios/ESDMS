// Notification event definitions (shared/notifications/registry.js). Titles
// are generic and safe for lock screens; summaries use dates only.
const on = (p) => (p.date ? `For ${p.date}` : null);
// Full detail only while the reader can still review corrections.
const REVIEWERS = ["attendance.corrections.review"];
export const events = [
  { type: "ATTENDANCE_CORRECTION_REQUESTED", module: "attendance", category: "ATTENDANCE", title: "Attendance correction to review", describe: on, link: () => "/attendance/corrections", access: REVIEWERS },
  { type: "ATTENDANCE_CORRECTION_APPROVED", module: "attendance", category: "ATTENDANCE", title: "Your attendance correction was approved", describe: on, link: () => "/attendance/me" },
  { type: "ATTENDANCE_CORRECTION_REJECTED", module: "attendance", category: "ATTENDANCE", title: "Your attendance correction wasn't approved", describe: on, link: () => "/attendance/me" },
  { type: "ATTENDANCE_AMENDED", module: "attendance", category: "ATTENDANCE", title: "Finalized attendance was amended", describe: on, link: () => "/attendance/me" },
  { type: "ATTENDANCE_FINALIZED", module: "attendance", category: "ATTENDANCE", title: "Daily attendance finalized", describe: on, link: () => "/attendance/overview" },
  { type: "ATTENDANCE_SUBMISSION_MISSING", module: "attendance", category: "ATTENDANCE", title: "An attendance sheet hasn't been finalized", describe: on, link: (row) => (/^\d{4}-\d{2}-\d{2}$/.test(row.payload?.date ?? "") ? `/attendance?date=${row.payload.date}` : "/attendance"), priority: "HIGH" },
];
