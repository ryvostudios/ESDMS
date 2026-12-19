import { test } from "node:test";
import assert from "node:assert/strict";
import config from "../src/config/env.js";
import { safeExportFilename } from "../src/shared/reports/excel-safety.js";

// Export filenames carry the company's calendar date (APP_TIMEZONE), not UTC.
test("export filename date follows APP_TIMEZONE across the UTC date boundary", () => {
  assert.equal(config.appTimezone, "Asia/Karachi"); // UTC+5, no daylight saving
  // 23:59 UTC on 12 Dec is already 04:59 on 13 Dec in Karachi.
  assert.equal(safeExportFilename("leave_requests", "xlsx", new Date("2026-12-12T23:59:00Z")), "leave_requests_2026-12-13.xlsx");
  // Local midnight is 19:00 UTC: one second before stays on the 12th, at it moves to the 13th.
  assert.equal(safeExportFilename("reports", "zip", new Date("2026-12-12T18:59:59Z")), "reports_2026-12-12.zip");
  assert.equal(safeExportFilename("reports", "zip", new Date("2026-12-12T19:00:00Z")), "reports_2026-12-13.zip");
  // Year boundary.
  assert.equal(safeExportFilename("Employee_Master", "xlsx", new Date("2026-12-31T19:30:00Z")), "Employee_Master_2027-01-01.xlsx");
});

test("export filename prefix stays sanitized and the default is the current local date", () => {
  assert.equal(safeExportFilename('../x"y z\r\n', "xlsx", new Date("2026-06-01T12:00:00Z")), "xyz_2026-06-01.xlsx");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
  assert.match(safeExportFilename("combined_reports", "xlsx"), new RegExp(`^combined_reports_${today}\\.xlsx$`));
});
