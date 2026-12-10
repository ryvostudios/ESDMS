import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ catalog: vi.fn(), options: vi.fn(), employees: vi.fn(), export: vi.fn(), history: vi.fn(), rerun: vi.fn(), saved: vi.fn(), save: vi.fn(), archiveSaved: vi.fn(), runSaved: vi.fn() }));
vi.mock("./api.js", () => ({ reportCenterApi: api }));
const perms = vi.hoisted(() => ({ codes: new Set() }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({ useAuth: () => ({ user: { id: "u1" }, hasPermission: (...c) => c.some((x) => perms.codes.has(x)) }) }));
const download = vi.hoisted(() => vi.fn());
vi.mock("../../shared/utilities/download.js", () => ({ downloadBlob: download }));
const { ReportsCenterPage } = await import("./ReportsCenterPage.jsx");

const OPTIONS = { sites: [{ id: "s1", name: "Main" }], departments: [{ id: "d1", name: "Ops", site_id: "s1" }], leaveTypes: [], employmentTypes: [], rotationPolicies: [],
  presets: { CURRENT_MONTH: "This month", PREVIOUS_MONTH: "Last month", CUSTOM: "Custom dates" } };
const report = (id, extra = {}) => ({ id, title: id, description: `About ${id}`, category: "ATTENDANCE", module: "attendance", moduleName: "Attendance", confidentiality: "CONFIDENTIAL", self: false, readOnly: false, filters: [], ...extra });
const catalogOf = (reports, extra = {}) => ({ data: { categories: { MY: "My reports", ATTENDANCE: "Attendance", ADMINISTRATION: "Administration" }, planned: { BACKUP: "Backup and recovery (Phase 8)" }, reports, unavailable: [], limits: { reportsPerExport: 10 }, ...extra } });
const wrap = () => act(async () => render(<MemoryRouter><ReportsCenterPage /></MemoryRouter>));
afterEach(() => { cleanup(); vi.clearAllMocks(); perms.codes = new Set(); });

describe("reports and exports center", () => {
  test("shows only what the server lists, builds declared filters, and downloads with them", async () => {
    api.catalog.mockResolvedValue(catalogOf([
      report("attendance.monthly-register", { title: "Monthly attendance register", filters: [{ key: "siteId", required: true }, { key: "period", default: "CURRENT_MONTH", presets: ["CURRENT_MONTH", "PREVIOUS_MONTH", "CUSTOM"], maxDays: 31 }] }),
    ], { unavailable: ["Leave"] }));
    api.options.mockResolvedValue({ data: OPTIONS });
    api.export.mockResolvedValue(new Blob(["x"]));
    await wrap();
    expect(screen.getByText(/hidden while these modules are unavailable: Leave/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Administration" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Monthly attendance register/ })));
    fireEvent.change(screen.getByLabelText(/Site/), { target: { value: "s1" } });
    fireEvent.change(screen.getByLabelText("Period"), { target: { value: "PREVIOUS_MONTH" } });
    expect(screen.getByText("Main · Last month")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Download Excel" })));
    expect(api.export).toHaveBeenCalledWith({ format: "XLSX", reports: [{ id: "attendance.monthly-register", filters: { siteId: "s1", period: "PREVIOUS_MONTH" } }] });
    expect(download).toHaveBeenCalled();
  });

  test("an employee lands on My reports; errors from the server are shown, nothing pretends to succeed", async () => {
    api.catalog.mockResolvedValue(catalogOf([report("leave.my-requests", { title: "My leave requests", category: "MY", self: true, confidentiality: "INTERNAL" })]));
    api.options.mockResolvedValue({ data: OPTIONS });
    api.export.mockRejectedValue(new Error("You can't run this report."));
    await wrap();
    expect(screen.getByRole("button", { name: "My reports" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "All" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /My leave requests/ })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Download Excel" })));
    expect(screen.getByRole("status").textContent).toMatch(/can't run this report/);
    expect(download).not.toHaveBeenCalled();
  });

  test("several reports combine into one workbook or a ZIP", async () => {
    api.catalog.mockResolvedValue(catalogOf([report("a.one", { title: "Report one" }), report("a.two", { title: "Report two" })]));
    api.options.mockResolvedValue({ data: OPTIONS });
    api.export.mockResolvedValue(new Blob(["x"]));
    await wrap();
    fireEvent.click(screen.getByRole("checkbox", { name: /Add Report one/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Add Report two/ }));
    const bar = screen.getByRole("region", { name: "Selected reports" });
    expect(within(bar).getByText("2 reports selected")).toBeTruthy();
    await act(async () => fireEvent.click(within(bar).getByRole("button", { name: "Download ZIP" })));
    expect(api.export).toHaveBeenCalledWith({ format: "ZIP", reports: [{ id: "a.one", filters: {} }, { id: "a.two", filters: {} }] });
  });

  test("history shows metadata and re-runs; auditors can see everyone's", async () => {
    perms.codes = new Set(["report_center.audit"]);
    api.catalog.mockResolvedValue(catalogOf([report("a.one")]));
    api.options.mockResolvedValue({ data: OPTIONS });
    api.history.mockResolvedValue({ data: [{ id: "x1", format: "XLSX", status: "SUCCEEDED", sizeBytes: 4096, createdAt: "2026-12-01T08:00:00Z", own: true,
      reports: [{ id: "a.one", title: "Report one", filters: "Period: 2026-11-01 to 2026-11-30", rows: 12 }] }] });
    api.rerun.mockResolvedValue(new Blob(["x"]));
    await wrap();
    await act(async () => fireEvent.click(screen.getByRole("tab", { name: "My exports" })));
    expect(screen.getByText("12 rows")).toBeTruthy();
    expect(screen.getByLabelText(/everyone's exports/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Download again" })));
    expect(api.rerun).toHaveBeenCalledWith("x1");
  });
});
