import crypto from "node:crypto";
import { PassThrough } from "node:stream";
import { ZipArchive } from "archiver";
import ExcelJS from "exceljs";
import { z } from "zod";
import pool from "../../config/database.js";
import config from "../../config/env.js";
import { recordGovernanceAudit } from "../audit/governance-audit.repository.js";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "../errors/app-error.js";
import { logServerError } from "../logging/safe-logger.js";
import { effectiveStates, getModule } from "../modules/module-registry.js";
import { restrictedStateRows } from "../modules/module-state.repository.js";
import { formatDateTime } from "../time/app-timezone.js";
import { safeExportFilename } from "./excel-safety.js";
import { describeFilters, parseFilters, PRESETS } from "./filters.js";
import { CATEGORIES, PLANNED_CATEGORIES, PROVIDERS, providerById } from "./registry.js";
import { aboutSheet, addRow, addSheet, branding, setReportContext } from "./workbook.js";

// Reports & Exports Center orchestration (docs/v2/REPORTS.md §5). It never
// reads business tables itself: every report is a module provider that
// enforces its own authorization and scope. The center adds discovery,
// filter validation, packaging, history, audit and resource limits.

export const LIMITS = Object.freeze({ reportsPerExport: 10, rowsPerReport: 100_000, bytesPerExport: 60 * 1024 * 1024, concurrentGlobal: config.reportExportConcurrency });
const UNAVAILABLE = new Set(["DISABLED", "MAINTENANCE"]);
const running = new Set();

export class TooManyExportsError extends AppError {
  constructor(message) { super(429, "EXPORT_BUSY", message); }
}

// One admission bound for every workbook/ZIP the API builds: the Report
// Center and the module export endpoints (exportSlot middleware) share it, so
// at most `concurrentGlobal` exports, one per user, are generated per process.
export function acquireExportSlot(userId) {
  if (running.has(userId)) throw new TooManyExportsError("Your previous export is still being prepared. Try again when it finishes.");
  if (running.size >= LIMITS.concurrentGlobal) throw new TooManyExportsError("Several exports are being prepared right now. Try again in a moment.");
  running.add(userId);
  let released = false;
  return () => { if (!released) { released = true; running.delete(userId); } };
}

export function exportSlot(req, res, next) {
  let release;
  try { release = acquireExportSlot(req.user.id); } catch (error) { return next(error); }
  res.once("finish", release);
  res.once("close", release);
  return next();
}

export function canRun(actor, p) {
  if (p.self && !actor.employeeId) return false;
  if (!p.permissions.some((c) => actor.permissions.has(c))) return false;
  return !p.requires || p.requires.every((c) => actor.permissions.has(c));
}

const publicFilters = (filters) => Object.entries(filters).map(([key, d]) => ({
  key, required: Boolean(d.required), values: d.values, labels: d.labels, default: d.default,
  presets: key === "period" ? (d.presets ?? Object.keys(PRESETS).filter((k) => k !== "ALL" || d.allowAll)) : undefined, maxDays: d.maxDays,
}));

async function moduleStates(actor) {
  return effectiveStates(await restrictedStateRows(), actor.siteId);
}

export async function catalog(actor) {
  const states = await moduleStates(actor);
  const mine = PROVIDERS.filter((p) => canRun(actor, p));
  const reports = mine.filter((p) => !UNAVAILABLE.has(states[p.module])).map((p) => ({
    id: p.id, title: p.title, description: p.description, category: p.self ? "MY" : p.category, module: p.module,
    moduleName: getModule(p.module)?.name, confidentiality: p.confidentiality, self: Boolean(p.self), filters: publicFilters(p.filters),
    readOnly: states[p.module] === "READ_ONLY",
  }));
  const unavailable = [...new Set(mine.filter((p) => UNAVAILABLE.has(states[p.module])).map((p) => getModule(p.module)?.name))];
  return { categories: CATEGORIES, planned: PLANNED_CATEGORIES, reports, unavailable, limits: { reportsPerExport: LIMITS.reportsPerExport } };
}

// Values the filter controls may offer, limited to the caller's scope.
// The providers still enforce scope when a report runs.
export async function options(actor) {
  const companyWide = actor.role === "CEO" || actor.permissions.has("workforce.all_sites");
  const [sites, departments, leaveTypes, employmentTypes, policies] = await Promise.all([
    pool.query("SELECT id, name FROM sites WHERE is_active AND ($1::uuid IS NULL OR id = $1) ORDER BY name", [companyWide ? null : actor.siteId]),
    pool.query("SELECT d.id, d.name, d.site_id FROM departments d JOIN sites s ON s.id = d.site_id WHERE ($1::uuid IS NULL OR d.site_id = $1) ORDER BY d.name", [companyWide ? null : actor.siteId]),
    pool.query("SELECT id, name FROM leave_types ORDER BY name"),
    pool.query("SELECT id, name FROM employment_types ORDER BY name"),
    pool.query("SELECT id, name FROM rotation_policies ORDER BY name"),
  ]);
  return { sites: sites.rows, departments: departments.rows, leaveTypes: leaveTypes.rows, employmentTypes: employmentTypes.rows, rotationPolicies: policies.rows, presets: PRESETS };
}

// Employee picker: only for people who may see employees, only in scope.
export async function employeeOptions(actor, query) {
  if (!actor.permissions.has("employees.view")) throw new ForbiddenError();
  const search = z.string().trim().min(2).max(60).safeParse(query?.search);
  if (!search.success) return [];
  const scope = actor.role === "CEO" || actor.permissions.has("workforce.all_sites") ? null : actor.siteId;
  const { rows } = await pool.query(
    `SELECT id, employee_code, full_legal_name FROM employees WHERE ($1::uuid IS NULL OR primary_site_id = $1)
       AND (full_legal_name ILIKE $2 OR employee_code ILIKE $2) ORDER BY full_legal_name LIMIT 20`, [scope, `%${search.data.replace(/[%_\\]/g, "\\$&")}%`]);
  return rows.map((r) => ({ id: r.id, label: `${r.full_legal_name} (${r.employee_code})` }));
}

async function labelsFor(filters) {
  const ids = [...new Set(filters.flatMap((f) => ["siteId", "departmentId", "employeeId", "leaveTypeId", "employmentTypeId", "rotationPolicyId"].map((k) => f[k]).filter(Boolean)))];
  if (!ids.length) return {};
  const { rows } = await pool.query(
    `SELECT id, name AS label FROM sites WHERE id = ANY($1::uuid[]) UNION ALL SELECT id, name FROM departments WHERE id = ANY($1::uuid[])
     UNION ALL SELECT id, full_legal_name || ' (' || employee_code || ')' FROM employees WHERE id = ANY($1::uuid[])
     UNION ALL SELECT id, name FROM leave_types WHERE id = ANY($1::uuid[]) UNION ALL SELECT id, name FROM employment_types WHERE id = ANY($1::uuid[])
     UNION ALL SELECT id, name FROM rotation_policies WHERE id = ANY($1::uuid[])`, [ids]);
  return Object.fromEntries(rows.map((r) => [r.id, r.label]));
}

const requestSchema = z.object({
  format: z.enum(["XLSX", "COMBINED", "ZIP"]),
  reports: z.array(z.object({ id: z.string().max(80), filters: z.record(z.string(), z.unknown()).default({}) }).strict()).min(1).max(LIMITS.reportsPerExport),
}).strict();

// Every selected report is checked before anything is generated. If any one
// is unknown, unauthorized, unavailable or has invalid filters, the whole
// request is refused and nothing is produced (no silent partial files).
async function plan(actor, body) {
  const r = requestSchema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError(`Choose between 1 and ${LIMITS.reportsPerExport} reports and a format.`, z.flattenError(r.error));
  const { format, reports } = r.data;
  if (format === "XLSX" && reports.length !== 1) throw new ValidationError("A single workbook holds one report. Choose a combined workbook or ZIP for several.");
  const states = await moduleStates(actor);
  const problems = [];
  const items = reports.map((req, index) => {
    const p = providerById(req.id);
    if (!p || !canRun(actor, p)) { problems.push({ index, id: req.id, problem: "You can't run this report." }); return null; }
    if (UNAVAILABLE.has(states[p.module])) { problems.push({ index, id: req.id, title: p.title, problem: `${getModule(p.module)?.name} is unavailable right now.` }); return null; }
    try {
      return { p, filters: parseFilters(p.filters, req.filters) };
    } catch (error) {
      problems.push({ index, id: req.id, title: p.title, problem: error.message });
      return null;
    }
  });
  if (problems.length) {
    const forbidden = problems.every((x) => x.problem === "You can't run this report.");
    const Err = forbidden ? ForbiddenError : ValidationError;
    const error = new Err(problems.length === 1 ? `${problems[0].title ?? "This report"}: ${problems[0].problem}` : "Some selected reports can't be produced. Nothing was exported.");
    error.details = { problems };
    throw error;
  }
  return { format, items };
}

async function renderOne(actor, item, workbook, prefix) {
  setReportContext(workbook, { id: item.p.id, confidentiality: item.p.confidentiality, prefix });
  const result = await item.p.render(actor, item.filters, { workbook });
  setReportContext(workbook, null);
  const count = result?.count ?? 0;
  if (count > LIMITS.rowsPerReport) throw new ValidationError(`${item.p.title} has more than ${LIMITS.rowsPerReport.toLocaleString("en-US")} rows. Narrow the filters.`);
  return count;
}

async function workbookBuffer(workbook) {
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  if (buffer.length > LIMITS.bytesPerExport) throw new ValidationError("The export is too large. Choose fewer reports or narrower filters.");
  return buffer;
}

function newWorkbook(brand) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = brand.name;
  workbook.company = brand.name;
  workbook.created = new Date();
  return workbook;
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "report";

// Produces the file. Returns { buffer, filename, contentType, counts }.
async function produce(actor, { format, items }, exportId) {
  const brand = await branding();
  const labels = await labelsFor(items.map((i) => i.filters));
  const generated = `${formatDateTime(new Date())} (${config.appTimezone})`;
  const described = items.map((i) => describeFilters(i.filters, labels));
  const counts = [];

  if (format === "XLSX") {
    const item = items[0];
    const workbook = newWorkbook(brand);
    const about = aboutSheet(workbook, { brand, title: item.p.title, entries: [] });
    counts.push(await renderOne(actor, item, workbook));
    for (const e of [["Report", item.p.title], ["Report identifier", item.p.id], ["Description", item.p.description], ["Filters", described[0]],
      ["Confidentiality", item.p.confidentiality], ["Rows", counts[0]], ["Generated", generated], ["Export reference", exportId]]) addRow(about, e);
    return { buffer: await workbookBuffer(workbook), filename: safeExportFilename(slug(item.p.id), "xlsx"), contentType: XLSX_TYPE, counts };
  }

  if (format === "COMBINED") {
    const workbook = newWorkbook(brand);
    const contents = addSheet(workbook, "Contents", { brand, title: "Combined report workbook", context: `${items.length} reports · ${generated}`, freezeColumns: 1,
      columns: [{ key: "n", header: "#", width: 5 }, { key: "t", header: "Report", width: 40 }, { key: "i", header: "Identifier", width: 34 }, { key: "f", header: "Filters", width: 60 },
        { key: "c", header: "Confidentiality", width: 16 }, { key: "r", header: "Rows", width: 10 }, { key: "s", header: "Sheets start with", width: 16 }] });
    for (const [index, item] of items.entries()) {
      const before = workbook.worksheets.length;
      counts.push(await renderOne(actor, item, workbook, `${index + 1}. `));
      const first = workbook.worksheets[before]?.name ?? "";
      const row = addRow(contents, [index + 1, item.p.title, item.p.id, described[index], item.p.confidentiality, counts[index], first]);
      row.getCell(4).alignment = { wrapText: true, vertical: "top" };
    }
    addRow(contents, []);
    addRow(contents, ["", `Export reference ${exportId}`]);
    return { buffer: await workbookBuffer(workbook), filename: safeExportFilename("combined_reports", "xlsx"), contentType: XLSX_TYPE, counts };
  }

  // ZIP: one workbook per report plus a manifest with checksums. Entry names
  // are generated here from fixed parts only (number + report id), never from
  // user input, so no path can escape the archive.
  const files = [];
  let total = 0;
  for (const [index, item] of items.entries()) {
    const workbook = newWorkbook(brand);
    const about = aboutSheet(workbook, { brand, title: item.p.title, entries: [] });
    const count = await renderOne(actor, item, workbook);
    for (const e of [["Report", item.p.title], ["Report identifier", item.p.id], ["Filters", described[index]], ["Confidentiality", item.p.confidentiality],
      ["Rows", count], ["Generated", generated], ["Export reference", exportId]]) addRow(about, e);
    const buffer = await workbookBuffer(workbook);
    total += buffer.length;
    if (total > LIMITS.bytesPerExport) throw new ValidationError("The export is too large. Choose fewer reports or narrower filters.");
    counts.push(count);
    files.push({ name: `${String(index + 1).padStart(2, "0")}_${slug(item.p.id)}.xlsx`, buffer, item, count, filters: described[index] });
  }
  const manifest = {
    format: "ESDMS report export", version: 1, exportReference: exportId, generatedAt: new Date().toISOString(), timezone: config.appTimezone, company: brand.name,
    files: files.map((f) => ({ file: f.name, reportId: f.item.p.id, title: f.item.p.title, confidentiality: f.item.p.confidentiality, filters: f.filters,
      rows: f.count, bytes: f.buffer.length, sha256: crypto.createHash("sha256").update(f.buffer).digest("hex") })),
  };
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const sink = new PassThrough();
  const chunks = [];
  sink.on("data", (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { sink.on("end", resolve); archive.on("error", reject); });
  archive.pipe(sink);
  for (const f of files) archive.append(f.buffer, { name: f.name });
  archive.append(Buffer.from(JSON.stringify(manifest, null, 2)), { name: "manifest.json" });
  await archive.finalize();
  await done;
  return { buffer: Buffer.concat(chunks), filename: safeExportFilename("reports", "zip"), contentType: "application/zip", counts };
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// Records history (metadata only) and audit around generation. The same path
// serves new exports, re-runs from history and saved configurations, so each
// is re-validated against current permissions, module state and filter rules.
// `trigger` ARCHIVE is reserved for the Phase 8 management archive, which must
// call this with an explicit, scoped service actor (REPORTS.md §7).
export async function runExport(actor, body, { trigger = "USER" } = {}) {
  let planned;
  try {
    planned = await plan(actor, body);
  } catch (error) {
    await pool.query("INSERT INTO report_exports (user_id, reports, format, trigger, status, error, finished_at) VALUES ($1,$2,$3,$4,'REJECTED',$5, now())",
      [actor.id, JSON.stringify(sanitizeRequest(body)), formatOf(body), trigger, String(error.message).slice(0, 300)]).catch(() => {});
    throw error;
  }
  const release = acquireExportSlot(actor.id);
  const requested = planned.items.map((i) => ({ id: i.p.id, filters: stripPeriod(i.filters) }));
  let record;
  try {
    ({ rows: [record] } = await pool.query(
      "INSERT INTO report_exports (user_id, reports, format, trigger, status) VALUES ($1,$2,$3,$4,'RUNNING') RETURNING id", [actor.id, JSON.stringify(requested), planned.format, trigger]));
    const result = await produce(actor, planned, record.id);
    const counts = Object.fromEntries(planned.items.map((i, n) => [i.p.id, result.counts[n]]));
    await pool.query("UPDATE report_exports SET status = 'SUCCEEDED', record_counts = $2, size_bytes = $3, finished_at = now() WHERE id = $1", [record.id, JSON.stringify(counts), result.buffer.length]);
    await recordGovernanceAudit(pool, { actorUserId: actor.id, action: "REPORT_EXPORTED", metadata: { exportId: record.id, format: planned.format, trigger,
      reports: planned.items.map((i, n) => ({ id: i.p.id, confidentiality: i.p.confidentiality, filters: stripPeriod(i.filters), rows: result.counts[n] })) } });
    return { ...result, exportId: record.id };
  } catch (error) {
    if (!(error instanceof AppError)) logServerError(error, undefined, { operation: "report_center.export" });
    if (record) await pool.query("UPDATE report_exports SET status = 'FAILED', error = $2, finished_at = now() WHERE id = $1",
      [record.id, (error instanceof AppError ? error.message : "The export failed; see the server log.").slice(0, 300)]);
    throw error;
  } finally {
    release();
  }
}

// History and audit keep the resolved dates; a re-run re-resolves a preset
// ("last month" means last month when it runs) and keeps custom dates.
function stripPeriod(filters) {
  return Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined && v !== null));
}
function asRequest(filters = {}) {
  const { from, to, ...rest } = filters;
  return rest.period && rest.period !== "CUSTOM" ? rest : filters;
}
function formatOf(body) {
  return ["XLSX", "COMBINED", "ZIP"].includes(body?.format) ? body.format : "XLSX";
}
function sanitizeRequest(body) {
  const list = Array.isArray(body?.reports) ? body.reports.slice(0, 20) : [];
  const out = list.map((r) => ({ id: String(r?.id ?? "").slice(0, 80) }));
  return out.length ? out : [{ id: "invalid" }];
}

const historySchema = z.object({ all: z.enum(["true", "false"]).optional(), page: z.coerce.number().int().min(1).max(500).default(1) }).strict();

// Own history for everyone; every user's with report_center.audit. Metadata
// only: report titles, filters, times, counts and sizes, never contents.
export async function history(actor, query) {
  const r = historySchema.safeParse(query ?? {});
  if (!r.success) throw new ValidationError("Invalid filters.");
  const all = r.data.all === "true";
  if (all && !actor.permissions.has("report_center.audit")) throw new ForbiddenError();
  const { rows } = await pool.query(
    `SELECT x.id, x.reports, x.format, x.trigger, x.status, x.record_counts, x.size_bytes, x.error, x.created_at, x.finished_at, u.full_name AS user_name, x.user_id
       FROM report_exports x JOIN users u ON u.id = x.user_id WHERE ($1::uuid IS NULL OR x.user_id = $1)
      ORDER BY x.created_at DESC LIMIT 50 OFFSET $2`, [all ? null : actor.id, (r.data.page - 1) * 50]);
  const labels = await labelsFor(rows.flatMap((x) => x.reports.map((y) => y.filters ?? {})));
  return rows.map((x) => ({
    id: x.id, format: x.format, trigger: x.trigger, status: x.status, error: x.error, sizeBytes: x.size_bytes, createdAt: x.created_at, finishedAt: x.finished_at,
    user: all ? x.user_name : undefined, own: x.user_id === actor.id,
    reports: x.reports.map((y) => ({ id: y.id, title: providerById(y.id)?.title ?? y.id, filters: y.filters ? describeFilters(y.filters, labels) : null, rows: x.record_counts?.[y.id] ?? null })),
  }));
}

// Re-run a past export of your own with today's permissions and data.
export async function rerun(actor, exportId) {
  const { rows: [x] } = await pool.query("SELECT reports, format FROM report_exports WHERE id = $1 AND user_id = $2 AND status = 'SUCCEEDED'", [exportId, actor.id]);
  if (!x) throw new NotFoundError("Export not found.");
  return runExport(actor, { format: x.format, reports: x.reports.map((r) => ({ id: r.id, filters: asRequest(r.filters ?? {}) })) });
}

const savedSchema = z.object({ name: z.string().trim().min(1).max(100), format: z.enum(["XLSX", "COMBINED", "ZIP"]),
  reports: z.array(z.object({ id: z.string().max(80), filters: z.record(z.string(), z.unknown()).default({}) }).strict()).min(1).max(LIMITS.reportsPerExport) }).strict();

// Saved configurations hold report ids and filters only. They're validated
// when saved and again every time they're used.
export async function savedList(actor) {
  const { rows } = await pool.query("SELECT id, name, format, reports, updated_at FROM report_saved_configs WHERE user_id = $1 AND archived_at IS NULL ORDER BY lower(name)", [actor.id]);
  const states = await moduleStates(actor);
  return rows.map((s) => ({ id: s.id, name: s.name, format: s.format, updatedAt: s.updated_at, reports: s.reports,
    usable: s.reports.every((r) => { const p = providerById(r.id); return p && canRun(actor, p) && !UNAVAILABLE.has(states[p.module]); }) }));
}

export async function saveConfig(actor, body) {
  const r = savedSchema.safeParse(body ?? {});
  if (!r.success) throw new ValidationError("Give the configuration a name and choose at least one report.", z.flattenError(r.error));
  await plan(actor, { format: r.data.format, reports: r.data.reports });
  try {
    const { rows: [s] } = await pool.query("INSERT INTO report_saved_configs (user_id, name, format, reports) VALUES ($1,$2,$3,$4) RETURNING id",
      [actor.id, r.data.name, r.data.format, JSON.stringify(r.data.reports)]);
    return { id: s.id };
  } catch (error) {
    if (error.code === "23505") throw new ValidationError("You already have a saved configuration with that name.");
    throw error;
  }
}

export async function archiveConfig(actor, id) {
  const { rowCount } = await pool.query("UPDATE report_saved_configs SET archived_at = now() WHERE id = $1 AND user_id = $2 AND archived_at IS NULL", [id, actor.id]);
  if (!rowCount) throw new NotFoundError("Saved configuration not found.");
  return { archived: true };
}

export async function runSaved(actor, id) {
  const { rows: [s] } = await pool.query("SELECT format, reports FROM report_saved_configs WHERE id = $1 AND user_id = $2 AND archived_at IS NULL", [id, actor.id]);
  if (!s) throw new NotFoundError("Saved configuration not found.");
  return runExport(actor, { format: s.format, reports: s.reports });
}
