import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { GovernancePage } from "./GovernancePage.jsx";

const mockListUsers = vi.hoisted(() => vi.fn());
const emptyOverview = { effectivePermissions: [], overrides: [], availableBundles: [], assignedBundles: [] };
const mockGetUserPermissions = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: { effectivePermissions: [], overrides: [], availableBundles: [], assignedBundles: [] } })));
const mockActivateUser = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockDeactivateUser = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockRegenerateTempPassword = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: { temporaryPassword: "Abc123XYZ" } })));
const mockSetUserPermission = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockRemoveUserPermission = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockChangeUserRole = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockAssignUserBundle = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockRemoveUserBundle = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockRevokeUserSessions = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockResetUserPassword = vi.hoisted(() => vi.fn());
const mockRequireUserPasswordChange = vi.hoisted(() => vi.fn());
const mockChangeUserEmail = vi.hoisted(() => vi.fn());

vi.mock("../api.js", () => ({
  listUsers: mockListUsers,
  getUserPermissions: mockGetUserPermissions,
  activateUser: mockActivateUser,
  deactivateUser: mockDeactivateUser,
  regenerateTempPassword: mockRegenerateTempPassword,
  setUserPermission: mockSetUserPermission,
  removeUserPermission: mockRemoveUserPermission,
  changeUserRole: mockChangeUserRole,
  assignUserBundle: mockAssignUserBundle,
  removeUserBundle: mockRemoveUserBundle,
  revokeUserSessions: mockRevokeUserSessions,
  resetUserPassword: mockResetUserPassword,
  requireUserPasswordChange: mockRequireUserPasswordChange,
  changeUserEmail: mockChangeUserEmail,
}));

let mockPermissions = new Set();
const actor = { id: "ceo-1", role: "CEO" };
function hasPermission(...codes) {
  return codes.some((code) => mockPermissions.has(code));
}
vi.mock("../../../core/auth/AuthContext.jsx", () => ({
  useAuth: () => ({ user: actor, hasPermission }),
}));

afterEach(() => {
  cleanup();
  mockListUsers.mockReset();
  mockGetUserPermissions.mockReset().mockResolvedValue({ data: emptyOverview });
  mockActivateUser.mockReset().mockResolvedValue({ data: null });
  mockDeactivateUser.mockReset().mockResolvedValue({ data: null });
  mockRegenerateTempPassword.mockReset().mockResolvedValue({ data: { temporaryPassword: "Abc123XYZ" } });
  mockSetUserPermission.mockReset().mockResolvedValue({ data: null });
  mockRemoveUserPermission.mockReset().mockResolvedValue({ data: null });
  mockChangeUserRole.mockReset().mockResolvedValue({ data: null });
  mockAssignUserBundle.mockReset().mockResolvedValue({ data: null });
  mockRemoveUserBundle.mockReset().mockResolvedValue({ data: null });
  mockPermissions = new Set();
});

const HR_USER = { id: "u1", fullName: "Hana Rahim", email: "hana@test.eset.local", role: "HR", isActive: true };
const CEO_TARGET = { id: "ceo-2", fullName: "Other CEO", email: "ceo2@test.eset.local", role: "CEO", isActive: true };
const UM_USER = { id: "u2", fullName: "Uzma Malik", email: "uzma@test.eset.local", role: "UPPER_MANAGEMENT", isActive: true };

async function renderPage() {
  await act(async () => {
    render(<GovernancePage />);
  });
}

async function selectUser(name) {
  await act(async () => {
    fireEvent.click(screen.getAllByText(name)[0]);
  });
}

describe("GovernancePage user directory", () => {
  test("renders each user's identity, role, and status in both the table and mobile card", async () => {
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();

    expect(screen.getAllByText("Hana Rahim").length).toBe(2);
    expect(screen.getAllByText("hana@test.eset.local").length).toBe(2);
    // The KPI card also has a plain "Active" label, in addition to the
    // table row's and mobile card's status badges.
    expect(screen.getAllByText("Active").length).toBe(3);
  });
});

describe("GovernancePage protected-target behavior", () => {
  test("a CEO target shows no management actions, even for the CEO actor", async () => {
    mockPermissions = new Set(["users.activate", "users.deactivate", "users.update", "permission_overrides.manage", "users.regenerate_temp_password"]);
    mockListUsers.mockResolvedValue({ data: [CEO_TARGET] });
    await renderPage();
    await selectUser("Other CEO");

    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Regenerate temporary password" })).toBeNull();
    expect(screen.queryByLabelText("Role")).toBeNull();
  });

  test("an UPPER_MANAGEMENT target requires users.manage_um to be managed", async () => {
    mockPermissions = new Set(["users.activate", "users.deactivate"]);
    mockListUsers.mockResolvedValue({ data: [UM_USER] });
    await renderPage();
    await selectUser("Uzma Malik");

    expect(screen.queryByRole("button", { name: "Deactivate" })).toBeNull();
  });
});

describe("GovernancePage credential / security-sensitive actions", () => {
  test("Regenerate temporary password is hidden without users.regenerate_temp_password", async () => {
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();
    await selectUser("Hana Rahim");

    expect(screen.queryByRole("button", { name: "Regenerate temporary password" })).toBeNull();
  });

  test("Regenerate temporary password shows the required confirmation text and a one-time reveal that can be dismissed", async () => {
    mockPermissions = new Set(["users.regenerate_temp_password"]);
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();
    await selectUser("Hana Rahim");

    fireEvent.click(screen.getByRole("button", { name: "Regenerate temporary password" }));
    expect(
      screen.getByText(
        "Generate a new temporary password for this first-login account. Any previous temporary credential/session will stop working.",
      ),
    ).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    });

    expect(mockRegenerateTempPassword).toHaveBeenCalledWith("u1");
    expect(screen.getByText("Abc123XYZ")).toBeTruthy();
    expect(screen.getByText(/will not be shown again/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Abc123XYZ")).toBeNull();
  });

  test("selecting a different user clears a previously revealed temporary password", async () => {
    mockPermissions = new Set(["users.regenerate_temp_password"]);
    mockListUsers.mockResolvedValue({ data: [HR_USER, { ...HR_USER, id: "u3", fullName: "Third User", email: "third@test.eset.local" }] });
    await renderPage();
    await selectUser("Hana Rahim");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Regenerate temporary password" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    });
    expect(screen.getByText("Abc123XYZ")).toBeTruthy();

    await selectUser("Third User");
    expect(screen.queryByText("Abc123XYZ")).toBeNull();
  });

  test("Deactivate requires confirmation before calling the API", async () => {
    mockPermissions = new Set(["users.deactivate"]);
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();
    await selectUser("Hana Rahim");

    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    expect(mockDeactivateUser).not.toHaveBeenCalled();
    expect(screen.getByText(/immediately lose access/i)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    });

    expect(mockDeactivateUser).toHaveBeenCalledWith("u1");
  });
});

describe("GovernancePage permission overrides", () => {
  test("GRANT and DENY overrides render with distinct tones, and effective permissions call out granted ones", async () => {
    mockPermissions = new Set(["permission_overrides.manage"]);
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    mockGetUserPermissions.mockResolvedValue({
      data: {
        effectivePermissions: ["employees.view", "employees.create"],
        overrides: [
          { permissionCode: "employees.create", effect: "GRANT", reason: "Delegated" },
          { permissionCode: "gate_pass.approve", effect: "DENY", reason: "Restricted" },
        ],
        availableBundles: [],
        assignedBundles: [],
      },
    });
    await renderPage();
    await selectUser("Hana Rahim");

    expect(await screen.findByText("employees.create · granted")).toBeTruthy();
    expect(screen.getAllByText("GRANT").length).toBeGreaterThan(0);
    expect(screen.getAllByText("DENY").length).toBeGreaterThan(0);
  });
});

describe("GovernancePage capability bundles", () => {
  const procurementBundle = {
    code: "PROCUREMENT_STAFF",
    displayName: "Procurement Staff",
    description: "Site-bound Procurement operations.",
    permissionCodes: ["demand.view", "procurement.site_scope", "procurement.view_prices"],
  };

  test("shows capabilities and confirms assignment without asking the CEO to enter codes", async () => {
    mockPermissions = new Set(["permission_overrides.manage"]);
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    mockGetUserPermissions.mockResolvedValue({ data: { ...emptyOverview, availableBundles: [procurementBundle] } });
    await renderPage();
    await selectUser("Hana Rahim");

    expect(screen.getByText(/procurement\.site_scope/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Assign Procurement Staff" }));
    expect(mockAssignUserBundle).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Assign bundle" })));
    expect(mockAssignUserBundle).toHaveBeenCalledWith("u1", "PROCUREMENT_STAFF", {});
  });

  test("confirms removal and states that unrelated grants are preserved", async () => {
    mockPermissions = new Set(["permission_overrides.manage"]);
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    mockGetUserPermissions.mockResolvedValue({
      data: { ...emptyOverview, availableBundles: [procurementBundle], assignedBundles: [{ code: "PROCUREMENT_STAFF" }] },
    });
    await renderPage();
    await selectUser("Hana Rahim");

    fireEvent.click(screen.getByRole("button", { name: "Remove Procurement Staff" }));
    expect(screen.getByText(/unrelated explicit grants/i)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove bundle" })));
    expect(mockRemoveUserBundle).toHaveBeenCalledWith("u1", "PROCUREMENT_STAFF");
  });
});

// ADV-P2-02: the desktop User directory previously used <tr onClick={...}>
// as its selection control — not focusable, no Enter/Space activation, no
// accessible name. It's now a real <button> inside the identity cell.
describe("GovernancePage desktop User selection is keyboard-operable (ADV-P2-02)", () => {
  test("the desktop selection control is a real native <button>, with an accessible name identifying the User", async () => {
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();

    const control = screen.getByRole("button", { name: "Manage Hana Rahim" });
    expect(control.tagName).toBe("BUTTON");
    expect(control.getAttribute("type")).toBe("button");

    // No stray onClick left on the row itself — the button is the one and
    // only selection control.
    const row = control.closest("tr");
    expect(row.onclick).toBeFalsy();
  });

  test("the selection control is keyboard-focusable (part of the natural tab order)", async () => {
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();

    const control = screen.getByRole("button", { name: "Manage Hana Rahim" });
    expect(control.disabled).toBeFalsy();
    expect(control.tabIndex).toBe(0);
    control.focus();
    expect(document.activeElement).toBe(control);
  });

  // jsdom does not implement browsers' native default-action behavior
  // (real UAs fire a click when Enter/Space is pressed on a focused
  // <button> — that's guaranteed by the HTML spec for this element, not
  // something React/this component implements itself). Dispatching a
  // click is therefore the correct, non-flaky way to prove the SAME
  // activation path Enter/Space would take in a real browser; the
  // preceding test already proves this is a genuine native <button>, so
  // that guarantee applies.
  test("activating the control (the same path Enter/Space/native click all take) selects the User and updates the workspace", async () => {
    mockPermissions = new Set(["users.update"]);
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();

    expect(screen.queryByRole("heading", { name: "Hana Rahim" })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Manage Hana Rahim" }));
    });

    expect(await screen.findByRole("heading", { name: "Hana Rahim" })).toBeTruthy();

    // Tabbing onward reaches the selected User's own controls (e.g. the
    // Role select), not a dead end.
    expect(await screen.findByLabelText("Role")).toBeTruthy();
  });

  test("selected-user visual indication is applied to the correct row", async () => {
    mockListUsers.mockResolvedValue({ data: [HR_USER, UM_USER] });
    mockPermissions = new Set(["users.manage_um"]);
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Manage Hana Rahim" }));
    });

    const hanaRow = screen.getByRole("button", { name: "Manage Hana Rahim" }).closest("tr");
    const uzmaRow = screen.getByRole("button", { name: "Manage Uzma Malik" }).closest("tr");
    expect(hanaRow.className).toMatch(/userRowSelected/);
    expect(uzmaRow.className).not.toMatch(/userRowSelected/);
  });

  test("mobile card selection still works (unchanged button control)", async () => {
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();

    const cardButtons = screen.getAllByRole("button", { name: /Hana Rahim/i });
    // Desktop "Manage Hana Rahim" button + mobile card button, both real
    // buttons, both able to select.
    expect(cardButtons.length).toBeGreaterThanOrEqual(2);

    await act(async () => {
      fireEvent.click(cardButtons[cardButtons.length - 1]);
    });

    expect(await screen.findByRole("heading", { name: "Hana Rahim" })).toBeTruthy();
  });

  test("temporary-password reveal still clears when selecting a different User via the (now-button) desktop control", async () => {
    mockPermissions = new Set(["users.regenerate_temp_password"]);
    mockListUsers.mockResolvedValue({ data: [HR_USER, { ...HR_USER, id: "u3", fullName: "Third User", email: "third@test.eset.local" }] });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Manage Hana Rahim" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Regenerate temporary password" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    });
    expect(screen.getByText("Abc123XYZ")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Manage Third User" }));
    });

    expect(screen.queryByText("Abc123XYZ")).toBeNull();
  });
});

test("role choices use the server delegation ceiling and retain the Site Administrator label", async () => {
  mockPermissions = new Set(["users.update"]);
  mockListUsers.mockResolvedValue({ data: [HR_USER] });
  mockGetUserPermissions.mockResolvedValue({ data: { ...emptyOverview, assignableRoles: ["EMPLOYEE", "ADMIN"] } });
  await renderPage(); await selectUser("Hana Rahim");
  expect(screen.getByRole("option", { name: "Site Administrator" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Upper Management" })).toBeNull();
  expect(screen.queryByRole("option", { name: "Site Manager" })).toBeNull();
});

test("a bundle outside the server delegation ceiling cannot be assigned from the UI", async () => {
  mockPermissions = new Set(["permission_overrides.manage"]);
  mockListUsers.mockResolvedValue({ data: [HR_USER] });
  mockGetUserPermissions.mockResolvedValue({ data: { ...emptyOverview, availableBundles: [{ code: "PROCUREMENT_STAFF", displayName: "Procurement Staff", description: "Operations", permissionCodes: ["procurement.purchase"], canDelegate: false }] } });
  await renderPage(); await selectUser("Hana Rahim");
  expect(screen.queryByRole("button", { name: "Assign Procurement Staff" })).toBeNull();
});

test("users.update remains usable without permission_overrides.view", async () => {
  mockPermissions = new Set(["users.update"]);
  mockListUsers.mockResolvedValue({ data: [HR_USER] });
  mockGetUserPermissions.mockRejectedValue(new Error("Permission overview is not authorized"));
  await renderPage(); await selectUser("Hana Rahim");
  expect(screen.getByRole("option", { name: "Employee" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "HR" })).toBeTruthy();
  await act(async () => fireEvent.change(screen.getByLabelText("Role"), { target: { value: "EMPLOYEE" } }));
  expect(mockChangeUserRole).toHaveBeenCalledWith("u1", "EMPLOYEE");
});

describe("GovernancePage Sign out everywhere (V2.1)", () => {
  const ARCHIVE = { id: "arc", fullName: "Archive Service", email: "archive.service@esdms.invalid", role: "ARCHIVE_SERVICE", isActive: false };

  test("is hidden without users.sessions.revoke", async () => {
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();
    await selectUser("Hana Rahim");
    expect(screen.queryByRole("button", { name: "Sign out everywhere" })).toBeNull();
  });

  test("requires a reason and signs the selected user out", async () => {
    mockPermissions = new Set(["users.sessions.revoke"]);
    mockRevokeUserSessions.mockReset().mockResolvedValue({ data: null });
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();
    await selectUser("Hana Rahim");
    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    const dialog = screen.getByRole("dialog");
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Sign out everywhere" })); });
    expect(mockRevokeUserSessions).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: "Lost laptop" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Sign out everywhere" })); });
    expect(mockRevokeUserSessions).toHaveBeenCalledWith("u1", "Lost laptop");
    expect(screen.getByText("Hana Rahim has been signed out of every device.")).toBeTruthy();
  });

  test("is never offered for CEO or the archive service identity", async () => {
    mockPermissions = new Set(["users.sessions.revoke", "users.activate", "users.deactivate"]);
    mockListUsers.mockResolvedValue({ data: [CEO_TARGET, ARCHIVE] });
    await renderPage();
    for (const name of ["Other CEO", "Archive Service"]) {
      await selectUser(name);
      expect(screen.queryByRole("button", { name: "Sign out everywhere" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Activate" })).toBeNull();
    }
  });
});

describe("GovernancePage account administration (V2.1 Phase B)", () => {
  test("Change email sends the new address with a reason", async () => {
    mockPermissions = new Set(["users.email.change"]);
    mockChangeUserEmail.mockReset().mockResolvedValue({ data: { email: "hana.r@test.eset.local" } });
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();
    await selectUser("Hana Rahim");
    fireEvent.click(screen.getByRole("button", { name: "Change email" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/new email/i), { target: { value: "hana.r@test.eset.local" } });
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: "Name change" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Change email" })); });
    expect(mockChangeUserEmail).toHaveBeenCalledWith("u1", { email: "hana.r@test.eset.local", reason: "Name change" });
  });

  test("Reset password reveals the one-time password; Require password change needs a reason", async () => {
    mockPermissions = new Set(["users.password.reset", "users.require_password_change"]);
    mockResetUserPassword.mockReset().mockResolvedValue({ data: { temporaryPassword: "Temp-One-Time-123" } });
    mockRequireUserPasswordChange.mockReset().mockResolvedValue({ data: null });
    mockListUsers.mockResolvedValue({ data: [HR_USER] });
    await renderPage();
    await selectUser("Hana Rahim");
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    let dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: "Locked out" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Reset password" })); });
    expect(mockResetUserPassword).toHaveBeenCalledWith("u1", "Locked out");
    expect(screen.getByText("Temp-One-Time-123")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Require password change" }));
    dialog = screen.getByRole("dialog");
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Require password change" })); });
    expect(mockRequireUserPasswordChange).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: "Suspected sharing" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Require password change" })); });
    expect(mockRequireUserPasswordChange).toHaveBeenCalledWith("u1", "Suspected sharing");
  });

  test("account actions are hidden without their permissions and for protected identities", async () => {
    mockPermissions = new Set(["users.email.change", "users.password.reset"]);
    mockListUsers.mockResolvedValue({ data: [CEO_TARGET] });
    await renderPage();
    await selectUser("Other CEO");
    expect(screen.queryByRole("button", { name: "Reset password" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change email" })).toBeNull();
  });
});
