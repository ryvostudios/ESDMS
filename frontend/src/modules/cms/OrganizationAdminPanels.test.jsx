import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SitesPanel, OptionListsPanel } from "./OrganizationAdminPanels.jsx";

const state = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(() => Promise.resolve({ data: {} })), patch: vi.fn(), del: vi.fn() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: state }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Sites panel (V2.1 Phase C)", () => {
  test("adds a site and archives one after confirmation", async () => {
    state.get.mockResolvedValue({ data: [{ id: "s1", code: "MAIN", name: "Main Site", is_active: true, active_employees: 0, active_users: 0 }] });
    await act(async () => { render(<SitesPanel />); });
    fireEvent.change(screen.getByLabelText(/site code/i), { target: { value: "NORTH" } });
    fireEvent.change(screen.getByLabelText(/site name/i), { target: { value: "North Yard" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add site" })); });
    expect(state.post).toHaveBeenCalledWith("/cms/site-admin", { code: "NORTH", name: "North Yard" });
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" })); });
    expect(state.post).toHaveBeenCalledWith("/cms/site-admin/s1/archive", {});
  });

  test("a refusal from the server stays visible in the dialog", async () => {
    state.get.mockResolvedValue({ data: [{ id: "s1", code: "MAIN", name: "Main Site", is_active: true, active_employees: 3, active_users: 1 }] });
    state.post.mockRejectedValueOnce(new Error("This site still has 3 current employee(s)."));
    await act(async () => { render(<SitesPanel />); });
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" })); });
    expect(within(screen.getByRole("dialog")).getByText(/3 current employee/)).toBeTruthy();
  });
});

describe("Option lists panel (V2.1 Phase C)", () => {
  test("lists options, locks system options and adds a new option with an upper-case code", async () => {
    state.get.mockImplementation((path) => Promise.resolve({ data: path === "/cms/option-lists"
      ? [{ key: "driver_type", label: "Driver types" }]
      : [{ code: "COMPANY", label: "Company", isActive: true, isSystem: true }, { code: "VENDOR", label: "Vendor", isActive: true, isSystem: false }] }));
    await act(async () => { render(<OptionListsPanel />); });
    expect(screen.getByText("Required by D-SET")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(1);
    fireEvent.change(document.getElementById("new-label"), { target: { value: "Agency" } });
    fireEvent.change(document.getElementById("new-code"), { target: { value: "agency" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add option" })); });
    expect(state.post).toHaveBeenCalledWith("/cms/option-lists/driver_type", { code: "AGENCY", label: "Agency" });
  });
});
