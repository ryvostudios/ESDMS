import pool from "../../config/database.js";
import { queue } from "./leave-requests.service.js";

// Action providers (shared/actions/registry.js). Built on the review queue,
// so an item exists exactly while Leave says the request is waiting.
const item = (r, extra) => ({
  id: `leave:${r.id}`, title: `${r.full_legal_name} · ${r.kind === "ROTATION" ? "Rotation" : r.leave_type_name}`,
  summary: `${r.start_date} – ${r.end_date} · ${r.durationDays} day(s)`, createdAt: r.created_at, site: r.site_name, department: r.department_name,
  category: r.kind === "ROTATION" ? "Rotation requests" : "Leave requests", to: "/workforce/leave-review", ...extra,
});
export const providers = [
  { id: "leave.review-queue", module: "leave", label: "Leave and rotation requests awaiting HR", permissions: ["leave.review", "leave.review_department", "leave.approve"],
    list: async (actor) => [
      ...(await queue(actor, { status: "SUBMITTED", stage: "HR" })).filter((r) => !r.own).map((r) => item(r, { status: "Awaiting HR review" })),
      ...(await queue(actor, { status: "CANCELLATION_REQUESTED" })).filter((r) => !r.own).map((r) => item(r, { status: "Cancellation requested" })),
    ] },
  { id: "leave.transferred", module: "leave", label: "Requests transferred to you", permissions: ["leave.review_transferred"],
    list: async (actor) => (await queue(actor, { status: "SUBMITTED", stage: "MINE" })).map((r) => item(r, { status: "Transferred to you", assignedToMe: true, priority: "HIGH" })) },
  { id: "leave.respond", module: "leave", label: "Questions waiting for your answer", permissions: ["leave.self.respond"], requiresEmployee: true,
    list: async (actor) => (await pool.query(
      `SELECT lr.id, lr.kind, lt.name AS leave_type_name, lr.start_date, lr.end_date, lr.updated_at FROM leave_requests lr LEFT JOIN leave_types lt ON lt.id = lr.leave_type_id
        WHERE lr.employee_id = $1 AND lr.status = 'INFO_REQUESTED' ORDER BY lr.updated_at LIMIT 50`, [actor.employeeId])).rows.map((r) => ({
      id: `leave-respond:${r.id}`, title: `Answer a question about your ${r.kind === "ROTATION" ? "rotation" : r.leave_type_name} request`,
      summary: `${r.start_date} – ${r.end_date}`, status: "Waiting for your answer", createdAt: r.updated_at, category: "My requests",
      assignedToMe: true, priority: "HIGH", to: "/workforce/me?tab=Leave" })) },
];
