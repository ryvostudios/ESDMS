import { currentDateInAppTimezone } from "../time/app-timezone.js";

// OWASP CSV/Formula Injection mitigation: a cell value that is a string
// and starts with a character a spreadsheet application would interpret as
// the start of a formula (=, +, -, @, tab, carriage return) is prefixed
// with a single quote, forcing it to render as literal text. Applied to
// every user-supplied string written into any generated workbook — see
// docs/DECISIONS.md and reports.service.js.
const DANGEROUS_LEADING_CHARS = ["=", "+", "-", "@", "\t", "\r"];

export function sanitizeCell(value) {
  if (typeof value !== "string") return value;
  if (DANGEROUS_LEADING_CHARS.some((char) => value.startsWith(char))) {
    return `'${value}`;
  }
  return value;
}

// The date is the company's calendar day (APP_TIMEZONE), not UTC: an export
// made after midnight local time but before midnight UTC must not carry the
// previous day's date. Affects the download name only, never stored data.
export function safeExportFilename(prefix, extension, now = new Date()) {
  const date = currentDateInAppTimezone(now); // YYYY-MM-DD
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "");
  return `${safePrefix}_${date}.${extension}`;
}
