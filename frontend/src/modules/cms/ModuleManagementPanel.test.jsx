import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: api }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({
  useAuth: () => ({ user: { siteId: "s1" }, hasPermission: (code) => code === "modules.manage" }),
}));
const { ModuleManagementPanel } = await import("./ModuleManagementPanel.jsx");

const overview = {
  companyWideAuthority: true, scopeSiteId: null, history: [],
  modules: [
    { id: "authentication", name: "Authentication", category: "Platform", description: "Sign-in.", core: true, manageable: false, dependsOn: [], dependents: [], companyState: "ENABLED", siteStates: [] },
    { id: "fleet", name: "Fleet", category: "Operations", description: "Drivers.", core: false, manageable: true, dependsOn: [], dependents: ["gate_pass"], companyState: "ENABLED", siteStates: [] },
    { id: "gate_pass", name: "Gate Pass", category: "Operations", description: "Gate.", core: false, manageable: true, dependsOn: ["fleet"], dependents: [], companyState: "ENABLED", siteStates: [], outstandingWork: { label: "open passes", count: 2 } },
    { id: "hse", name: "HSE", category: "Operations", description: "Planned.", core: false, manageable: false, dependsOn: [], dependents: [], companyState: "NOT_IMPLEMENTED", siteStates: [] },
  ],
};

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("ModuleManagementPanel", () => {
  test("only manageable modules get controls; a blocked plan can't be applied", async () => {
    api.get.mockResolvedValue({ data: overview });
    api.post.mockResolvedValue({ data: { valid: false, impacts: [{ moduleId: "fleet", before: "ENABLED", after: "DISABLED", reads: "Not available.", pausedJobs: 0 }], problems: [{ message: "Gate Pass is enabled but needs Fleet to be enabled." }] } });
    await act(async () => render(<ModuleManagementPanel />));
    expect(screen.queryByLabelText("New state for Authentication")).toBeNull();
    expect(screen.queryByLabelText("New state for HSE")).toBeNull();
    expect(screen.getByText(/In progress: 2 open passes/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("New state for Fleet"), { target: { value: "DISABLED" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Review impact" })));
    expect(api.post).toHaveBeenCalledWith("/cms/modules/plan", { changes: [{ moduleId: "fleet", siteId: null, state: "DISABLED" }] });
    expect(screen.getByRole("alert").textContent).toMatch(/needs Fleet/);
    expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull();
  });

  test("a valid plan is applied only with a reason and explicit confirmation", async () => {
    api.get.mockResolvedValue({ data: overview });
    api.post.mockResolvedValue({ data: { valid: true, problems: [], impacts: [{ moduleId: "gate_pass", before: "ENABLED", after: "READ_ONLY", reads: "Records stay visible.", pausedJobs: 0 }] } });
    api.put.mockResolvedValue({ data: {} });
    await act(async () => render(<ModuleManagementPanel />));
    fireEvent.change(screen.getByLabelText("New state for Gate Pass"), { target: { value: "READ_ONLY" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Review impact" })));
    const apply = screen.getByRole("button", { name: "Apply changes" });
    expect(apply.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Quarter-end freeze" } });
    await act(async () => fireEvent.click(apply));
    expect(api.put).toHaveBeenCalledWith("/cms/modules/states", {
      changes: [{ moduleId: "gate_pass", siteId: null, state: "READ_ONLY" }], reason: "Quarter-end freeze", confirmed: true,
    });
  });
});
