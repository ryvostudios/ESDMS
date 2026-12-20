import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DelegationsPanel, CorrectionsPanel, ImportsPanel } from "./AdministrationPhaseFPanels.jsx";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), del: vi.fn(), getBlob: vi.fn() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: api }));
let permissions = new Set();
vi.mock("../../core/auth/AuthContext.jsx", () => ({ useAuth: () => ({ hasPermission: (...c) => c.some((x) => permissions.has(x)) }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); permissions = new Set(); });

describe("Administration Phase F panels", () => {
  test("delegations list temporary access and revoke through the per-user endpoint", async () => {
    permissions = new Set(["permission_overrides.view", "permission_overrides.manage"]);
    api.get.mockResolvedValue({ data: [{ kind: "BUNDLE", code: "ADMIN_RECORDS", label: "Records", user_id: "u1", full_name: "Asha", email: "a@x", starts_at: null, expires_at: "2027-01-01T00:00:00Z", status: "ACTIVE" }] });
    api.del.mockResolvedValue({});
    await act(async () => { render(<DelegationsPanel />); });
    expect(screen.getByText("Bundle: Records")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Revoke" })); });
    expect(api.del).toHaveBeenCalledWith("/users/u1/bundles/ADMIN_RECORDS");
  });

  test("corrections show only the workflows this account may use", () => {
    permissions = new Set(["attendance.reopen"]);
    render(<MemoryRouter><CorrectionsPanel /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "Attendance" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Employees" })).toBeNull();
  });

  test("import enables Import only after a valid preview", async () => {
    api.get.mockResolvedValue({ data: [{ id: "vehicles", label: "Vehicles", headers: ["Site Code", "Registration Number"] }] });
    api.post.mockResolvedValueOnce({ data: { valid: false, rows: [{ rowNumber: 2, values: { "Site Code": "X" }, errors: ["Unknown or inactive site code, or outside your site."] }] } });
    await act(async () => { render(<ImportsPanel />); });
    fireEvent.change(screen.getByLabelText("Workbook (.xlsx)"), { target: { files: [new File(["x"], "v.xlsx")] } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Preview" })); });
    expect(api.post.mock.calls[0][0]).toBe("/cms/imports/vehicles?mode=preview");
    expect(screen.getByText(/Unknown or inactive site code/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import" }).disabled).toBe(true);
  });
});
