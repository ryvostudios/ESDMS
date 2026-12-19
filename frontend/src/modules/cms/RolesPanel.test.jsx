import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: api }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({ useAuth: () => ({ hasPermission: (code) => code === "roles.manage" }) }));
const { RolesPanel } = await import("./RolesPanel.jsx");

const roles = [
  { id: "r-hr", name: "HR", description: "HR", isSystem: true, isProtected: false, isActive: true, fieldAudience: "HR", siteId: null, permissions: ["employees.view"], userCount: 2, editable: false, duplicable: true, revision: 1 },
];
const catalog = [
  { moduleId: "workforce", moduleName: "Workforce", category: "Workforce", permissions: [
    { code: "employees.view", label: "View Employees", help: "Read employee records.", grantable: true, protected: false, reason: null },
    { code: "employees.account.create", label: "Create Employee Logins", help: "", grantable: false, protected: true, reason: "Governance and company-wide authority can only be granted by the CEO." },
  ] },
  { moduleId: "gate_pass", moduleName: "Gate Pass", category: "Operations", permissions: [
    { code: "gate_pass.approve", label: "Approve Gate Passes", help: "", grantable: false, protected: false, reason: "You can only grant permissions you hold yourself." },
  ] },
];
const templates = [{ key: "admin_lead", name: "Admin Lead", description: "No attendance yet.", permissions: ["employees.view", "receiving.view"], grantable: ["employees.view"] }];

function mockApi() {
  api.get.mockImplementation((path) => {
    if (path === "/roles") return Promise.resolve({ data: roles });
    if (path === "/roles/catalog") return Promise.resolve({ data: catalog });
    if (path === "/roles/templates") return Promise.resolve({ data: templates });
    if (path === "/roles/r-hr") return Promise.resolve({ data: { ...roles[0], users: [], history: [] } });
    return Promise.reject(new Error(path));
  });
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("RolesPanel", () => {
  test("system roles are read-only with a duplicate path; reasons explain non-grantable permissions", async () => {
    mockApi();
    await act(async () => render(<RolesPanel />));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /^HR/ })));
    expect(screen.getByText(/System roles are read-only/)).toBeTruthy();
    expect(screen.getByLabelText(/Role name/).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save role" })).toBeNull();
    expect(screen.getByRole("button", { name: "Duplicate" })).toBeTruthy();
  });

  test("a template pre-fills only what the editor may grant, and the role is created with that set", async () => {
    mockApi();
    api.post.mockResolvedValue({ data: { id: "new" } });
    await act(async () => render(<RolesPanel />));
    await act(async () => fireEvent.change(screen.getByLabelText("Start from a template"), { target: { value: "admin_lead" } }));
    expect(screen.getByLabelText(/Role name/).value).toBe("Admin Lead");
    const approve = screen.getByRole("checkbox", { name: /Approve Gate Passes/ });
    expect(approve.disabled).toBe(true);
    expect(screen.getByText("You can only grant permissions you hold yourself.")).toBeTruthy();
    const workforce = screen.getByText("Workforce", { selector: "summary span" }).closest("details");
    expect(within(workforce).getByRole("checkbox", { name: /View Employees/ }).checked).toBe(true);
    expect(within(workforce).getByRole("checkbox", { name: /Create Employee Logins/ }).disabled).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create role" })));
    expect(api.post).toHaveBeenCalledWith("/roles", {
      name: "Admin Lead", description: "No attendance yet.", fieldAudience: "NONE", permissions: ["employees.view"], templateKey: "admin_lead",
    });
  });
});
