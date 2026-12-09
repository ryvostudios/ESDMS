import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { moduleForPath } from "./module-paths.js";

const moduleState = vi.hoisted(() => ({ modules: [] }));
vi.mock("./ModuleStatesContext.jsx", async () => {
  const { moduleForPath: forPath } = await import("./module-paths.js");
  return { useModuleStates: () => ({ modules: moduleState.modules, moduleAt: (path) => forPath(moduleState.modules, path), refresh() {} }) };
});
vi.mock("../auth/AuthContext.jsx", () => ({
  useAuth: () => ({ user: { employeeId: "e1" }, hasPermission: () => true }),
}));

const { NavList } = await import("../../app/layout/NavList.jsx");
const { ModuleGuard } = await import("../../app/routing/ModuleUnavailable.jsx");

const MODULES = [
  { id: "gate_pass", name: "Gate Pass", state: "ENABLED", navigation: [{ path: "/gate-passes" }, { path: "/approvals" }, { path: "/guard" }] },
  { id: "workforce", name: "Workforce", state: "ENABLED", navigation: [{ path: "/workforce" }, { path: "/workforce/me" }] },
  { id: "fleet", name: "Fleet", state: "ENABLED", navigation: [{ path: "/fleet/drivers" }] },
];
const withStates = (states) => MODULES.map((m) => ({ ...m, state: states[m.id] ?? "ENABLED" }));

afterEach(cleanup);

describe("moduleForPath", () => {
  test("longest declared prefix wins and unrelated paths map to no module", () => {
    expect(moduleForPath(MODULES, "/gate-passes/123/edit").id).toBe("gate_pass");
    expect(moduleForPath(MODULES, "/guard/verify").id).toBe("gate_pass");
    expect(moduleForPath(MODULES, "/workforce/me").id).toBe("workforce");
    expect(moduleForPath(MODULES, "/workforce-config")).toBeNull();
    expect(moduleForPath(MODULES, "/help")).toBeNull();
  });
});

describe("module-aware navigation and pages", () => {
  test("disabled modules leave the navigation; read-only ones are labelled; others are untouched", () => {
    moduleState.modules = withStates({ gate_pass: "DISABLED", fleet: "READ_ONLY" });
    render(<MemoryRouter><NavList /></MemoryRouter>);
    expect(screen.queryByRole("link", { name: "Gate Passes" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Gate" })).toBeNull();
    expect(screen.getByRole("link", { name: /Drivers/ }).textContent).toMatch(/Read-only/);
    expect(screen.getByRole("link", { name: "Employees" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Help" })).toBeTruthy();
  });

  test("an unavailable module's page explains itself instead of rendering", () => {
    moduleState.modules = withStates({ gate_pass: "MAINTENANCE" });
    render(<MemoryRouter initialEntries={["/gate-passes/9"]}><ModuleGuard><p>page body</p></ModuleGuard></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Gate Pass is unavailable" })).toBeTruthy();
    expect(screen.queryByText("page body")).toBeNull();
  });

  test("read-only pages render with a notice; unrelated pages render normally", () => {
    moduleState.modules = withStates({ fleet: "READ_ONLY", gate_pass: "DISABLED" });
    render(<MemoryRouter initialEntries={["/fleet/drivers"]}><ModuleGuard><p>drivers</p></ModuleGuard></MemoryRouter>);
    expect(screen.getByText("drivers")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/read-only/);
    cleanup();
    render(<MemoryRouter initialEntries={["/workforce/employees"]}><ModuleGuard><p>employees</p></ModuleGuard></MemoryRouter>);
    expect(screen.getByText("employees")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
