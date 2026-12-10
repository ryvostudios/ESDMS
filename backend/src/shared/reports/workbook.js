import pool from "../../config/database.js";
import config from "../../config/env.js";
import { formatDateTime } from "../time/app-timezone.js";
import { sanitizeCell } from "./excel-safety.js";

// Shared professional workbook layout for every ESDMS report (module
// endpoints and the Reports & Exports Center, docs/v2/REPORTS.md §4).
// Every string written passes sanitizeCell; nothing is hidden (no hidden
// sheets, columns, comments or formulas); workbook properties carry only
// the company name.

const HEADER_FILL = "FF15191E";
const MUTED = "FF616A74";
export const FILLS = Object.freeze({ GOOD: "FFDDF2E3", BAD: "FFF8DADA", INFO: "FFDCE6F8", ROTATION: "FFE9E0F7", MUTED: "FFE6E9EC", WARN: "FFFBEBD0", TEAL: "FFD8F0F0", SAND: "FFF2EAD8" });
export const FORMATS = Object.freeze({ date: "yyyy-mm-dd", datetime: "yyyy-mm-dd hh:mm", number: "#,##0", decimal: "#,##0.00", days: "0.##", money: "#,##0.00", percent: "0.0%" });
const CONFIDENTIALITY_LABEL = { INTERNAL: "Internal", CONFIDENTIAL: "Confidential", RESTRICTED: "Restricted — financial or personal data" };

export async function branding() {
  const { rows } = await pool.query("SELECT key, value FROM cms_settings WHERE key IN ('document.company_name','company.display_name','company.contact_details')");
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { name: map["document.company_name"] || map["company.display_name"] || "E-Set", contact: map["company.contact_details"] || "" };
}

// The orchestrator describes the report being rendered (id, confidentiality,
// sheet-name prefix for combined workbooks). Module endpoints leave it unset.
export function setReportContext(workbook, context) {
  workbook.esdmsReport = context;
}

// Excel: ≤ 31 characters, none of []:*?/\ , unique (case-insensitive), and
// not "History" (reserved by Excel).
export function uniqueSheetName(workbook, name) {
  const base = String(name).replace(/[[\]:*?/\\]/g, "-").replace(/^'+|'+$/g, "").trim().slice(0, 31) || "Sheet";
  const taken = new Set(workbook.worksheets.map((w) => w.name.toLowerCase()));
  let candidate = base.toLowerCase() === "history" ? "History data" : base;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) {
    const suffix = ` (${n})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  return candidate;
}

// Title block (rows 1–4) + styled header (row 5) + frozen panes + filter +
// landscape A4 print layout with repeating header row.
export function addSheet(workbook, name, { brand, title, context, columns, freezeColumns = 0, orientation = "landscape" }) {
  const report = workbook.esdmsReport;
  const sheet = workbook.addWorksheet(uniqueSheetName(workbook, report?.prefix ? `${report.prefix}${name}` : name), {
    pageSetup: { orientation, fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, printTitlesRow: "5:5", margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 } },
    headerFooter: { oddFooter: `&L${String(brand.name).replace(/&/g, "&&")}&C${String(title).replace(/&/g, "&&").slice(0, 80)}&RPage &P of &N` },
  });
  sheet.columns = columns.map((c) => ({ key: c.key, width: c.width ?? 14 }));
  sheet.getCell("A1").value = sanitizeCell(brand.name);
  sheet.getCell("A1").font = { bold: true, size: 14 };
  sheet.getCell("A2").value = sanitizeCell(title);
  sheet.getCell("A2").font = { bold: true, size: 12 };
  sheet.getCell("A3").value = sanitizeCell(context);
  const tags = [report?.id && `Report ${report.id}`, report?.confidentiality && CONFIDENTIALITY_LABEL[report.confidentiality]].filter(Boolean).join(" · ");
  sheet.getCell("A4").value = sanitizeCell(`Generated ${formatDateTime(new Date())} (${config.appTimezone})${tags ? ` · ${tags}` : ""}${brand.contact ? ` · ${brand.contact}` : ""}`);
  sheet.getCell("A4").font = { italic: true, size: 9, color: { argb: MUTED } };
  const header = sheet.getRow(5);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = sanitizeCell(c.header);
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  });
  header.height = 30;
  sheet.views = [{ state: "frozen", xSplit: freezeColumns, ySplit: 5 }];
  sheet.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: Math.max(1, columns.length) } };
  return sheet;
}

export function addRow(sheet, values) {
  return sheet.addRow(values.map((value) => sanitizeCell(value)));
}

export function fill(cell, argb) {
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
}

export function totalRow(sheet, values) {
  const row = addRow(sheet, values);
  row.font = { bold: true };
  row.eachCell((cell) => { cell.border = { top: { style: "thin" } }; });
  return row;
}

// Real cell types: "YYYY-MM-DD" → a date cell, timestamps → date-time,
// numbers stay numbers. Strings are sanitized.
export function typed(value, type) {
  if (value === null || value === undefined || value === "") return "";
  if (type === "date") {
    const iso = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : sanitizeCell(String(value));
  }
  if (type === "datetime") return value instanceof Date ? value : new Date(value);
  if (["number", "decimal", "days", "money", "percent"].includes(type)) return Number.isFinite(Number(value)) ? Number(value) : "";
  return typeof value === "string" ? sanitizeCell(value) : value;
}

// One-table report with totals, a Summary sheet and an optional legend.
// columns: [{ key, header, width, type?: date|datetime|number|decimal|days|money|percent,
//             total?, date? (legacy = type date), fill?(row) → argb }]
export function tableReport(workbook, { brand, title, context, columns, rows, summary = [], legend = [], freezeColumns = 2, sheetName }) {
  const sheet = addSheet(workbook, sheetName ?? title, { brand, title, context, columns, freezeColumns });
  const types = columns.map((c) => c.type ?? (c.date ? "date" : null));
  for (const r of rows) {
    const row = sheet.addRow(columns.map((c, i) => typed(r[c.key], types[i])));
    columns.forEach((c, i) => {
      const argb = c.fill?.(r);
      if (argb) fill(row.getCell(i + 1), argb);
    });
  }
  types.forEach((t, i) => { if (FORMATS[t]) sheet.getColumn(i + 1).numFmt = FORMATS[t]; });
  if (columns.some((c) => c.total) && rows.length) {
    totalRow(sheet, columns.map((c, i) => (i === 0 ? "Total" : c.total ? rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0) : "")));
  }
  const sum = addSheet(workbook, "Summary", { brand, title: `${title} — summary`, context, orientation: "portrait",
    columns: [{ key: "k", header: "Measure", width: 40 }, { key: "v", header: "Value", width: 18 }] });
  addRow(sum, ["Rows", rows.length]);
  for (const [k, v] of summary) addRow(sum, [k, v]);
  if (legend.length) {
    const lg = addSheet(workbook, "Legend", { brand, title: "Legend", context: "Status and colour meanings. Every coloured cell also carries its text.", orientation: "portrait",
      columns: [{ key: "k", header: "Status", width: 28 }, { key: "v", header: "Meaning", width: 70 }] });
    for (const [k, v, argb] of legend) {
      const row = addRow(lg, [k, v]);
      if (argb) fill(row.getCell(1), argb);
    }
  }
  return sheet;
}

// "About this report": what was asked for and under which scope. Filters
// are shown as the human-readable labels the orchestrator resolved.
export function aboutSheet(workbook, { brand, title, entries }) {
  const sheet = addSheet(workbook, "About", { brand, title, context: "What this file contains and how it was produced.", orientation: "portrait",
    columns: [{ key: "k", header: "Item", width: 32 }, { key: "v", header: "Value", width: 80 }] });
  for (const [k, v] of entries) {
    const row = addRow(sheet, [k, v]);
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  }
  return sheet;
}
