import ExcelJS from "exceljs";
import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { safeExportFilename } from "../../shared/reports/excel-safety.js";
import { branding, tableReport } from "../../shared/reports/workbook.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";
import { employeeSiteFilter } from "../workforce/workforce.authorization.js";
import { DATE } from "./leave.policy.js";

// Leave Excel reports (registered in leave.module.js → reports, for the
// Phase 7 Reports Center). Employee reasons, conversation, internal notes and
// attachments are never exported: they can hold medical or personal detail.

export const LEAVE_REPORTS = [
  { key: "requests", title: "Leave and rotation requests" },
  { key: "decisions", title: "Leave approval history" },
  { key: "balances", title: "Leave balances by category" },
  { key: "allocation", title: "Leave entitlement allocation" },
  { key: "consumption", title: "Leave consumption" },
  { key: "upcoming", title: "Upcoming approved leave and rotation" },
  { key: "expiring", title: "Upcoming leave entitlement expiry" },
  { key: "opening", title: "Leave opening balances and adjustments" },
  { key: "employee", title: "My leave history", self: true },
  { key: "expired", title: "Expired leave balances" },
  { key: "reserved", title: "Reserved leave entitlements" },
  { key: "status-summary", title: "Leave status summary" },
  { key: "my-balances", title: "My leave balances", self: true, ownOnly: true },
  { key: "my-upcoming", title: "My upcoming approved absence", self: true, ownOnly: true },
  { key: "my-adjustments", title: "My leave opening balances and adjustments", self: true, ownOnly: true },
];

const query = z.object({ siteId: z.string().uuid().optional(), departmentId: z.string().uuid().optional(), employeeId: z.string().uuid().optional(),
  leaveTypeId: z.string().uuid().optional(), kind: z.enum(["LEAVE", "ROTATION"]).optional(),
  status: z.enum(["SUBMITTED", "INFO_REQUESTED", "APPROVED", "REJECTED", "CANCELLATION_REQUESTED", "CANCELLED"]).optional(),
  from: DATE.optional(), to: DATE.optional() }).strict();

export const STATUS_LABEL = { SUBMITTED: "Awaiting review", INFO_REQUESTED: "Waiting for employee", APPROVED: "Approved", REJECTED: "Rejected",
  CANCELLATION_REQUESTED: "Cancellation requested", CANCELLED: "Cancelled / withdrawn" };
const FILL = { APPROVED: "FFDDF2E3", REJECTED: "FFF8DADA", SUBMITTED: "FFFBEBD0", INFO_REQUESTED: "FFFBEBD0", CANCELLATION_REQUESTED: "FFFBEBD0", CANCELLED: "FFE6E9EC" };
const d = (u) => (u ?? 0) / 100;

const EMP = `JOIN employees e ON e.id = x.employee_id
  LEFT JOIN LATERAL (SELECT ea.department_id FROM employment_assignments ea WHERE ea.employee_id = e.id AND ea.effective_date <= CURRENT_DATE
                      ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1) dep ON true
  LEFT JOIN departments dp ON dp.id = dep.department_id`;
// $1 site, $2 department, $3 employee, $4 leave type
const SCOPE = "($1::uuid IS NULL OR e.primary_site_id = $1) AND ($2::uuid IS NULL OR dep.department_id = $2) AND ($3::uuid IS NULL OR e.id = $3)";
const empCols = [{ key: "code", header: "Employee ID", width: 14 }, { key: "name", header: "Name", width: 28 }, { key: "dept", header: "Department", width: 20 }];
const category = (r) => (r.kind === "ROTATION" ? "Rotation" : r.type_name);
const REMAINING = "x.amount_units - COALESCE((SELECT sum(amount_units) FROM entitlement_allocations a WHERE a.lot_id = x.id AND a.state = 'ACTIVE'), 0)";

const BUILDERS = {
  async requests(p, f) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, x.kind, lt.name AS type_name, x.start_date, x.end_date,
              x.duration_units, x.status, x.review_stage, x.created_at::date AS submitted
         FROM leave_requests x ${EMP} LEFT JOIN leave_types lt ON lt.id = x.leave_type_id
        WHERE ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4) AND ($5::text IS NULL OR x.kind = $5) AND ($6::text IS NULL OR x.status = $6)
          AND x.end_date >= $7 AND x.start_date <= $8 ORDER BY x.start_date, e.full_legal_name`, [...p, f.kind, f.status, f.from, f.to]);
    return {
      columns: [...empCols, { key: "category", header: "Category", width: 18 }, { key: "start_date", header: "From", date: true }, { key: "end_date", header: "To", date: true },
        { key: "days", header: "Days", total: true }, { key: "status_label", header: "Status", width: 22, fill: (r) => FILL[r.status] }, { key: "stage", header: "With", width: 16 },
        { key: "submitted", header: "Submitted", date: true }],
      rows: rows.map((r) => ({ ...r, category: category(r), days: d(r.duration_units), status_label: STATUS_LABEL[r.status], stage: r.review_stage === "UM" ? "Upper Management" : "HR" })),
    };
  },
  async decisions(p, f) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, x.kind, lt.name AS type_name, x.start_date, x.end_date, x.duration_units,
              x.status, x.decided_at, u.full_name AS decided_by, x.review_stage, x.decision_remark,
              (SELECT count(*) FROM leave_request_messages m WHERE m.request_id = x.id AND m.event_type = 'TRANSFERRED')::int AS transfers
         FROM leave_requests x ${EMP} LEFT JOIN leave_types lt ON lt.id = x.leave_type_id LEFT JOIN users u ON u.id = x.decided_by_user_id
        WHERE ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4) AND x.decided_at IS NOT NULL AND x.decided_at::date BETWEEN $5 AND $6
        ORDER BY x.decided_at`, [...p, f.from, f.to]);
    return {
      columns: [...empCols, { key: "category", header: "Category", width: 18 }, { key: "start_date", header: "From", date: true }, { key: "end_date", header: "To", date: true },
        { key: "days", header: "Days", total: true }, { key: "decision", header: "Decision", width: 14, fill: (r) => FILL[r.decision === "Approved" ? "APPROVED" : "REJECTED"] },
        { key: "decided_on", header: "Decided on", date: true }, { key: "decided_by", header: "Decided by", width: 22 }, { key: "level", header: "Level", width: 16 },
        { key: "transfers", header: "Transfers", width: 10 }, { key: "decision_remark", header: "Reason given to employee", width: 36 }],
      rows: rows.map((r) => ({ ...r, category: category(r), days: d(r.duration_units), decision: r.status === "REJECTED" ? "Rejected" : "Approved",
        decided_on: r.decided_at.toISOString().slice(0, 10), level: r.review_stage === "UM" ? "Upper Management" : "HR" })),
    };
  },
  async balances(p, f, today) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, lt.name AS type_name,
              sum(x.amount_units) FILTER (WHERE x.reversed_at IS NULL) AS earned,
              sum(${REMAINING}) FILTER (WHERE x.reversed_at IS NULL AND x.earned_on <= $5 AND (x.expires_on IS NULL OR x.expires_on > $5)) AS available,
              sum(${REMAINING}) FILTER (WHERE x.reversed_at IS NULL AND x.expires_on <= $5) AS expired,
              min(x.expires_on) FILTER (WHERE x.reversed_at IS NULL AND x.expires_on > $5 AND ${REMAINING} > 0) AS next_expiry
         FROM entitlement_lots x ${EMP} JOIN leave_types lt ON lt.id = x.leave_type_id
        WHERE x.module = 'LEAVE' AND ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4)
        GROUP BY e.id, dp.name, lt.name ORDER BY lt.name, e.full_legal_name`, [...p, today]);
    return {
      columns: [...empCols, { key: "type_name", header: "Category", width: 18 }, { key: "earned", header: "Granted", total: true },
        { key: "available", header: "Available", total: true }, { key: "expired", header: "Expired", total: true }, { key: "next_expiry", header: "Next expiry", date: true }],
      rows: rows.map((r) => ({ ...r, earned: d(r.earned), available: d(r.available), expired: d(r.expired) })),
    };
  },
  async allocation(p, f) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, lt.name AS type_name, x.earned_on, x.expires_on, x.amount_units, v.version
         FROM entitlement_lots x ${EMP} JOIN leave_types lt ON lt.id = x.leave_type_id LEFT JOIN leave_type_versions v ON v.id = x.leave_type_version_id
        WHERE x.module = 'LEAVE' AND x.source_type = 'ALLOCATION' AND x.reversed_at IS NULL AND ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4)
          AND x.earned_on BETWEEN $5 AND $6 ORDER BY x.earned_on, e.full_legal_name`, [...p, f.from, f.to]);
    return {
      columns: [...empCols, { key: "type_name", header: "Category", width: 18 }, { key: "earned_on", header: "Period start", date: true },
        { key: "days", header: "Days allocated", total: true }, { key: "expires_on", header: "Expires on", date: true }, { key: "version", header: "Rules version", width: 12 }],
      rows: rows.map((r) => ({ ...r, days: d(r.amount_units) })),
    };
  },
  async consumption(p, f) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, lt.name AS type_name, a.absence_date, a.amount_units, a.state,
              CASE WHEN a.request_id IS NOT NULL THEN 'Leave request' ELSE 'Manual deduction' END AS source
         FROM entitlement_allocations a JOIN entitlement_lots x ON x.id = a.lot_id ${EMP} JOIN leave_types lt ON lt.id = x.leave_type_id
        WHERE x.module = 'LEAVE' AND ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4)
          AND COALESCE(a.absence_date, a.created_at::date) BETWEEN $5 AND $6 ORDER BY COALESCE(a.absence_date, a.created_at::date), e.full_legal_name`, [...p, f.from, f.to]);
    return {
      columns: [...empCols, { key: "type_name", header: "Category", width: 18 }, { key: "absence_date", header: "Day", date: true }, { key: "days", header: "Days", total: true },
        { key: "source", header: "Source", width: 18 }, { key: "status", header: "Status", width: 12 }],
      rows: rows.map((r) => ({ ...r, days: r.state === "ACTIVE" ? d(r.amount_units) : 0, status: r.state === "ACTIVE" ? "Taken" : "Released" })),
    };
  },
  async upcoming(p, f, today) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, x.kind, lt.name AS type_name, x.start_date, x.end_date, x.duration_units, x.status
         FROM leave_requests x ${EMP} LEFT JOIN leave_types lt ON lt.id = x.leave_type_id
        WHERE ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4) AND x.status IN ('APPROVED','CANCELLATION_REQUESTED')
          AND x.end_date >= $5 AND x.start_date <= $6 AND ($7::text IS NULL OR x.kind = $7) ORDER BY x.start_date, e.full_legal_name`, [...p, today, f.to, f.kind ?? null]);
    return {
      columns: [...empCols, { key: "category", header: "Category", width: 18 }, { key: "start_date", header: "Leaves", date: true }, { key: "end_date", header: "Last day away", date: true },
        { key: "return_on", header: "Expected back", date: true }, { key: "days", header: "Days", total: true }, { key: "note", header: "Note", width: 24, fill: (r) => (r.note ? FILL.SUBMITTED : null) }],
      rows: rows.map((r) => {
        const back = new Date(`${r.end_date}T00:00:00Z`);
        back.setUTCDate(back.getUTCDate() + 1);
        return { ...r, category: category(r), days: d(r.duration_units), return_on: back.toISOString().slice(0, 10), note: r.status === "CANCELLATION_REQUESTED" ? "Cancellation requested" : "" };
      }),
    };
  },
  async expiring(p, f, today) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, lt.name AS type_name, x.earned_on, x.expires_on, ${REMAINING} AS remaining
         FROM entitlement_lots x ${EMP} JOIN leave_types lt ON lt.id = x.leave_type_id
        WHERE x.module = 'LEAVE' AND x.reversed_at IS NULL AND ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4)
          AND x.expires_on > $5 AND x.expires_on <= $6 AND ${REMAINING} > 0
        ORDER BY x.expires_on, e.full_legal_name`, [...p, today, f.to]);
    return {
      columns: [...empCols, { key: "type_name", header: "Category", width: 18 }, { key: "expires_on", header: "Expires on", date: true, fill: () => FILL.SUBMITTED },
        { key: "days", header: "Days at risk", total: true }, { key: "earned_on", header: "Earned on", date: true }],
      rows: rows.map((r) => ({ ...r, days: d(r.remaining) })),
    };
  },
  async opening(p, f) {
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, lt.name AS type_name, x.created_at::date AS recorded, 'Opening balance' AS kind,
                x.amount_units AS units, x.earned_on, x.expires_on, x.source_reference AS source, x.reason, u.full_name AS actor
           FROM entitlement_lots x ${EMP} JOIN leave_types lt ON lt.id = x.leave_type_id LEFT JOIN users u ON u.id = x.created_by_user_id
          WHERE x.module = 'LEAVE' AND x.source_type = 'OPENING_BALANCE' AND ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4)
         UNION ALL
         SELECT e.employee_code, e.full_legal_name, dp.name, lt.name, x.created_at::date, CASE x.direction WHEN 'CREDIT' THEN 'Adjustment (added)' ELSE 'Adjustment (deducted)' END,
                CASE x.direction WHEN 'CREDIT' THEN x.amount_units ELSE -x.amount_units END, x.effective_date, NULL, NULL, x.reason, u.full_name
           FROM entitlement_adjustments x ${EMP} JOIN leave_types lt ON lt.id = x.leave_type_id LEFT JOIN users u ON u.id = x.created_by_user_id
          WHERE x.module = 'LEAVE' AND ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4)) y
        WHERE recorded BETWEEN $5 AND $6 ORDER BY recorded, name`, [...p, f.from, f.to]);
    return {
      columns: [...empCols, { key: "type_name", header: "Category", width: 18 }, { key: "recorded", header: "Recorded", date: true }, { key: "kind", header: "Type", width: 20 },
        { key: "days", header: "Days", total: true }, { key: "earned_on", header: "Earned / effective", date: true }, { key: "expires_on", header: "Expires on", date: true },
        { key: "source", header: "Source", width: 22 }, { key: "reason", header: "Reason", width: 34 }, { key: "actor", header: "Recorded by", width: 20 }],
      rows: rows.map((r) => ({ ...r, days: d(r.units) })),
    };
  },
};
// Days that expired unused (remaining at expiry), by expiry date.
BUILDERS.expired = async (p, f, today) => {
  const { rows } = await pool.query(
    `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, lt.name AS type_name, x.earned_on, x.expires_on, ${REMAINING} AS remaining
       FROM entitlement_lots x ${EMP} JOIN leave_types lt ON lt.id = x.leave_type_id
      WHERE x.module = 'LEAVE' AND x.reversed_at IS NULL AND ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4)
        AND x.expires_on <= $5 AND x.expires_on BETWEEN $6 AND $7 AND ${REMAINING} > 0
      ORDER BY x.expires_on, e.full_legal_name`, [...p, today, f.from, f.to]);
  return {
    columns: [...empCols, { key: "type_name", header: "Category", width: 18 }, { key: "expires_on", header: "Expired on", date: true, fill: () => "FFF8DADA" },
      { key: "days", header: "Days lost", total: true }, { key: "earned_on", header: "Earned on", date: true }],
    rows: rows.map((r) => ({ ...r, days: d(r.remaining) })),
  };
};
// Days already reserved by approved requests for dates after today.
BUILDERS.reserved = async (p, f, today) => {
  const { rows } = await pool.query(
    `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, lt.name AS type_name,
            sum(a.amount_units) AS units, min(a.absence_date) AS first_day, max(a.absence_date) AS last_day
       FROM entitlement_allocations a JOIN entitlement_lots x ON x.id = a.lot_id ${EMP} JOIN leave_types lt ON lt.id = x.leave_type_id
      WHERE x.module = 'LEAVE' AND a.state = 'ACTIVE' AND a.absence_date > $5 AND ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4)
      GROUP BY e.id, dp.name, lt.name ORDER BY first_day, e.full_legal_name`, [...p, today]);
  return {
    columns: [...empCols, { key: "type_name", header: "Category", width: 18 }, { key: "days", header: "Days reserved", total: true },
      { key: "first_day", header: "First reserved day", date: true }, { key: "last_day", header: "Last reserved day", date: true }],
    rows: rows.map((r) => ({ ...r, days: d(r.units) })),
    summary: [["Days reserved for future approved absence", rows.reduce((s, r) => s + d(r.units), 0)]],
  };
};
// Requests overlapping the period, counted by category and status.
BUILDERS["status-summary"] = async (p, f) => {
  const { rows } = await pool.query(
    `SELECT x.kind, lt.name AS type_name, x.status, count(*)::int AS n, sum(x.duration_units) AS units
       FROM leave_requests x ${EMP} LEFT JOIN leave_types lt ON lt.id = x.leave_type_id
      WHERE ${SCOPE} AND ($4::uuid IS NULL OR x.leave_type_id = $4) AND x.end_date >= $5 AND x.start_date <= $6
      GROUP BY x.kind, lt.name, x.status ORDER BY x.kind, lt.name NULLS FIRST, x.status`, [...p, f.from, f.to]);
  return {
    columns: [{ key: "category", header: "Category", width: 24 }, { key: "status_label", header: "Status", width: 24, fill: (r) => FILL[r.status] },
      { key: "n", header: "Requests", total: true, type: "number" }, { key: "days", header: "Days", total: true }],
    rows: rows.map((r) => ({ ...r, category: category(r), status_label: STATUS_LABEL[r.status], days: d(r.units) })),
    summary: [["Requests", rows.reduce((s, r) => s + r.n, 0)]],
    freezeColumns: 1,
  };
};
BUILDERS["my-balances"] = (p, f, today) => BUILDERS.balances(p, f, today);
BUILDERS["my-upcoming"] = (p, f, today) => BUILDERS.upcoming(p, f, today);
BUILDERS["my-adjustments"] = (p, f) => BUILDERS.opening(p, f);
// Employee history: every leave and rotation request, all time, no reasons.
BUILDERS.employee = async (p) => BUILDERS.requests(p, { kind: null, status: null, from: "1900-01-01", to: "9999-12-31" });

// Renders into `workbook` (module endpoint and the Reports & Exports Center).
export async function renderLeaveReport(actor, key, rawQuery, workbook) {
  const meta = LEAVE_REPORTS.find((r) => r.key === key);
  if (!meta) throw new NotFoundError("Report not found.");
  const parsed = query.safeParse(rawQuery ?? {});
  if (!parsed.success) throw new ValidationError("Invalid report filters.");
  const f = parsed.data;
  const today = currentDateInAppTimezone();
  let params;
  if (actor.permissions.has("leave.export") && !meta.ownOnly) {
    const scope = employeeSiteFilter(actor);
    if (scope && f.siteId && f.siteId !== scope) throw new ForbiddenError("Reports are limited to your assigned site.");
    params = [scope ?? f.siteId ?? null, f.departmentId ?? null, f.employeeId ?? null, f.leaveTypeId ?? null];
  } else if (meta.self && actor.employeeId && actor.permissions.has("leave.self.view")) {
    if (f.employeeId && f.employeeId !== actor.employeeId) throw new ForbiddenError();
    params = [null, null, actor.employeeId, null];
  } else throw new ForbiddenError();
  if (key === "employee" && !params[2]) throw new ValidationError("Choose an employee for this report.");
  const from = f.from ?? `${today.slice(0, 4)}-01-01`;
  const to = f.to ?? (["upcoming", "expiring", "my-upcoming"].includes(key) ? `${Number(today.slice(0, 4)) + 1}${today.slice(4)}` : `${today.slice(0, 4)}-12-31`);
  if (from > to) throw new ValidationError("The start date must be on or before the end date.");
  const built = await BUILDERS[key](params, { ...f, kind: f.kind ?? null, status: f.status ?? null, from, to }, today);
  tableReport(workbook, { brand: await branding(), title: meta.title, context: ["employee", "my-balances", "reserved"].includes(key) ? `As of ${today}` : `Period ${from} to ${to} · as of ${today} · days`, ...built,
    summary: built.summary ?? [["Total days", built.rows.reduce((s, r) => s + (Number(r.days) || 0), 0)]],
    legend: built.legend ?? Object.entries(STATUS_LABEL).map(([k, v]) => [v, `Request status ${k.toLowerCase().replace(/_/g, " ")}`, FILL[k]]) });
  return { count: built.rows.length, metadata: { module: "leave", report: key, siteId: params[0], departmentId: params[1], employeeId: params[2], leaveTypeId: params[3], from, to, rows: built.rows.length } };
}

export async function buildLeaveReport(actor, key, rawQuery) {
  const workbook = new ExcelJS.Workbook();
  const { metadata } = await renderLeaveReport(actor, key, rawQuery, workbook);
  await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "WORKFORCE_EXPORT_GENERATED", metadata });
  return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: safeExportFilename(`leave_${key}`, "xlsx") };
}
