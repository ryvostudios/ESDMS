import ExcelJS from "exceljs";
import pool from "../../config/database.js";
import { ValidationError } from "../errors/app-error.js";
import { addRow, addSheet, branding } from "../reports/workbook.js";
import { assertBoundedZip, isoDate, plainCell } from "../reports/xlsx-import.js";

// Opening-balance import template, shared by Rotation and Leave. Each module
// validates and applies its own rows; this only builds and parses the file.

export const HEADERS = ["Employee ID", "Category", "Days", "Earned on", "Expires on", "Source", "Reason"];
const MAX_ROWS = 2000;

export async function template(categoryHint) {
  const workbook = new ExcelJS.Workbook();
  const brand = await branding();
  const sheet = workbook.addWorksheet("Opening balances");
  sheet.columns = HEADERS.map((h) => ({ header: h, key: h, width: h === "Reason" || h === "Source" ? 30 : 16 }));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const help = addSheet(workbook, "Instructions", {
    brand, title: "Opening balance import", context: "Fill the Opening balances sheet. One row per entitlement lot.",
    columns: [{ key: "c", header: "Column", width: 16 }, { key: "d", header: "How to fill it", width: 90 }],
  });
  for (const [c, d] of [
    ["Employee ID", "The employee's D-set Employee ID."],
    ["Category", categoryHint],
    ["Days", "Unused days at the start date, up to two decimals. Enter 0 to confirm that the employee starts with nothing."],
    ["Earned on", "Date the days were earned (YYYY-MM-DD). Use the real date from your records."],
    ["Expires on", "Date the days stop being usable (YYYY-MM-DD), or leave blank if they never expire. D-set never invents an expiry."],
    ["Source", "Where the figure comes from, e.g. 'HR register 2026'."],
    ["Reason", "Why this balance is being recorded."],
  ]) addRow(help, [c, d]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function parseOpeningWorkbook(buffer) {
  assertBoundedZip(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer, { ignoreNodes: ["dataValidations"] });
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError("The workbook could not be parsed as .xlsx.");
  }
  const sheet = workbook.getWorksheet("Opening balances") || workbook.worksheets[0];
  if (!sheet) throw new ValidationError("The workbook has no Opening balances sheet.");
  if (sheet.actualRowCount - 1 > MAX_ROWS) throw new ValidationError(`Imports are limited to ${MAX_ROWS} rows.`);
  const actual = HEADERS.map((_h, i) => String(sheet.getRow(1).getCell(i + 1).text || "").trim());
  if (actual.some((h, i) => h !== HEADERS[i])) {
    throw new ValidationError("The workbook headers don't match the D-set opening balance template.", { expectedHeaders: HEADERS });
  }
  const rows = [];
  for (let n = 2; n <= sheet.actualRowCount; n += 1) {
    const v = HEADERS.map((h, i) => plainCell(sheet.getRow(n).getCell(i + 1), n, h));
    if (v.every((x) => x === "")) continue;
    const errors = [];
    const days = typeof v[2] === "number" ? v[2] : Number(String(v[2]).trim());
    if (v[2] === "" || !Number.isFinite(days) || days < 0 || days > 3660 || Math.abs(days * 100 - Math.round(days * 100)) > 1e-9) errors.push("Days must be 0 or more, with at most two decimals.");
    const earnedOn = isoDate(v[3]);
    if (!earnedOn) errors.push("Earned on must be a date (YYYY-MM-DD).");
    const expiresOn = v[4] === "" ? null : isoDate(v[4]);
    if (v[4] !== "" && !expiresOn) errors.push("Expires on must be a date or blank.");
    if (earnedOn && expiresOn && expiresOn <= earnedOn) errors.push("Expires on must be after Earned on.");
    const source = String(v[5] ?? "").trim();
    const reason = String(v[6] ?? "").trim();
    if (source.length < 2 || source.length > 200) errors.push("Source is required (2–200 characters).");
    if (reason.length < 3 || reason.length > 500) errors.push("Reason is required (3–500 characters).");
    rows.push({ rowNumber: n, employeeCode: String(v[0] ?? "").trim(), category: String(v[1] ?? "").trim(), days, earnedOn, expiresOn, source, reason, errors });
  }
  if (!rows.length) throw new ValidationError("The workbook has no rows to import.");
  return rows;
}

// Resolve Employee IDs within the actor's site scope (null = all sites).
export async function employeesByCode(codes, siteScope) {
  const { rows } = await pool.query(
    "SELECT id, employee_code, full_legal_name, primary_site_id, user_id FROM employees WHERE employee_code = ANY($1::text[]) AND ($2::uuid IS NULL OR primary_site_id = $2)",
    [codes, siteScope]);
  return new Map(rows.map((r) => [r.employee_code, r]));
}

// Same lot twice in one file → both rows flagged.
export function flagDuplicates(rows, keyOf) {
  const seen = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (seen.has(k)) {
      r.errors.push(`Duplicate of row ${seen.get(k).rowNumber}.`);
      seen.get(k).errors.push(`Duplicate of row ${r.rowNumber}.`);
    } else seen.set(k, r);
  }
}
