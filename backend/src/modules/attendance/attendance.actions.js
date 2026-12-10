import { listCorrections } from "./attendance-corrections.service.js";
import { today } from "./attendance.policy.js";
import { submissionStatus } from "./attendance.read-model.js";

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const label = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const providers = [
  { id: "attendance.corrections", module: "attendance", label: "Attendance corrections to review", permissions: ["attendance.corrections.review"],
    list: async (actor) => (await listCorrections(actor, { status: "PENDING" })).filter((c) => c.employee_id !== actor.employeeId).map((c) => ({
      id: `att-correction:${c.id}`, title: `${c.full_legal_name} · ${c.attendance_date}`, summary: `${c.current_status ?? "Not marked"} → ${c.requested_status}`,
      status: "Awaiting review", createdAt: c.created_at, site: c.site_name, category: "Attendance corrections", to: "/attendance/corrections" })) },
  // The Admin Lead's own site: today's sheet and the last 6 days not finalized.
  // A sheet is due on its own date (no invented timestamp).
  { id: "attendance.sheets", module: "attendance", label: "Attendance sheets to finalize", permissions: ["attendance.mark", "attendance.finalize"],
    list: async (actor) => {
      if (!actor.siteId) return [];
      const t = today();
      return (await submissionStatus(actor.siteId, addDays(t, -6), t)).filter((s) => s.state !== "finalized").map((s) => ({
        id: `att-sheet:${actor.siteId}:${s.date}`, title: s.date === t ? "Today's attendance sheet" : `Attendance sheet for ${label(s.date)}`,
        summary: `${s.expected} people expected · ${s.state}`, status: s.state === "draft" ? "Draft" : "Not started", createdAt: null, dueDate: s.date,
        category: s.date === t ? "Today's attendance" : "Missing attendance", assignedToMe: true, priority: s.date < t ? "HIGH" : undefined, to: s.date === t ? "/attendance" : `/attendance?date=${s.date}` }));
    } },
];
