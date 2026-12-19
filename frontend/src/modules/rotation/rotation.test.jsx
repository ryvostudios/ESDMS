import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ mine: vi.fn(), myLedger: vi.fn(), policies: vi.fn(), simulate: vi.fn(), balances: vi.fn(), reports: vi.fn() }));
vi.mock("./api.js", async (importOriginal) => ({ ...(await importOriginal()), rotationApi: api }));
const perms = vi.hoisted(() => ({ codes: new Set() }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({
  useAuth: () => ({ user: { siteId: "site-1", employeeId: "e1" }, hasPermission: (...codes) => codes.some((c) => perms.codes.has(c)) }),
}));
const { MyRotationTab } = await import("./components/MyRotationTab.jsx");
const { RotationAdminPage } = await import("./pages/RotationAdminPage.jsx");
const { explain } = await import("./api.js");

const VERSION = { requiredDays: 26, earnedDays: 4, expiryMonths: 12, maxBalanceDays: null, categoryCredits: { PRESENT: 1, HALF_DAY: 0.5, LEAVE: 0 } };
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("My Workforce → Rotation", () => {
  test("setup pending shows an explanation and no invented numbers", async () => {
    api.mine.mockResolvedValue({ data: { entitlement: { setup: "OPENING_PENDING", enrollment: { policyName: "Site 26:4" }, version: VERSION, legacy: { entries: 1, balanceDays: 5 } } } });
    await act(async () => render(<MyRotationTab />));
    expect(screen.getByText(/HR still needs to confirm your opening balance/)).toBeTruthy();
    expect(screen.queryByText("Available now")).toBeNull();
    expect(screen.getByText(/earlier rotation records \(5 days\) are kept/)).toBeTruthy();
    expect(api.myLedger).not.toHaveBeenCalled();
  });

  test("active: balances, progress to the next entitlement, expiry, a plain explanation and history", async () => {
    api.mine.mockResolvedValue({ data: { entitlement: {
      setup: "ACTIVE", enrollment: { accrualFrom: "2026-09-01" }, version: VERSION, accrual: { state: "ACTIVE" },
      balance: { available: 6, earned: 12, reserved: 2, used: 3, expired: 1, needsReconciliation: 0, nextExpiry: { date: "2027-03-01", days: 2 } },
      progress: { completedCycles: 3, creditedDays: 88.5, progressDays: 10.5, requiredDays: 26, remainingDays: 15.5, lastFinalizedDate: "2026-12-08" },
    } } });
    api.myLedger.mockResolvedValue({ data: { lots: [{ id: "l1", sourceType: "ACCRUAL", days: 4, remainingDays: 4, earnedOn: "2026-10-01", expiresOn: "2027-10-01", reason: "Completed 26 eligible day(s) — cycle 1." }],
      consumption: [{ id: "c1", days: 1, absenceDate: "2026-11-02", requestId: "r", state: "ACTIVE" }], adjustments: [] } });
    await act(async () => render(<MyRotationTab />));
    expect(screen.getByText("6 days")).toBeTruthy();
    expect(screen.getByText("10.5 days of 26 days · 15.5 days to go")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("10.5");
    expect(screen.queryByText(/Attendance is unavailable/)).toBeNull();
    expect(screen.getByText(/2 days expire on/)).toBeTruthy();
    expect(screen.getByText(/Every 26 days of finalized attendance counted as Present, Half day \(0.5 day\) earns 4 days of rotation/)).toBeTruthy();
    expect(screen.getByText("Rotation day taken")).toBeTruthy();
  });
});

test("paused accrual: no progress figure, a clear explanation, balances still shown", async () => {
  api.mine.mockResolvedValue({ data: { entitlement: { setup: "ACTIVE", enrollment: { accrualFrom: "2026-09-01" }, version: VERSION,
    accrual: { state: "PAUSED_ATTENDANCE_UNAVAILABLE" }, progress: null, balance: { available: 6, earned: 6, reserved: 0, used: 0, expired: 0, needsReconciliation: 0, nextExpiry: null } } } });
  api.myLedger.mockResolvedValue({ data: { lots: [], consumption: [], adjustments: [] } });
  await act(async () => render(<MyRotationTab />));
  expect(screen.getByText(/Attendance is unavailable/)).toBeTruthy();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getAllByText("6 days").length).toBe(2);
});

describe("Rotation administration", () => {
  test("policies say they're examples, and the simulator shows results without saving", async () => {
    perms.codes = new Set(["rotation.manage"]);
    api.policies.mockResolvedValue({ data: [] });
    api.simulate.mockResolvedValue({ data: { creditedDays: 26, cyclesCompleted: 1, earnedDays: 4, cappedDays: 0, progressDays: 0, remainingDays: 26 } });
    await act(async () => render(<RotationAdminPage />));
    fireEvent.click(screen.getByRole("button", { name: "Policies" }));
    expect(screen.getByText(/are only examples/)).toBeTruthy();
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(api.simulate).toHaveBeenCalledWith({ version: expect.objectContaining({ requiredDays: 26, earnedDays: 4 }), counts: { PRESENT: 26, HALF_DAY: 0, PUBLIC_HOLIDAY: 0 } });
    expect(screen.getByText("rotation earned")).toBeTruthy();
  });

  test("explanation never claims a cap or expiry that isn't configured", () => {
    expect(explain({ ...VERSION, expiryMonths: null })).toMatch(/don't expire; unused days carry forward and add up\.$/);
    expect(explain({ ...VERSION, maxBalanceDays: 20 })).toMatch(/up to 20 days\.$/);
  });
});
