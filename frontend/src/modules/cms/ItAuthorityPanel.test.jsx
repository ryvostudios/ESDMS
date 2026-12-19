import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const perms = vi.hoisted(() => ({ codes: new Set() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: api }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({ useAuth: () => ({ hasPermission: (code) => perms.codes.has(code) }) }));
const { ItAuthorityPanel } = await import("./ItAuthorityPanel.jsx");

const pending = { id: "q1", status: "PENDING", reason: "Appointment", target_name: "Sara IT", employee_code: "E-1", position_name: "IT Manager", target_site: "Main", requested_by: "Hina HR" };

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("ItAuthorityPanel", () => {
  test("HR can request but never sees approval controls", async () => {
    perms.codes = new Set(["it_authority.request"]);
    api.get.mockResolvedValue({ data: { canApprove: false, managers: [], requests: [pending] } });
    await act(async () => render(<ItAuthorityPanel />));
    expect(screen.getByRole("heading", { name: "Request IT Manager authority" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByText(/A job title never grants it/)).toBeTruthy();
  });

  test("the CEO approves a pending request through the decision endpoint", async () => {
    perms.codes = new Set(["it_authority.approve", "it_authority.request"]);
    api.get.mockResolvedValue({ data: { canApprove: true, managers: [], requests: [pending] } });
    api.post.mockResolvedValue({ data: {} });
    await act(async () => render(<ItAuthorityPanel />));
    fireEvent.change(screen.getByLabelText(/Decision note/), { target: { value: "Approved by CEO" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve" })));
    expect(api.post).toHaveBeenCalledWith("/it-authority/requests/q1/approve", { reason: "Approved by CEO" });
    expect(screen.getByRole("status").textContent).toMatch(/signed out/);
  });
});
