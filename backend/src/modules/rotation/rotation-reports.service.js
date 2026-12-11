import ExcelJS from "exceljs";
import { z } from "zod";
import pool from "../../config/database.js";
import { recordGovernanceAudit } from "../../shared/audit/governance-audit.repository.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../shared/errors/app-error.js";
import { safeExportFilename } from "../../shared/reports/excel-safety.js";
import { branding, tableReport } from "../../shared/reports/workbook.js";
import { currentDateInAppTimezone } from "../../shared/time/app-timezone.js";
import { employeeSiteFilter } from "../workforce/workforce.authorization.js";
import { rotationSummary } from "./rotation.read-model.js";
import { DATE } from "./rotation.policy.js";

// Rotation Excel reports (registered in rotation.module.js → reports, for the
// Phase 7 Reports Center). Scope: rotation.export within the actor's site;
// an employee may export only their own entitlement history.

export const ROTATION_REPORTS = [
  { key: "balances", title: "Rotation balances" },
  { key: "accrual", title: "Rotation accrual history" },
  { key: "consumption", title: "Rotation consumption history" },
  { key: "expiring", title: "Upcoming rotation expiry" },
  { key: "expired", title: "Expired rotation entitlements" },
  { key: "opening", title: "Rotation opening balances and adjustments" },
  { key: "employee", title: "My rotation entitlement history", self: true },
  { key: "reserved", title: "Reserved rotation days" },
  { key: "assignments", title: "Rotation policy assignments" },
  { key: "exceptions", title: "Attendance-based accrual exceptions" },
  { key: "my-balances", title: "My rotation balance", self: true, ownOnly: true },
  { key: "my-adjustments", title: "My rotation opening balance and adjustments", self: true, ownOnly: true },
];

const query = z.object({ siteId: z.string().uuid().optional(), departmentId: z.string().uuid().optional(), employeeId: z.string().uuid().optional(),
  from: DATE.optional(), to: DATE.optional() }).strict();
const d = (u) => (u ?? 0) / 100;
const AMBER = "FFFBEBD0"; const RED = "FFF8DADA"; const GREEN = "FFDDF2E3"; const GREY = "FFE6E9EC";

const EMP = `JOIN employees e ON e.id = l.employee_id
  LEFT JOIN LATERAL (SELECT ea.department_id FROM employment_assignments ea WHERE ea.employee_id = e.id AND ea.effective_date <= CURRENT_DATE
                      ORDER BY ea.effective_date DESC, ea.created_at DESC LIMIT 1) dep ON true
  LEFT JOIN departments dp ON dp.id = dep.department_id`;
const SCOPE = "($1::uuid IS NULL OR e.primary_site_id = $1) AND ($2::uuid IS NULL OR dep.department_id = $2) AND ($3::uuid IS NULL OR e.id = $3)";
const REMAINING = "l.amount_units - COALESCE((SELECT sum(amount_units) FROM entitlement_allocations a WHERE a.lot_id = l.id AND a.state = 'ACTIVE'), 0)";
const empCols = [{ key: "code", header: "Employee ID", width: 14 }, { key: "name", header: "Name", width: 28 }, { key: "dept", header: "Department", width: 20 }];

const BUILDERS = {
  async balances(p, today) {
    const { rows } = await pool.query(
      `SELECT e.id AS employee_id, e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept,
              sum(l.amount_units) FILTER (WHERE l.reversed_at IS NULL) AS earned,
              sum(${REMAINING}) FILTER (WHERE l.reversed_at IS NULL AND l.earned_on <= $4 AND (l.expires_on IS NULL OR l.expires_on > $4)) AS available,
              sum(${REMAINING}) FILTER (WHERE l.reversed_at IS NULL AND l.expires_on <= $4) AS expired,
              min(l.expires_on) FILTER (WHERE l.reversed_at IS NULL AND l.expires_on > $4 AND ${REMAINING} > 0) AS next_expiry
         FROM entitlement_lots l ${EMP} WHERE l.module = 'ROTATION' AND ${SCOPE}
        GROUP BY e.id, dp.name ORDER BY e.full_legal_name`, [...p, today]);
    const progress = new Map((await rotationSummary(rows.map(r => r.employee_id), today, today)).map(r => [r.employee_id, r]));
    return {
      columns: [...empCols, { key: "threshold", header: "Close threshold (%)", width: 19 },
        { key: "close", header: "Close to entitlement (last accrual)", width: 30 },
        { key: "earned", header: "Accumulated (earned)", total: true }, { key: "available", header: "Available", total: true, fill: (r) => (r.available > 0 ? GREEN : null) },
        { key: "expired", header: "Expired", total: true, fill: (r) => (r.expired > 0 ? GREY : null) }, { key: "next_expiry", header: "Next expiry", date: true }],
      rows: rows.map((r) => ({ ...r, threshold: progress.get(r.employee_id)?.approaching_percent ?? null,
        close: progress.get(r.employee_id)?.setup === "ACTIVE" ? (progress.get(r.employee_id).approaching_eligibility ? "Yes" : "No") : "Not configured",
        earned: d(r.earned), available: d(r.available), expired: d(r.expired) })),
    };
  },
  async accrual(p, _today, from, to) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, l.earned_on, l.expires_on, l.amount_units, l.cycle_number,
              rp.name AS policy, v.version, l.reason, l.reversed_at IS NOT NULL AS reversed, l.needs_reconciliation
         FROM entitlement_lots l ${EMP}
         LEFT JOIN rotation_policy_versions v ON v.id = l.rotation_policy_version_id LEFT JOIN rotation_policies rp ON rp.id = v.policy_id
        WHERE l.module = 'ROTATION' AND l.source_type = 'ACCRUAL' AND ${SCOPE} AND l.earned_on BETWEEN $4 AND $5
        ORDER BY l.earned_on, e.full_legal_name`, [...p, from, to]);
    return {
      columns: [...empCols, { key: "earned_on", header: "Earned on", date: true }, { key: "days", header: "Days", total: true }, { key: "cycle_number", header: "Cycle", width: 8 },
        { key: "policy", header: "Policy", width: 22 }, { key: "version", header: "Version", width: 8 }, { key: "expires_on", header: "Expires on", date: true },
        { key: "state", header: "State", width: 22, fill: (r) => (r.state === "Active" ? null : AMBER) }, { key: "reason", header: "Basis", width: 40 }],
      rows: rows.map((r) => ({ ...r, days: r.reversed ? 0 : d(r.amount_units), state: r.reversed ? "Reversed by correction" : r.needs_reconciliation ? "Needs HR reconciliation" : "Active" })),
    };
  },
  async consumption(p, _today, from, to) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, a.absence_date, a.amount_units, a.state, l.earned_on, l.expires_on,
              CASE WHEN a.request_id IS NOT NULL THEN 'Rotation request' ELSE 'Manual deduction' END AS source
         FROM entitlement_allocations a JOIN entitlement_lots l ON l.id = a.lot_id ${EMP}
        WHERE l.module = 'ROTATION' AND ${SCOPE} AND COALESCE(a.absence_date, a.created_at::date) BETWEEN $4 AND $5
        ORDER BY COALESCE(a.absence_date, a.created_at::date), e.full_legal_name`, [...p, from, to]);
    return {
      columns: [...empCols, { key: "absence_date", header: "Day", date: true }, { key: "days", header: "Days", total: true }, { key: "source", header: "Source", width: 18 },
        { key: "status", header: "Status", width: 14 }, { key: "earned_on", header: "Taken from lot earned", date: true }, { key: "expires_on", header: "Lot expiry", date: true }],
      rows: rows.map((r) => ({ ...r, days: r.state === "ACTIVE" ? d(r.amount_units) : 0, status: r.state === "ACTIVE" ? "Taken" : "Released" })),
    };
  },
  async expiring(p, today, _from, to) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, l.earned_on, l.expires_on, ${REMAINING} AS remaining
         FROM entitlement_lots l ${EMP}
        WHERE l.module = 'ROTATION' AND l.reversed_at IS NULL AND ${SCOPE} AND l.expires_on > $4 AND l.expires_on <= $5 AND ${REMAINING} > 0
        ORDER BY l.expires_on, e.full_legal_name`, [...p, today, to]);
    return {
      columns: [...empCols, { key: "expires_on", header: "Expires on", date: true, fill: () => AMBER }, { key: "days", header: "Days at risk", total: true }, { key: "earned_on", header: "Earned on", date: true }],
      rows: rows.map((r) => ({ ...r, days: d(r.remaining) })),
    };
  },
  async expired(p, today, from, to) {
    const { rows } = await pool.query(
      `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, l.earned_on, l.expires_on, l.amount_units, ${REMAINING} AS remaining
         FROM entitlement_lots l ${EMP}
        WHERE l.module = 'ROTATION' AND l.reversed_at IS NULL AND ${SCOPE} AND l.expires_on <= $4 AND l.expires_on BETWEEN $5 AND $6 AND ${REMAINING} > 0
        ORDER BY l.expires_on, e.full_legal_name`, [...p, today, from, to]);
    return {
      columns: [...empCols, { key: "earned_on", header: "Earned on", date: true }, { key: "expires_on", header: "Expired on", date: true, fill: () => RED },
        { key: "granted", header: "Granted", total: true }, { key: "days", header: "Unused, expired", total: true }],
      rows: rows.map((r) => ({ ...r, granted: d(r.amount_units), days: d(r.remaining) })),
    };
  },
  async opening(p, _today, from, to) {
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, l.created_at::date AS recorded, 'Opening balance' AS kind,
                l.amount_units AS units, l.earned_on, l.expires_on, l.source_reference AS source, l.reason, u.full_name AS actor
           FROM entitlement_lots l ${EMP} LEFT JOIN users u ON u.id = l.created_by_user_id
          WHERE l.module = 'ROTATION' AND l.source_type = 'OPENING_BALANCE' AND ${SCOPE}
         UNION ALL
         SELECT e.employee_code, e.full_legal_name, dp.name, l.created_at::date, CASE l.direction WHEN 'CREDIT' THEN 'Adjustment (added)' ELSE 'Adjustment (deducted)' END,
                CASE l.direction WHEN 'CREDIT' THEN l.amount_units ELSE -l.amount_units END, l.effective_date, NULL, NULL, l.reason, u.full_name
           FROM entitlement_adjustments l ${EMP} LEFT JOIN users u ON u.id = l.created_by_user_id
          WHERE l.module = 'ROTATION' AND ${SCOPE}) x
        WHERE recorded BETWEEN $4 AND $5 ORDER BY recorded, name`, [...p, from, to]);
    return {
      columns: [...empCols, { key: "recorded", header: "Recorded", date: true }, { key: "kind", header: "Type", width: 20 }, { key: "days", header: "Days", total: true },
        { key: "earned_on", header: "Earned / effective", date: true }, { key: "expires_on", header: "Expires on", date: true },
        { key: "source", header: "Source", width: 22 }, { key: "reason", header: "Reason", width: 36 }, { key: "actor", header: "Recorded by", width: 20 }],
      rows: rows.map((r) => ({ ...r, days: d(r.units) })),
    };
  },
};
// Employee history = every lot for one employee, all time.
BUILDERS.employee = async (p, today) => {
  const { rows } = await pool.query(
    `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, l.source_type, l.earned_on, l.expires_on, l.amount_units,
            ${REMAINING} AS remaining, l.reversed_at IS NOT NULL AS reversed, l.reason
       FROM entitlement_lots l ${EMP} WHERE l.module = 'ROTATION' AND ${SCOPE} ORDER BY l.earned_on`, p);
  const SOURCE = { ACCRUAL: "Earned from attendance", OPENING_BALANCE: "Opening balance", ADJUSTMENT: "Adjustment", ALLOCATION: "Allocation" };
  return {
    columns: [...empCols, { key: "source", header: "Source", width: 22 }, { key: "earned_on", header: "Earned on", date: true }, { key: "days", header: "Days", total: true },
      { key: "left", header: "Unused", total: true }, { key: "expires_on", header: "Expires on", date: true },
      { key: "state", header: "State", width: 14, fill: (r) => ({ Expired: GREY, Reversed: AMBER, Available: GREEN }[r.state] ?? null) }, { key: "reason", header: "Basis", width: 36 }],
    rows: rows.map((r) => ({ ...r, source: SOURCE[r.source_type], days: r.reversed ? 0 : d(r.amount_units), left: r.reversed ? 0 : d(r.remaining),
      state: r.reversed ? "Reversed" : r.expires_on && r.expires_on <= today ? "Expired" : r.remaining > 0 ? "Available" : "Used" })),
  };
};

// Renders into `workbook` (module endpoint and the Reports & Exports Center).
// Days reserved by approved rotations for dates after today.
BUILDERS.reserved = async (p, today) => {
  const { rows } = await pool.query(
    `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, sum(a.amount_units) AS units, min(a.absence_date) AS first_day, max(a.absence_date) AS last_day
       FROM entitlement_allocations a JOIN entitlement_lots l ON l.id = a.lot_id ${EMP}
      WHERE l.module = 'ROTATION' AND a.state = 'ACTIVE' AND a.absence_date > $4 AND ${SCOPE}
      GROUP BY e.id, dp.name ORDER BY first_day, e.full_legal_name`, [...p, today]);
  return {
    columns: [...empCols, { key: "days", header: "Days reserved", total: true }, { key: "first_day", header: "First reserved day", date: true }, { key: "last_day", header: "Last reserved day", date: true }],
    rows: rows.map((r) => ({ ...r, days: d(r.units) })),
  };
};
// Which policy each employee is enrolled in, and over which dates.
BUILDERS.assignments = async (p, today, from, to) => {
  const { rows } = await pool.query(
    `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, rp.name AS policy, l.accrual_from, l.ended_on,
            l.opening_confirmed_at IS NOT NULL AS confirmed, l.reason
       FROM rotation_enrollments l ${EMP} JOIN rotation_policies rp ON rp.id = l.policy_id
      WHERE ${SCOPE} AND l.accrual_from <= $5 AND (l.ended_on IS NULL OR l.ended_on >= $4)
      ORDER BY e.full_legal_name, l.accrual_from`, [...p, from, to]);
  return {
    columns: [...empCols, { key: "policy", header: "Policy", width: 22 }, { key: "accrual_from", header: "Accrues from", date: true }, { key: "ended_on", header: "Ended on", date: true },
      { key: "opening", header: "Opening balance", width: 16, fill: (r) => (r.confirmed ? null : AMBER) }, { key: "reason", header: "Reason", width: 30 }],
    rows: rows.map((r) => ({ ...r, opening: r.confirmed ? "Confirmed" : "Not confirmed" })),
    summary: [["Enrollments", rows.length], ["Opening balance not confirmed", rows.filter((r) => !r.confirmed).length]],
    legend: [["Not confirmed", "Accrual waits until HR confirms the opening balance", AMBER]],
  };
};
// Earned days changed by a later attendance correction (reversed, or flagged
// for HR reconciliation). The figures come from the accrual's own records.
BUILDERS.exceptions = async (p, today, from, to) => {
  const { rows } = await pool.query(
    `SELECT e.employee_code AS code, e.full_legal_name AS name, dp.name AS dept, l.earned_on, l.amount_units, l.reversed_at IS NOT NULL AS reversed,
            l.needs_reconciliation, l.reason
       FROM entitlement_lots l ${EMP}
      WHERE l.module = 'ROTATION' AND (l.reversed_at IS NOT NULL OR l.needs_reconciliation) AND ${SCOPE} AND l.earned_on BETWEEN $4 AND $5
      ORDER BY l.earned_on, e.full_legal_name`, [...p, from, to]);
  return {
    columns: [...empCols, { key: "earned_on", header: "Earned on", date: true }, { key: "days", header: "Days", total: true },
      { key: "state", header: "Exception", width: 26, fill: (r) => (r.needs_reconciliation ? AMBER : GREY) }, { key: "reason", header: "Reason", width: 34 }],
    rows: rows.map((r) => ({ ...r, days: d(r.amount_units), state: r.needs_reconciliation ? "Needs HR reconciliation" : "Reversed by correction" })),
    legend: [["Needs HR reconciliation", "Days already used when a correction removed them", AMBER], ["Reversed by correction", "Removed before use", GREY]],
  };
};
BUILDERS["my-balances"] = (p, today, from, to) => BUILDERS.balances(p, today, from, to);
BUILDERS["my-adjustments"] = (p, today, from, to) => BUILDERS.opening(p, today, from, to);

export async function renderRotationReport(actor, key, rawQuery, workbook) {
  const meta = ROTATION_REPORTS.find((r) => r.key === key);
  if (!meta) throw new NotFoundError("Report not found.");
  const parsed = query.safeParse(rawQuery ?? {});
  if (!parsed.success) throw new ValidationError("Invalid report filters.");
  const input = parsed.data;
  const today = currentDateInAppTimezone();
  let params;
  if (actor.permissions.has("rotation.export") && !meta.ownOnly) {
    const scope = employeeSiteFilter(actor);
    if (scope && input.siteId && input.siteId !== scope) throw new ForbiddenError("Reports are limited to your assigned site.");
    params = [scope ?? input.siteId ?? null, input.departmentId ?? null, input.employeeId ?? null];
  } else if (meta.self && actor.employeeId && actor.permissions.has("rotation.self.view")) {
    if (input.employeeId && input.employeeId !== actor.employeeId) throw new ForbiddenError();
    params = [null, null, actor.employeeId];
  } else throw new ForbiddenError();
  if (key === "employee" && !params[2]) throw new ValidationError("Choose an employee for this report.");
  const from = input.from ?? `${today.slice(0, 4)}-01-01`;
  const to = input.to ?? (key === "expiring" ? `${Number(today.slice(0, 4)) + 1}${today.slice(4)}` : today);
  if (from > to) throw new ValidationError("The start date must be on or before the end date.");
  const built = await BUILDERS[key](params, today, from, to);
  tableReport(workbook, { brand: await branding(), title: meta.title, context: `Period ${from} to ${to} · as of ${today} · days`, ...built,
    summary: built.summary ?? [["Total days", built.rows.reduce((s, r) => s + (Number(r.days) || 0), 0)]],
    legend: built.legend ?? [["Available", "Usable now", GREEN], ["Expiring / needs attention", "Expires soon, or reversed by an attendance correction", AMBER],
      ["Expired", "No longer usable; kept for history", GREY], ["Expired unused", "Days lost at expiry", RED]] });
  return { count: built.rows.length, metadata: { module: "rotation", report: key, siteId: params[0], departmentId: params[1], employeeId: params[2], from, to, rows: built.rows.length } };
}

export async function buildRotationReport(actor, key, rawQuery) {
  const workbook = new ExcelJS.Workbook();
  const { metadata } = await renderRotationReport(actor, key, rawQuery, workbook);
  await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "WORKFORCE_EXPORT_GENERATED", metadata });
  return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: safeExportFilename(`rotation_${key}`, "xlsx") };
}
