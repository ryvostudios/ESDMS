import multer from "multer";
import { ValidationError } from "../errors/app-error.js";
import { flatMultipartLimits } from "../http/multipart-limits.js";
import { guardParsedBody } from "../http/text-safety.js";

// Safe .xlsx import primitives shared by every importer (employees, opening
// balances). Parsing uses the in-memory JSZip path only (V2-ADR-003).

const MAX_UNCOMPRESSED_BYTES = 24 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 250;
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

// XLSX is ZIP-based. Bound declared expansion before ExcelJS inflates it;
// this rejects ordinary ZIP bombs while the upload middleware separately
// bounds compressed bytes. The parser still enforces row and sheet limits.
export function assertBoundedZip(buffer) {
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65_557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) { eocd = offset; break; }
  }
  if (eocd < 0) throw new ValidationError("The workbook ZIP directory is invalid.");
  const entries = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (entries === 0 || entries === 0xffff || entries > MAX_ZIP_ENTRIES || directoryOffset + directorySize > buffer.length) {
    throw new ValidationError("The workbook ZIP directory exceeds the safe import limit.");
  }
  let uncompressed = 0;
  let offset = directoryOffset;
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new ValidationError("The workbook ZIP directory is invalid.");
    }
    const flags = buffer.readUInt16LE(offset + 8);
    if (flags & 0x1) throw new ValidationError("Encrypted workbooks are not supported.");
    uncompressed += buffer.readUInt32LE(offset + 24);
    if (uncompressed > MAX_UNCOMPRESSED_BYTES) throw new ValidationError("The workbook expands beyond the safe import limit.");
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    offset += 46 + nameLength + extraLength + commentLength;
  }
}

export function plainCell(cell, rowNumber, header) {
  if (cell.formula || cell.model?.formula || (cell.value && typeof cell.value === "object" && "formula" in cell.value)) {
    throw new ValidationError(`Row ${rowNumber}, ${header}: formulas are not permitted in imports.`);
  }
  if (cell.value === null || cell.value === undefined) return "";
  if (cell.value instanceof Date) return cell.value;
  if (typeof cell.value === "object") {
    if (Array.isArray(cell.value.richText)) return cell.value.richText.map((part) => part.text).join("").trim();
    if (cell.value.text) return String(cell.value.text).trim();
    throw new ValidationError(`Row ${rowNumber}, ${header}: unsupported cell value.`);
  }
  return typeof cell.value === "string" ? cell.value.trim() : cell.value;
}

export function isoDate(value) {
  if (value instanceof Date && !Number.isNaN(value.valueOf())) return value.toISOString().slice(0, 10);
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === text ? text : null;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: flatMultipartLimits({ fileSize: MAX_IMPORT_BYTES, fields: 2, fieldSize: 512, fieldNameSize: 17 }),
  fileFilter(_req, file, callback) {
    if (file.mimetype !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
      return callback(new ValidationError("Only .xlsx workbooks are accepted."));
    }
    return callback(null, true);
  },
});

export const xlsxUpload = guardParsedBody(upload.single("file"));

export function uploadedWorkbook(req) {
  if (!req.file) throw new ValidationError("No import workbook was provided.");
  if (req.file.buffer.length < 4 || req.file.buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new ValidationError("The uploaded file is not a valid .xlsx workbook.");
  }
  return req.file.buffer;
}
