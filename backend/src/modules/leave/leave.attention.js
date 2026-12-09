import pool from "../../config/database.js";
import { queue } from "./leave-requests.service.js";

// Attention counters (shared/dashboard/attention.js), using the review queue
// itself so the count always matches what the reviewer can open.
export const counters = [
  { id: "leave.review-queue", module: "leave", label: "Leave and rotation requests awaiting HR", to: "/workforce/leave-review",
    permissions: ["leave.review", "leave.review_department", "leave.approve"],
    count: async (actor) => (await queue(actor, { status: "SUBMITTED", stage: "HR" })).filter((r) => !r.own).length
      + (await queue(actor, { status: "CANCELLATION_REQUESTED" })).filter((r) => !r.own).length },
  { id: "leave.transferred", module: "leave", label: "Requests transferred to you", to: "/workforce/leave-review",
    permissions: ["leave.review_transferred"], count: async (actor) => (await queue(actor, { status: "SUBMITTED", stage: "MINE" })).length },
  { id: "leave.respond", module: "leave", label: "Questions waiting for your answer", to: "/workforce/me?tab=Leave",
    permissions: ["leave.self.respond"], requiresEmployee: true,
    count: async (actor) => (await pool.query("SELECT count(*)::int AS n FROM leave_requests WHERE employee_id = $1 AND status = 'INFO_REQUESTED'", [actor.employeeId])).rows[0].n },
];
