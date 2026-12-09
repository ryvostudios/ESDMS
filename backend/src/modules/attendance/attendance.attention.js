import pool from "../../config/database.js";
import { today } from "./attendance.policy.js";
import { hasCompanyWideAttendance } from "./attendance.authorization.js";
import { pendingCorrections } from "./attendance.read-model.js";
import { roster } from "./attendance-sheet.service.js";

// Attention counters (shared/dashboard/attention.js; Phase 6 Action Center).
export const counters = [
  { id: "attendance.corrections", module: "attendance", label: "Attendance corrections awaiting review", to: "/attendance/corrections",
    permissions: ["attendance.corrections.review"], count: (actor) => pendingCorrections(hasCompanyWideAttendance(actor) ? null : actor.siteId) },
  { id: "attendance.today", module: "attendance", label: "People not yet on today's finalized attendance sheet", to: "/attendance",
    permissions: ["attendance.mark", "attendance.finalize"],
    count: async (actor) => {
      if (!actor.siteId) return 0;
      const d = today();
      const { rows } = await pool.query("SELECT status FROM attendance_sessions WHERE site_id = $1 AND attendance_date = $2", [actor.siteId, d]);
      return rows[0]?.status === "FINALIZED" ? 0 : (await roster(actor.siteId, d)).length;
    } },
];
