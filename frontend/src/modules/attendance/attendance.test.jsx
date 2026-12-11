import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  sites: vi.fn(), sheet: vi.fn(), saveSheet: vi.fn(), finalize: vi.fn(), me: vi.fn(), statuses: vi.fn(), requestCorrection: vi.fn(), overview: vi.fn(),
}));
vi.mock("./api.js", () => ({ attendanceApi: api }));
const perms = vi.hoisted(() => ({ codes: new Set() }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({
  useAuth: () => ({ user: { siteId: "site-1", employeeId: "e1" }, hasPermission: (...codes) => codes.some((c) => perms.codes.has(c)) }),
}));
const { AttendanceSheetPage } = await import("./pages/AttendanceSheetPage.jsx");
const { MyAttendancePage } = await import("./pages/MyAttendancePage.jsx");
const { AttendanceOverviewPage } = await import("./pages/AttendanceOverviewPage.jsx");

const STATUSES = [
  { id: "s-p", code: "PRESENT", label: "Present", category: "PRESENT", short_code: "P", is_active: true },
  { id: "s-a", code: "ABSENT", label: "Absent", category: "ABSENT", short_code: "A", is_active: true },
  { id: "s-l", code: "APPROVED_LEAVE", label: "Approved Leave", category: "LEAVE", short_code: "L", is_active: true },
];
const row = (id, name, extra = {}) => ({ employeeId: id, employeeCode: id.toUpperCase(), name, departmentName: "Ops", positionName: "Tech", hasPhoto: false, record: null, category: "UNMARKED", plannedLeave: null, recordedElsewhere: null, flags: [], ...extra });
function sheetData(overrides = {}) {
  return {
    siteId: "site-1", date: "2026-11-02", session: { id: "sess", status: "DRAFT", revision: 3 }, policy: {}, locked: false, holiday: null,
    leaveInformation: "available", statuses: STATUSES, allStatuses: STATUSES, permissions: { mark: true, finalize: true, correct: false },
    rows: [row("e1", "Aamir One", { plannedLeave: { leaveTypeName: "Annual" } }), row("e2", "Bilal Two"), row("e3", "Chand Three", { record: { id: "r3", statusId: "s-a", remarks: null, revision: 1 }, category: "ABSENT" })],
    ...overrides,
  };
}

beforeEach(() => {
  api.sites.mockResolvedValue({ data: [{ id: "site-1", name: "Main" }] });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });

describe("daily attendance sheet", () => {
  test("one-tap marking, explicit 'mark remaining present', and a save that sends only changes with the base revision", async () => {
    perms.codes = new Set(["attendance.mark", "attendance.finalize", "attendance.view_site"]);
    api.sheet.mockResolvedValue({ data: sheetData() });
    api.saveSheet.mockResolvedValue({ data: { revision: 4, changed: 2 } });
    await act(async () => render(<MemoryRouter><AttendanceSheetPage /></MemoryRouter>));
    expect(screen.getByText("1 of 3 marked")).toBeTruthy();
    expect(screen.getByText("Planned: Annual")).toBeTruthy();

    const group = screen.getByRole("group", { name: "Attendance for Aamir One" });
    fireEvent.click(within(group).getByRole("button", { name: /Approved Leave/ }));
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark remaining present" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Mark 1 present" })));
    expect(screen.getByText("3 of 3 marked")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save draft" })));
    expect(api.saveSheet).toHaveBeenCalledWith({
      siteId: "site-1", date: expect.any(String), baseRevision: 3,
      entries: [{ employeeId: "e1", statusId: "s-l", remarks: null }, { employeeId: "e2", statusId: "s-p", remarks: null }],
    });
  });

  test("a link can open a past day; a future or malformed date falls back to today", async () => {
    perms.codes = new Set(["attendance.mark"]);
    api.sheet.mockResolvedValue({ data: sheetData() });
    await act(async () => render(<MemoryRouter initialEntries={["/attendance?date=2026-11-02"]}><AttendanceSheetPage /></MemoryRouter>));
    expect(api.sheet).toHaveBeenLastCalledWith("site-1", "2026-11-02");
    cleanup(); api.sheet.mockClear();
    await act(async () => render(<MemoryRouter initialEntries={["/attendance?date=2999-01-01"]}><AttendanceSheetPage /></MemoryRouter>));
    expect(api.sheet.mock.calls.at(-1)[1]).not.toBe("2999-01-01");
    cleanup(); api.sheet.mockClear();
    await act(async () => render(<MemoryRouter initialEntries={["/attendance?date=../x"]}><AttendanceSheetPage /></MemoryRouter>));
    expect(api.sheet.mock.calls.at(-1)[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("a failed save keeps every change for a safe retry", async () => {
    perms.codes = new Set(["attendance.mark"]);
    api.sheet.mockResolvedValue({ data: sheetData() });
    api.saveSheet.mockRejectedValue(new TypeError("Failed to fetch"));
    await act(async () => render(<MemoryRouter><AttendanceSheetPage /></MemoryRouter>));
    fireEvent.click(within(screen.getByRole("group", { name: "Attendance for Bilal Two" })).getByRole("button", { name: /Present/ }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save draft" })));
    expect(screen.getByRole("alert").textContent).toMatch(/changes are kept/);
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
  });

  test("a large draft checkpoints saved batches and retries only the remaining edits after interruption", async () => {
    perms.codes = new Set(["attendance.mark"]);
    let stored = sheetData({ rows: Array.from({ length: 1001 }, (_, i) => row(`bulk-${i}`, `Synthetic ${i}`)) });
    api.sheet.mockImplementation(async () => ({ data: stored }));
    api.saveSheet.mockImplementationOnce(async ({ entries }) => {
      const acknowledged = new Set(entries.map(e => e.employeeId));
      stored = { ...stored, session: { ...stored.session, revision: 4 }, rows: stored.rows.map(r => acknowledged.has(r.employeeId) ? { ...r, record: { statusId: "s-p", remarks: null } } : r) };
      return { data: { sessionId: "sess", revision: 4, changed: 1000 } };
    }).mockRejectedValueOnce(new TypeError("Synthetic interrupted second batch"));
    await act(async () => render(<MemoryRouter initialEntries={["/attendance?date=2026-11-02"]}><AttendanceSheetPage /></MemoryRouter>));
    fireEvent.click(screen.getByRole("button", { name: "Mark remaining present" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Mark 1001 present" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save draft" })));
    expect(screen.getByRole("alert").textContent).toMatch(/1000 change\(s\) saved/);
    expect(screen.getByText("1 unsaved change")).toBeTruthy();
    expect(api.saveSheet.mock.calls.map(([r]) => [r.entries.length, r.baseRevision])).toEqual([[1000, 3], [1, 4]]);
    api.saveSheet.mockImplementationOnce(async () => {
      stored = { ...stored, session: { ...stored.session, revision: 5 }, rows: stored.rows.map(r => ({ ...r, record: { statusId: "s-p", remarks: null } })) };
      return { data: { sessionId: "sess", revision: 5, changed: 1 } };
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save draft" })));
    expect(api.saveSheet.mock.calls.at(-1)[0].baseRevision).toBe(4);
    expect(api.saveSheet.mock.calls.at(-1)[0].entries.length).toBe(1);
    expect(screen.getByText("All changes saved")).toBeTruthy();
  });

  test("finalizing is blocked while anyone is unmarked; finalized days are read-only", async () => {
    perms.codes = new Set(["attendance.mark", "attendance.finalize"]);
    api.sheet.mockResolvedValue({ data: sheetData() });
    await act(async () => render(<MemoryRouter><AttendanceSheetPage /></MemoryRouter>));
    fireEvent.click(screen.getByRole("button", { name: "Review and finalize" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("alert").textContent).toMatch(/2 employee\(s\) are still unmarked/);
    expect(within(dialog).getByRole("button", { name: "Finalize" }).disabled).toBe(true);
    cleanup();
    api.sheet.mockResolvedValue({ data: sheetData({ session: { id: "sess", status: "FINALIZED", revision: 5 } }) });
    await act(async () => render(<MemoryRouter><AttendanceSheetPage /></MemoryRouter>));
    expect(screen.getByText(/This day is finalized/)).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Attendance for Aamir One" })).getAllByRole("button").every((b) => b.disabled)).toBe(true);
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });
});

describe("My Attendance", () => {
  test("a colour-coded month with day details and a correction request from the chosen date", async () => {
    perms.codes = new Set(["attendance.self.view", "attendance.self.correct"]);
    api.statuses.mockResolvedValue({ data: STATUSES });
    api.me.mockResolvedValue({ data: {
      month: "2026-11", today: "2026-11-30", summary: { PRESENT: 1 }, holidays: [], plannedLeave: [], leaveInformation: "available", corrections: [],
      days: [{ date: "2026-11-02", recordId: "r1", finalized: true, status: { id: "s-p", label: "Present", category: "PRESENT", shortCode: "P" }, remarks: null, siteName: "Main" },
        { date: "2026-11-03", recordId: "r2", finalized: false, status: null, remarks: null, siteName: "Main" }],
    } });
    api.requestCorrection.mockResolvedValue({ data: { id: "c1" } });
    await act(async () => render(<MemoryRouter><MyAttendancePage /></MemoryRouter>));
    fireEvent.click(screen.getByRole("button", { name: "2026-11-03: Pending" }));
    expect(screen.getByText(/hasn't been finalized yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "2026-11-02: Present" }));
    fireEvent.change(screen.getByLabelText(/Correct status/), { target: { value: "s-l" } });
    fireEvent.change(screen.getByLabelText(/Explanation/), { target: { value: "I was on leave" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send request" })));
    expect(api.requestCorrection).toHaveBeenCalledWith({ date: "2026-11-02", requestedStatusId: "s-l", explanation: "I was on leave" });
    expect(screen.queryByText(/balance/i)).toBeNull();
  });
});

describe("Attendance overview", () => {
  test("separates recorded attendance from scheduled leave and lists missing sheets", async () => {
    perms.codes = new Set(["attendance.view_site"]);
    api.overview.mockImplementation(async (siteId, date, month) => ({ data: {
      siteId, date, month, departmentScope: null, session: null, expected: 4, counts: { PRESENT: 2, UNMARKED: 2 }, scheduledLeave: 1, leaveInformation: "available",
      pendingCorrections: 0, departments: [{ department: "Ops", total: 4, counts: { PRESENT: 2, UNMARKED: 2 } }], trend: [], missing: [{ date: "2026-11-01", expected: 4, state: "not started" }],
    } }));
    await act(async () => render(<MemoryRouter><AttendanceOverviewPage /></MemoryRouter>));
    expect(screen.getByText("1 scheduled")).toBeTruthy();
    expect(screen.getByText("Not started")).toBeTruthy();
    expect(screen.getByText(/2026-11-01: 4 expected, sheet not started/)).toBeTruthy();
    expect(screen.getByText("No finalized attendance this month yet.")).toBeTruthy();
  });
});
