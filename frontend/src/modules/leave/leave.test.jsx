import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "../../core/api/client.js";

const api = vi.hoisted(() => ({
  mine: vi.fn(), myBalances: vi.fn(), types: vi.fn(), preview: vi.fn(), submit: vi.fn(), withdraw: vi.fn(), detail: vi.fn(), respond: vi.fn(),
  queue: vi.fn(), reviewers: vi.fn(), transfer: vi.fn(), requestInfo: vi.fn(), approve: vi.fn(), message: vi.fn(),
}));
vi.mock("./api.js", () => ({ leaveApi: api }));
const perms = vi.hoisted(() => ({ codes: new Set() }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({
  useAuth: () => ({ user: { siteId: "site-1", employeeId: "e1" }, hasPermission: (...codes) => codes.some((c) => perms.codes.has(c)) }),
}));
const { MyLeaveTab } = await import("./components/MyLeaveTab.jsx");
const { LeaveReviewPage } = await import("./pages/LeaveReviewPage.jsx");
const { describeRules } = await import("./leave-format.js");

const request = (status = "SUBMITTED", extra = {}) => ({ id: "req-1", kind: "LEAVE", status, review_stage: "HR", start_date: "2026-01-01", end_date: "2026-01-01",
  leave_type_name: "Sick Leave", durationDays: 1, requested_days: 1, decided_at: null, ...extra });
const TYPES = [{ id: "type-1", name: "Annual", currentVersion: { metered: true, halfDayAllowed: true } }];

function setup({ requests = [], balances = [] } = {}) {
  api.mine.mockResolvedValue({ data: requests });
  api.myBalances.mockResolvedValue({ data: balances });
  api.types.mockResolvedValue({ data: TYPES });
  api.preview.mockResolvedValue({ data: { durationDays: 2, metered: true, availableDays: 10, projectedRemainingDays: 8, covered: true } });
}
const renderTab = () => act(async () => render(<MyLeaveTab />));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

// ADV-P1-03, carried over from the pre-V2 Leave tab: leave.self.view,
// leave.self.create and leave.self.cancel are independent capabilities.
describe("My Workforce → Leave: view, apply and withdraw are independently permission-gated", () => {
  test("1. view only: history loads, no leave-types request, no Apply form, no Submit", async () => {
    perms.codes = new Set(["leave.self.view"]);
    setup({ requests: [request("APPROVED")] });
    await renderTab();
    expect(await screen.findByText(/Sick Leave/)).toBeTruthy();
    expect(api.types).not.toHaveBeenCalled();
    expect(screen.queryByText("Apply for leave")).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
  });

  test("2. view + create: leave types load, Apply form and Submit are visible; submit sends the request", async () => {
    perms.codes = new Set(["leave.self.view", "leave.self.create"]);
    setup({ requests: [request("APPROVED")] });
    api.submit.mockResolvedValue({ data: { id: "new" } });
    await renderTab();
    expect(api.types).toHaveBeenCalled();
    expect(screen.getByText("Apply for leave")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-12-20" } });
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2026-12-21" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Submit" })));
    expect(api.submit).toHaveBeenCalledWith({ kind: "LEAVE", leaveTypeId: "type-1", startDate: "2026-12-20", endDate: "2026-12-21", halfDay: false }, []);
    expect(await screen.findByText(/HR has been notified/)).toBeTruthy();
  });

  test("3. view + cancel without create: a pending request can be withdrawn after confirmation; no Submit, no leave-types request", async () => {
    perms.codes = new Set(["leave.self.view", "leave.self.cancel"]);
    setup({ requests: [request("SUBMITTED")] });
    api.withdraw.mockResolvedValue({ data: {} });
    await renderTab();
    const withdraw = screen.getByRole("button", { name: "Withdraw" });
    expect(withdraw.className).toMatch(/danger/i);
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
    expect(api.types).not.toHaveBeenCalled();
    fireEvent.click(withdraw);
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Withdraw" })));
    expect(api.withdraw).toHaveBeenCalledWith("req-1");
  });

  test("4. view + create without cancel: Submit is visible, Withdraw is hidden", async () => {
    perms.codes = new Set(["leave.self.view", "leave.self.create"]);
    setup({ requests: [request("SUBMITTED")] });
    await renderTab();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expect(screen.getByRole("button", { name: "Submit" })).toBeTruthy();
  });

  test("5. create denied: viewing still works, no create UI and no leave-types request", async () => {
    perms.codes = new Set(["leave.self.view"]);
    setup({ requests: [request("APPROVED")] });
    await renderTab();
    expect(screen.queryByText("Apply for leave")).toBeNull();
    expect(api.types).not.toHaveBeenCalled();
  });

  test("6. a backend error loading leave types is surfaced, not swallowed", async () => {
    perms.codes = new Set(["leave.self.view", "leave.self.create"]);
    setup();
    api.types.mockRejectedValueOnce(new ApiError(500, "INTERNAL", "Leave types unavailable."));
    await renderTab();
    expect(await screen.findByText("Leave types unavailable.")).toBeTruthy();
  });

  test("no requests renders a compact empty state", async () => {
    perms.codes = new Set(["leave.self.view"]);
    setup();
    await renderTab();
    expect(screen.getByText("No leave requests yet.")).toBeTruthy();
  });
});

describe("My Workforce → Leave: entitlement dashboard and request lifecycle", () => {
  test("real balances only; unallocated categories are named, not invented; statuses are plain English", async () => {
    perms.codes = new Set(["leave.self.view"]);
    setup({
      requests: [request("SUBMITTED", { review_stage: "UM" }), request("CANCELLED", { id: "req-2" }), request("INFO_REQUESTED", { id: "req-3", latest_question: "Who covers you?" })],
      balances: [
        { leaveTypeId: "a", name: "Annual", setup: "ACTIVE", availableDays: 7.5, reservedDays: 2, usedDays: 0.5, expiredDays: 0, pendingDays: 1, nextExpiry: { date: "2027-01-01", days: 3 } },
        { leaveTypeId: "b", name: "Casual", setup: "NO_ENTITLEMENT_YET" },
      ],
    });
    await renderTab();
    expect(screen.getByText("7.5 days")).toBeTruthy();
    expect(screen.getByText(/Not allocated yet: Casual/)).toBeTruthy();
    expect(screen.getByText(/3 days expire on/)).toBeTruthy();
    expect(screen.getByText("With Upper Management")).toBeTruthy();
    expect(screen.getByText("Withdrawn")).toBeTruthy();
    expect(screen.getByText(/Who covers you\?/)).toBeTruthy();
    expect(screen.queryByText("INFO_REQUESTED")).toBeNull();
  });

  test("answering a question from the detail view; message text is shown as text, never HTML", async () => {
    perms.codes = new Set(["leave.self.view", "leave.self.respond"]);
    setup({ requests: [request("INFO_REQUESTED", { latest_question: "Who covers you?" })] });
    api.detail.mockResolvedValue({ data: {
      id: "req-1", kind: "LEAVE", leaveTypeName: "Sick Leave", startDate: "2026-01-01", endDate: "2026-01-01", durationDays: 1, status: "INFO_REQUESTED", reviewStage: "HR",
      messages: [{ id: "m1", kind: "CLARIFICATION", body: "Who covers <b>you</b>?", createdAt: "2026-01-01T00:00:00Z", authorName: "HR" }],
      attachments: [], can: { respond: true, message: true },
    } });
    api.respond.mockResolvedValue({ data: {} });
    await renderTab();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Answer" })));
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("b")).toBeNull();
    expect(within(dialog).getAllByText("Who covers <b>you</b>?").length).toBeGreaterThan(0);
    fireEvent.change(within(dialog).getByLabelText("Your answer"), { target: { value: "Bilal" } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Send answer" })));
    expect(api.respond).toHaveBeenCalledWith("req-1", "Bilal");
  });
});

describe("Leave review workspace", () => {
  const detail = (can, extra = {}) => ({ data: {
    id: "req-1", kind: "LEAVE", leaveTypeName: "Annual", startDate: "2026-12-20", endDate: "2026-12-21", durationDays: 2, status: "SUBMITTED", reviewStage: "HR", revision: 3,
    employee: { id: "e9", code: "E-9", name: "Aamir One" }, entitlement: { availableDays: 8, reservedDays: 2, usedDays: 0, expiredDays: 0, nextExpiry: null },
    overlaps: [], attendance: null, metered: true, attachments: [],
    messages: [{ id: "n1", kind: "NOTE", internal: true, body: "Payroll check", createdAt: "2026-12-01T00:00:00Z", authorName: "HR" }],
    can: { message: true, note: true, ...can }, ...extra,
  } });

  test("HR sees entitlement, internal notes marked as staff-only, and decision actions per the server's flags", async () => {
    perms.codes = new Set(["leave.review", "leave.approve", "leave.transfer"]);
    api.queue.mockResolvedValue({ data: [request("SUBMITTED", { full_legal_name: "Aamir One", employee_code: "E-9" })] });
    api.detail.mockResolvedValue(detail({ decide: true, requestInfo: true, transfer: true }));
    api.approve.mockResolvedValue({ data: {} });
    await act(async () => render(<MemoryRouter><LeaveReviewPage /></MemoryRouter>));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Aamir One/ })));
    expect(screen.getByText(/Internal note — not visible to the employee/)).toBeTruthy();
    expect(screen.getByText("Attendance information unavailable.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/Note to the employee/), { target: { value: "Enjoy" } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Approve request" })));
    expect(api.approve).toHaveBeenCalledWith("req-1", { reason: "Enjoy", internalNote: undefined, revision: 3 });
  });

  test("a clarification needs a question; a transfer needs a chosen eligible reviewer", async () => {
    perms.codes = new Set(["leave.review", "leave.transfer"]);
    api.queue.mockResolvedValue({ data: [request("SUBMITTED", { full_legal_name: "Aamir One" })] });
    api.detail.mockResolvedValue(detail({ requestInfo: true, transfer: true }));
    api.reviewers.mockResolvedValue({ data: [{ id: "um-1", name: "Upper One", email: "um1@example.test" }] });
    api.transfer.mockResolvedValue({ data: {} });
    await act(async () => render(<MemoryRouter><LeaveReviewPage /></MemoryRouter>));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Aamir One/ })));
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ask for information" }));
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Send question" }).disabled).toBe(true);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Transfer to Upper Management" }));
    const dialog = screen.getByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Transfer to Upper Management" });
    expect(submit.disabled).toBe(true);
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
    fireEvent.click(within(dialog).getByRole("radio"));
    await act(async () => fireEvent.click(submit));
    expect(api.transfer).toHaveBeenCalledWith("req-1", { reviewerUserId: "um-1", note: undefined, revision: 3 });
  });
});

test("rule preview describes HR's configuration in plain English, assuming nothing", () => {
  expect(describeRules(null)).toMatch(/not configured/);
  expect(describeRules({ metered: true, annualAllowanceDays: 14, allocationBasis: "CALENDAR_YEAR", dayCounting: "WORKING", weeklyOffDays: [5], excludePublicHolidays: true,
    carryForward: true, expiryMonths: 12, halfDayAllowed: true, paid: true, requiresReason: false, requiresDocument: true, effectiveFrom: "2026-12-09" }))
    .toMatch(/14 days per calendar year · counts working days \(off: Fri\), skips public holidays · unused days expire 12 months after allocation · half days allowed · paid · supporting document required/);
});

// V2.1 Phase F: bulk approval runs the normal approval per request, with its revision.
describe("Leave review: approve selected", () => {
  test("approves each picked SUBMITTED request with its own revision and reports failures", async () => {
    perms.codes = new Set(["leave.approve", "leave.review"]);
    api.queue.mockResolvedValue({ data: [
      request("SUBMITTED", { id: "a", full_legal_name: "Ayesha", employee_code: "E1", revision: 3 }),
      request("SUBMITTED", { id: "b", full_legal_name: "Bilal", employee_code: "E2", revision: 1 }),
      request("CANCELLATION_REQUESTED", { id: "c", full_legal_name: "Cyra", employee_code: "E3", revision: 2 }),
    ] });
    api.approve.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("Someone else changed this request."));
    await act(async () => render(<MemoryRouter><LeaveReviewPage /></MemoryRouter>));
    expect(screen.queryByLabelText("Select Cyra")).toBeNull();
    fireEvent.click(screen.getByLabelText("Select Ayesha"));
    fireEvent.click(screen.getByLabelText("Select Bilal"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve selected (2)" })); });
    expect(api.approve).toHaveBeenCalledWith("a", { revision: 3 });
    expect(api.approve).toHaveBeenCalledWith("b", { revision: 1 });
    expect(screen.getByRole("status").textContent).toMatch(/1 approved; not approved: Bilal \(Someone else changed/);
  });
});
