import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";

const dash = vi.hoisted(() => ({ get: vi.fn(), attention: vi.fn(), savePreferences: vi.fn() }));
vi.mock("../../core/dashboard/api.js", () => ({ dashboardApi: dash }));
const insights = vi.hoisted(() => ({ overview: vi.fn(), people: vi.fn(), calendar: vi.fn(), setup: vi.fn(), filters: vi.fn(), thresholds: vi.fn() }));
vi.mock("../../modules/workforce-insights/api.js", async (orig) => ({ ...(await orig()), insightsApi: insights }));
const rotation = vi.hoisted(() => ({ mine: vi.fn() }));
vi.mock("../../modules/rotation/api.js", async (orig) => ({ ...(await orig()), rotationApi: rotation }));
const attendance = vi.hoisted(() => ({ sheet: vi.fn(), overview: vi.fn() }));
vi.mock("../../modules/attendance/api.js", () => ({ attendanceApi: attendance }));
const leave = vi.hoisted(() => ({ queue: vi.fn() }));
vi.mock("../../modules/leave/api.js", () => ({ leaveApi: leave }));
const perms = vi.hoisted(() => ({ codes: new Set() }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({
  useAuth: () => ({ user: { fullName: "Aamir Synthetic", siteId: "site-1", employeeId: "e1" }, hasPermission: (...c) => c.some((x) => perms.codes.has(x)) }),
}));
vi.mock("../../core/modules/ModuleStatesContext.jsx", () => ({ useModuleStates: () => ({ modules: [] }) }));

const { HomePage } = await import("./HomePage.jsx");
const { DonutChart, StackedBars } = await import("../../shared/components/charts/Charts.jsx");
const { WorkforceOverviewPage } = await import("../../modules/workforce-insights/pages/WorkforceOverviewPage.jsx");
const { WorkforceCalendarPage } = await import("../../modules/workforce-insights/pages/WorkforceCalendarPage.jsx");
const { WorkforceSetupPage } = await import("../../modules/workforce-insights/pages/WorkforceSetupPage.jsx");

const widget = (id, extra = {}) => ({ id, title: id, module: id.split(".")[0], moduleState: "ENABLED", optional: false, hidden: false, drillDown: null, links: [], ...extra });
const wrap = (ui, path = "/") => act(async () => render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>));
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
afterEach(() => { cleanup(); vi.clearAllMocks(); perms.codes = new Set(); });

describe("homepage", () => {
  test("renders the server's widgets with quick actions; unknown widgets fall back to their links; a failing widget stays contained", async () => {
    dash.get.mockResolvedValue({ data: {
      widgets: [widget("platform.attention"), widget("rotation.my-rotation"), widget("gate_pass.office", { optional: true, links: [{ label: "New gate pass", to: "/gate-passes/new" }] })],
      quickActions: [{ label: "Request leave", to: "/workforce/me?tab=Leave&apply=LEAVE", primary: true }], preferences: { hiddenWidgets: [], widgetOrder: [], defaultPeriod: "TODAY", savedFilters: {}, revision: 0 },
    } });
    dash.attention.mockResolvedValue({ data: [{ id: "leave.respond", label: "Questions waiting for your answer", to: "/x", count: 2 }] });
    rotation.mine.mockRejectedValue(Object.assign(new Error("Rotation is unavailable right now."), { status: 503 }));
    await wrap(<HomePage />);
    await flush();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/Aamir$/);
    expect(screen.getByRole("link", { name: "Request leave" }).className).toMatch(/Primary/i);
    expect(await screen.findByText("Questions waiting for your answer")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(await screen.findByText("This module is unavailable right now.")).toBeTruthy();
    expect(await screen.findByRole("link", { name: "New gate pass" })).toBeTruthy();
  });

  test("customizing lists only optional widgets and saves hide + order without touching permissions", async () => {
    dash.get.mockResolvedValue({ data: {
      widgets: [widget("platform.attention"), widget("notifications.recent", { optional: true }), widget("workforce.my-records", { optional: true })],
      quickActions: [], preferences: { hiddenWidgets: [], widgetOrder: [], defaultPeriod: "TODAY", savedFilters: {}, revision: 3 },
    } });
    dash.attention.mockResolvedValue({ data: [] });
    dash.savePreferences.mockImplementation(async (body) => ({ data: { widgets: [], quickActions: [], preferences: { ...body, revision: 4 } } }));
    await wrap(<HomePage />);
    fireEvent.click(screen.getByRole("button", { name: "Customize" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByLabelText("platform.attention")).toBeNull();
    fireEvent.click(within(dialog).getByLabelText("notifications.recent"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move workforce.my-records up" }));
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    expect(dash.savePreferences).toHaveBeenCalledWith({ hiddenWidgets: ["notifications.recent"], widgetOrder: ["workforce.my-records", "notifications.recent"], defaultPeriod: "TODAY", savedFilters: {}, revision: 3 });
  });

  test("Admin Lead widget: completion, unmarked count and the one-tap attendance action", async () => {
    dash.get.mockResolvedValue({ data: { widgets: [widget("attendance.sheet-today")], quickActions: [], preferences: { hiddenWidgets: [], widgetOrder: [], revision: 0 } } });
    attendance.sheet.mockResolvedValue({ data: { session: null, total: 6, marked: 2 } });
    attendance.overview.mockResolvedValue({ data: { missing: [{ date: "2026-12-01" }], pendingCorrections: 0, departments: [] } });
    await wrap(<HomePage />);
    await flush();
    expect(await screen.findByText("2/6")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Take today's attendance" }).getAttribute("href")).toBe("/attendance");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");
  });

  test("employee rotation widget shows setup pending instead of numbers; reviewer widget never counts the reviewer's own request", async () => {
    perms.codes = new Set(["leave.review"]);
    dash.get.mockResolvedValue({ data: { widgets: [widget("rotation.my-rotation"), widget("leave.review")], quickActions: [], preferences: { hiddenWidgets: [], widgetOrder: [], revision: 0 } } });
    rotation.mine.mockResolvedValue({ data: { entitlement: { setup: "OPENING_PENDING" } } });
    leave.queue.mockResolvedValue({ data: [{ id: "1", status: "SUBMITTED", review_stage: "HR", own: false }, { id: "2", status: "SUBMITTED", review_stage: "HR", own: true }] });
    await wrap(<HomePage />);
    await flush();
    expect(await screen.findByText(/HR still needs to confirm your starting rotation balance/)).toBeTruthy();
    expect(screen.queryByText(/available/)).toBeNull();
    const reviewer = screen.getByRole("region", { name: "leave.review" });
    expect((await within(reviewer).findByText("awaiting HR")).previousSibling.textContent).toBe("1");
  });
});

describe("charts", () => {
  test("donut: legend with values, a table, shares and an honest empty state", async () => {
    await wrap(<DonutChart caption="Status" segments={[{ key: "present", label: "Present", value: 3 }, { key: "planned_leave", label: "Planned leave", value: 1 }]} />);
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Status: Present 3, Planned leave 1");
    expect(screen.getByText("75%")).toBeTruthy();
    expect(screen.getByText(/Each employee is counted once/)).toBeTruthy();
    cleanup();
    await wrap(<DonutChart caption="Status" segments={[{ key: "present", label: "Present", value: 0 }]} />);
    expect(screen.getByText(/no employees in this selection/)).toBeTruthy();
  });

  test("stacked bars: values in text, a marker for an advisory minimum", async () => {
    await wrap(<StackedBars rows={[{ label: "Ops", total: 5, marker: 4, note: "below minimum", segments: [{ key: "present", label: "Available", value: 3 }, { key: "absent", label: "Away", value: 2 }] }]} />);
    expect(screen.getByText("Available 3 · Away 2 · below minimum")).toBeTruthy();
  });
});

const OVERVIEW = {
  filters: { date: "2026-12-10", siteId: "site-1", period: "30D" }, definitions: { present: "Finalized present.", expected_available: "Not away." },
  sources: { attendance: true, leave: false, rotation: true },
  summary: { totalActive: 8, expectedAvailable: 5, confirmedPresent: 2, confirmedAbsent: 1, onApprovedLeave: null, onScheduledRotation: null, offDuty: 0, unmarked: 2, attendanceEligible: 7, notEnrolled: 1, siteMinimum: 6, siteShortage: true },
  distribution: { present: 2, absent: 1, unmarked: 2, not_enrolled: 1, planned_leave: 1, planned_rotation: 1 },
  departments: [{ departmentId: "d", department: "Ops", total: 8, available: 5, away: 3, unmarked: 2, minimum: 6, shortage: true }],
  rotation: { onRotationToday: 1, upcoming: 0, upcomingByWeek: [], approachingEligibility: 0, withAccumulated: 0, reservedDays: 0, expiringEmployees: 0, awaitingPolicy: 8, awaitingOpening: 0, reconciliation: 0, accrualPaused: 0 },
  attendance: { pendingCorrections: 0, drafts: 0, trend: [], periodFrom: "2026-11-11", today: null, missing: [] },
};

describe("workforce insights pages", () => {
  test("overview: unavailable modules show as unavailable (not zero), shortage warning, drill-down lists people without reasons", async () => {
    perms.codes = new Set(["workforce_insights.overview"]);
    insights.filters.mockResolvedValue({ data: { lockedSiteId: "site-1", sites: [], departments: [], employmentTypes: [], leaveTypes: [] } });
    insights.overview.mockResolvedValue({ data: OVERVIEW });
    insights.people.mockResolvedValue({ data: { people: [{ employeeId: "p1", name: "Dash unmarked", employeeCode: "D1", department: "Ops", draft: false, absence: null }] } });
    await wrap(<WorkforceOverviewPage />, "/workforce/overview");
    expect(screen.getByText(/Leave is unavailable/)).toBeTruthy();
    expect(screen.getByText("On approved leave (unavailable)")).toBeTruthy();
    expect(screen.getByText(/below the site's advisory minimum \(6\)/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Leave" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Not marked yet: 2/ })));
    expect(insights.people).toHaveBeenCalledWith(expect.objectContaining({ bucket: "unmarked" }));
    expect(within(screen.getByRole("dialog")).getByText("Dash unmarked")).toBeTruthy();
  });

  test("calendar: grid on desktop, agenda on phones, pending marked distinctly, staffing view, 62-day ranges", async () => {
    perms.codes = new Set(["workforce_insights.calendar"]);
    insights.filters.mockResolvedValue({ data: { lockedSiteId: "site-1", sites: [], departments: [], employmentTypes: [], leaveTypes: [] } });
    insights.calendar.mockResolvedValue({ data: {
      from: "2026-12-01", to: "2026-12-03", days: ["2026-12-01", "2026-12-02", "2026-12-03"], siteId: "site-1", sources: { attendance: true, leave: true, rotation: true },
      showsPending: true, showsAttendance: false, holidays: [{ date: "2026-12-03", name: "Synthetic holiday" }], total: 2, page: 1, pageSize: 50,
      employees: [
        { employeeId: "a", name: "Away Person", absences: [{ kind: "LEAVE", category: "Annual", startDate: "2026-11-30", endDate: "2026-12-01", returnOn: "2026-12-02", status: "APPROVED" }], attendance: null },
        { employeeId: "b", name: "Pending Person", absences: [{ kind: "LEAVE", category: "Annual", startDate: "2026-12-02", endDate: "2026-12-02", returnOn: "2026-12-03", status: "PENDING" }], attendance: null },
      ],
      staffing: [{ departmentId: "d", department: "Ops", headcount: 2, minimum: 2, days: [{ date: "2026-12-01", away: 1, available: 1, short: true }, { date: "2026-12-02", away: 0, available: 2, short: false }, { date: "2026-12-03", away: 0, available: 2, short: false }] }],
    } });
    await wrap(<WorkforceCalendarPage />, "/workforce/calendar?date=2026-12-02");
    expect(insights.calendar).toHaveBeenCalledWith({ from: "2026-12-01", to: "2026-12-31", page: 1 });
    expect(screen.getAllByLabelText("Annual (approved)").length).toBe(1);
    expect(screen.getAllByLabelText("Pending Annual").length).toBe(1);
    expect(screen.getByText(/Synthetic holiday/)).toBeTruthy();
    expect(screen.getAllByText("Pending Person").length).toBe(2, "grid row and phone agenda");
    expect(screen.getByText(/Annual \(pending\), back/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Departments" }));
    await flush();
    expect(screen.getByTitle("1 available, 1 away").className).toMatch(/short/);
  });

  test("setup: each issue links to the existing workflow that fixes it", async () => {
    insights.filters.mockResolvedValue({ data: { lockedSiteId: "site-1", sites: [], departments: [], employmentTypes: [], leaveTypes: [] } });
    insights.setup.mockResolvedValue({ data: {
      date: "2026-12-10", sources: { attendance: true, leave: true, rotation: true }, total: 2, complete: 1, missingSubmissions: [],
      counts: { attendance_not_enrolled: 1 }, issueTypes: { attendance_not_enrolled: { label: "Not enrolled in attendance", fix: "/attendance/settings" } },
      employees: [{ employeeId: "x", name: "Needs Setup", employeeCode: "N1", issues: ["attendance_not_enrolled"] }],
    } });
    await wrap(<WorkforceSetupPage />, "/workforce/setup");
    expect(screen.getByText("1 of 2 employees fully set up · 10/12/2026")).toBeTruthy();
    const row = screen.getByText("Needs Setup").closest("li");
    expect(within(row).getByRole("link", { name: "Not enrolled in attendance" }).getAttribute("href")).toBe("/attendance/settings");
  });
});
