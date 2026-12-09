import pool from "../../config/database.js";
import config from "../../config/env.js";
import { formatDateTime } from "../time/app-timezone.js";
import { sanitizeCell } from "./excel-safety.js";

// Shared professional workbook layout (Attendance, Leave, Rotation; the
// Phase 7 Reports Center). Every cell value passes sanitizeCell.

const HEADER_FILL = "FF15191E";

export async function branding() {
  const { rows } = await pool.query("SELECT key, value FROM cms_settings WHERE key IN ('document.company_name','company.display_name','company.contact_details')");
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { name: map["document.company_name"] || map["company.display_name"] || "E-Set", contact: map["company.contact_details"] || "" };
}

// Title block + styled header + frozen panes + filter + print layout.
export function addSheet(workbook, name, { brand, title, context, columns, freezeColumns = 0 }) {
  const sheet = workbook.addWorksheet(name.slice(0, 31), {
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, printTitlesRow: "5:5" },
    headerFooter: { oddFooter: `&L${brand.name}&C${title}&RPage &P of &N` },
  });
  sheet.columns = columns.map((c) => ({ key: c.key, width: c.width ?? 14 }));
  sheet.getCell("A1").value = sanitizeCell(brand.name);
  sheet.getCell("A1").font = { bold: true, size: 14 };
  sheet.getCell("A2").value = sanitizeCell(title);
  sheet.getCell("A2").font = { bold: true, size: 12 };
  sheet.getCell("A3").value = sanitizeCell(context);
  sheet.getCell("A4").value = `Generated ${formatDateTime(new Date())} (${config.appTimezone})${brand.contact ? ` · ${brand.contact}` : ""}`;
  sheet.getCell("A4").font = { italic: true, size: 9, color: { argb: "FF616A74" } };
  const header = sheet.getRow(5);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  });
  header.height = 30;
  sheet.views = [{ state: "frozen", xSplit: freezeColumns, ySplit: 5 }];
  sheet.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: columns.length } };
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

// One-table report with totals, a Summary sheet and an optional legend.
// columns: [{ key, header, width, total?, date?, fill?(row) → argb }]
export function tableReport(workbook, { brand, title, context, columns, rows, summary = [], legend = [], freezeColumns = 2 }) {
  const sheet = addSheet(workbook, title, { brand, title, context, columns, freezeColumns });
  for (const r of rows) {
    const row = addRow(sheet, columns.map((c) => r[c.key] ?? ""));
    columns.forEach((c, i) => {
      if (c.date && r[c.key]) { row.getCell(i + 1).value = new Date(`${r[c.key]}T00:00:00Z`); row.getCell(i + 1).numFmt = "yyyy-mm-dd"; }
      const argb = c.fill?.(r);
      if (argb) fill(row.getCell(i + 1), argb);
    });
  }
  if (columns.some((c) => c.total)) {
    totalRow(sheet, columns.map((c, i) => (i === 0 ? "Total" : c.total ? rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0) : "")));
  }
  const sum = addSheet(workbook, "Summary", { brand, title: `${title} — summary`, context,
    columns: [{ key: "k", header: "Measure", width: 34 }, { key: "v", header: "Value", width: 18 }] });
  addRow(sum, ["Rows", rows.length]);
  for (const [k, v] of summary) addRow(sum, [k, v]);
  if (legend.length) {
    const lg = addSheet(workbook, "Legend", { brand, title: "Legend", context: "Status and colour meanings.",
      columns: [{ key: "k", header: "Status", width: 24 }, { key: "v", header: "Meaning", width: 70 }] });
    for (const [k, v, argb] of legend) {
      const row = addRow(lg, [k, v]);
      if (argb) fill(row.getCell(1), argb);
    }
  }
  return sheet;
}
