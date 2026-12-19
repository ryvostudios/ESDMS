import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CreateAccountDialog, EditDetailsDialog } from "./AccountDialogs.jsx";

const api = vi.hoisted(() => ({
  userAssignmentOptions: vi.fn(() => Promise.resolve({ data: { sites: [{ id: "s1", name: "Main" }, { id: "s2", name: "North" }], departments: [{ id: "d1", name: "Ops", site_id: "s1" }] } })),
  createUser: vi.fn(() => Promise.resolve({ data: { full_name: "Ali Raza", temporaryPassword: "One-Time-Pass-1" } })),
  changeUserDetails: vi.fn(() => Promise.resolve({ data: {} })),
}));
vi.mock("../api.js", () => api);
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Account dialogs (V2.1 Phase D)", () => {
  test("Create account sends the details and shows the one-time password once", async () => {
    const onCreated = vi.fn();
    await act(async () => { render(<CreateAccountDialog open roleOptions={["EMPLOYEE", "HR"]} onClose={() => {}} onCreated={onCreated} />); });
    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: "Ali Raza" } });
    fireEvent.change(screen.getByLabelText(/sign-in email/i), { target: { value: "ali@example.test" } });
    fireEvent.change(screen.getByLabelText(/department/i), { target: { value: "d1" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create account" })); });
    expect(api.createUser).toHaveBeenCalledWith({ fullName: "Ali Raza", email: "ali@example.test", role: "EMPLOYEE", siteId: "s1", departmentId: "d1" });
    expect(screen.getByText("One-Time-Pass-1")).toBeTruthy();
    expect(onCreated).toHaveBeenCalled();
  });

  test("Edit details requires a reason and sends only a changed site", async () => {
    const onSaved = vi.fn();
    const user = { id: "u1", fullName: "Hana", siteId: "s1", departmentId: "d1" };
    await act(async () => { render(<EditDetailsDialog open user={user} onClose={() => {}} onSaved={onSaved} />); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save details" })); });
    expect(api.changeUserDetails).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: "Hana Rahim" } });
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: "Spelling fix" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save details" })); });
    expect(api.changeUserDetails).toHaveBeenCalledWith("u1", { fullName: "Hana Rahim", departmentId: "d1", reason: "Spelling fix" });
  });
});
