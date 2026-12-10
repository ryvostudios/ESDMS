import pool from "../../config/database.js";
import config from "../../config/env.js";
import { ForbiddenError } from "../../shared/errors/app-error.js";
import { assertRowLimit } from "../../shared/reports/filters.js";
import { branding, FILLS, tableReport } from "../../shared/reports/workbook.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";

// Gate Pass report providers. Scope mirrors isWithinGatePassScope: the
// user's own site always; site-wide with gate_pass.view_site, otherwise only
// the user's department with gate_pass.view_own. Driver phone numbers and
// evidence files are not exported (evidence appears as counts and types).
const STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED", "VEHICLE_OUTSIDE", "COMPLETED"];
const LABEL = { DRAFT: "Draft", PENDING_APPROVAL: "Awaiting approval", APPROVED: "Approved", REJECTED: "Rejected", CANCELLED: "Cancelled", VEHICLE_OUTSIDE: "Vehicle outside", COMPLETED: "Completed" };
const FILL = { PENDING_APPROVAL: FILLS.WARN, APPROVED: FILLS.INFO, REJECTED: FILLS.BAD, CANCELLED: FILLS.MUTED, VEHICLE_OUTSIDE: FILLS.ROTATION, COMPLETED: FILLS.GOOD };

function scope(actor, departmentId) {
  if (actor.permissions.has("gate_pass.view_site")) return { siteId: actor.siteId, departmentId: departmentId ?? null };
  if (actor.permissions.has("gate_pass.view_own") && actor.departmentId) {
    if (departmentId && departmentId !== actor.departmentId) throw new ForbiddenError("Gate pass reports are limited to your department.");
    return { siteId: actor.siteId, departmentId: actor.departmentId };
  }
  throw new ForbiddenError();
}

const COLUMNS = [
  { key: "gate_pass_number", header: "Gate pass", width: 16 }, { key: "status_label", header: "Status", width: 18, fill: (r) => FILL[r.status] },
  { key: "department", header: "Department", width: 18 }, { key: "requested_by", header: "Requested by", width: 20 }, { key: "purpose", header: "Purpose", width: 20 },
  { key: "destination", header: "Destination", width: 22 }, { key: "driver_name", header: "Driver", width: 20 }, { key: "vehicle_registration", header: "Vehicle", width: 14 },
  { key: "created_at", header: "Created", type: "datetime", width: 17 }, { key: "approved_at", header: "Approved", type: "datetime", width: 17 },
  { key: "expected_return_date", header: "Expected back", type: "date" }, { key: "departure_at", header: "Left site", type: "datetime", width: 17 },
  { key: "departure_odometer", header: "Odometer out", type: "number" }, { key: "return_at", header: "Returned", type: "datetime", width: 17 },
  { key: "return_odometer", header: "Odometer in", type: "number" }, { key: "distance", header: "Distance", type: "number" },
];

// `when` picks which timestamp the period applies to.
function register({ title, description, when, statuses, period = true, overdue = false, id }) {
  return {
    id: `gate_pass.${id}`, module: "gate_pass", category: "GATE_PASS", title, description, confidentiality: "INTERNAL",
    permissions: ["gate_pass.export"], scopes: ["site", "department"],
    filters: { departmentId: {}, ...(statuses ? {} : { status: { values: STATUSES, labels: LABEL } }), ...(period ? { period: { default: "CURRENT_MONTH", maxDays: 366 } } : {}) },
    async render(actor, f, { workbook }) {
      const s = scope(actor, f.departmentId);
      const today = currentDateInAppTimezone();
      const { rows } = await pool.query(
        `SELECT gp.gate_pass_number, gp.status, d.name AS department, gp.requested_by, gp.purpose, gp.destination, gp.driver_name, gp.vehicle_registration,
                gp.created_at, gp.approved_at, gp.expected_return_date, gp.departure_at, gp.departure_odometer, gp.return_at, gp.return_odometer
           FROM gate_passes gp LEFT JOIN departments d ON d.id = gp.issuing_department_id
          WHERE gp.site_id = $1 AND ($2::uuid IS NULL OR gp.issuing_department_id = $2)
            AND ($3::text[] IS NULL OR gp.status = ANY($3)) AND ($4::text IS NULL OR gp.status = $4)
            AND ($5::date IS NULL OR (${when} AT TIME ZONE $7)::date >= $5) AND ($6::date IS NULL OR (${when} AT TIME ZONE $7)::date <= $6)
            ${overdue ? "AND gp.expected_return_date IS NOT NULL" : ""}
          ORDER BY ${when} NULLS LAST, gp.gate_pass_number LIMIT 50001`,
        [s.siteId, s.departmentId, statuses ?? null, f.status ?? null, period ? f.from : null, period ? f.to : null, config.appTimezone]);
      assertRowLimit(rows);
      const data = rows.map((r) => ({ ...r, status_label: LABEL[r.status], distance: r.return_odometer != null && r.departure_odometer != null ? r.return_odometer - r.departure_odometer : null,
        days_overdue: overdue && r.expected_return_date < today ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${r.expected_return_date}T00:00:00Z`)) / 86_400_000) : null }));
      const columns = overdue ? [...COLUMNS.slice(0, 13), { key: "days_overdue", header: "Days overdue", type: "number", fill: (r) => (r.days_overdue > 0 ? FILLS.BAD : null) }] : COLUMNS;
      tableReport(workbook, { brand: await branding(), title, context: period ? `${f.from} to ${f.to}` : `As of ${today}`, columns, rows: data,
        summary: [...Object.entries(LABEL).map(([k, v]) => [v, rows.filter((r) => r.status === k).length]).filter(([, n]) => n > 0),
          ...(overdue ? [["Overdue now", data.filter((r) => r.days_overdue > 0).length]] : [])],
        legend: Object.entries(LABEL).map(([k, v]) => [v, `Gate pass is ${v.toLowerCase()}`, FILL[k]]) });
      return { count: rows.length };
    },
  };
}

async function evidence(actor, f, { workbook }) {
  const s = scope(actor, f.departmentId);
  const { rows } = await pool.query(
    `SELECT gp.gate_pass_number, gp.status, f.file_type, f.version, f.mime_type, f.size_bytes, f.created_at, f.checksum_sha256
       FROM gate_pass_files f JOIN gate_passes gp ON gp.id = f.gate_pass_id
      WHERE gp.site_id = $1 AND ($2::uuid IS NULL OR gp.issuing_department_id = $2) AND (f.created_at AT TIME ZONE $5)::date BETWEEN $3 AND $4
      ORDER BY f.created_at LIMIT 50001`, [s.siteId, s.departmentId, f.from, f.to, config.appTimezone]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Gate evidence references", context: `${f.from} to ${f.to} · references only; files stay in ESDMS`,
    columns: [{ key: "gate_pass_number", header: "Gate pass", width: 16 }, { key: "status", header: "Status", width: 16 }, { key: "file_type", header: "Evidence", width: 18 },
      { key: "version", header: "Version", type: "number" }, { key: "mime_type", header: "Format", width: 16 }, { key: "size_bytes", header: "Bytes", type: "number" },
      { key: "created_at", header: "Captured", type: "datetime", width: 17 }, { key: "checksum_sha256", header: "SHA-256", width: 66 }], rows });
  return { count: rows.length };
}

export const providers = [
  register({ id: "register", title: "Gate Pass register", description: "Every gate pass created in the period with status, driver, vehicle, approval, exit and return.", when: "gp.created_at" }),
  register({ id: "pending", title: "Pending gate pass requests", description: "Gate passes waiting for approval now.", when: "gp.created_at", statuses: ["PENDING_APPROVAL"], period: false }),
  register({ id: "approved", title: "Approved gate passes", description: "Gate passes approved in the period.", when: "gp.approved_at", statuses: ["APPROVED", "VEHICLE_OUTSIDE", "COMPLETED"] }),
  register({ id: "exits", title: "Vehicle exit records", description: "Vehicles that left the site in the period, with odometer readings.", when: "gp.departure_at", statuses: ["VEHICLE_OUTSIDE", "COMPLETED"] }),
  register({ id: "returns", title: "Vehicle return records", description: "Vehicles that returned in the period, with distance travelled.", when: "gp.return_at", statuses: ["COMPLETED"] }),
  register({ id: "completed", title: "Completed gate pass history", description: "Gate passes completed in the period.", when: "gp.return_at", statuses: ["COMPLETED"] }),
  register({ id: "outstanding-returns", title: "Outstanding vehicle returns", description: "Vehicles still outside now, with days overdue against the expected return date.", when: "gp.departure_at", statuses: ["VEHICLE_OUTSIDE"], period: false, overdue: true }),
  { id: "gate_pass.evidence", module: "gate_pass", category: "GATE_PASS", title: "Gate evidence references", description: "Photos and files captured at the gate in the period: type, size and checksum (no files).",
    confidentiality: "INTERNAL", permissions: ["gate_pass.export"], scopes: ["site", "department"], filters: { departmentId: {}, period: { default: "CURRENT_MONTH", maxDays: 366 } }, render: evidence },
];
