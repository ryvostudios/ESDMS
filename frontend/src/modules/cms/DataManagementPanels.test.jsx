import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DataManagementPanel, RetentionPanel } from "./DataManagementPanels.jsx";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: api }));
let role = "CEO";
let permissions = new Set(["data_management.view", "data_management.execute"]);
vi.mock("../../core/auth/AuthContext.jsx", () => ({ useAuth: () => ({ user: { role }, hasPermission: (c) => permissions.has(c) }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); role = "CEO"; permissions = new Set(["data_management.view", "data_management.execute"]); });

const overview = { operations: [], evidence: [], modules: ["activity", "gate_pass"], confirmations: { RETENTION_PURGE: "DELETE PERMANENTLY", MODULE_RESET: "RESET MODULE", FULL_RESET: "RESET ALL OPERATIONAL DATA", PURGE_RECORDS: "DELETE PERMANENTLY" } };
function mockGets() {
  api.get.mockImplementation((p) => Promise.resolve({ data: p === "/cms/data-operations" ? overview : [] }));
}

describe("Data Management Center (V2.1 Phase E)", () => {
  test("a blocked preview explains why and offers no run button", async () => {
    mockGets();
    api.post.mockResolvedValueOnce({ data: { id: "op1", kind: "MODULE_RESET", plan: { tables: [{ table: "notification_outbox", rows: 3 }], files: 0, blockers: ["No verified full backup from the last 24 hours. Run and verify a backup first."] } } });
    await act(async () => { render(<DataManagementPanel />); });
    fireEvent.change(screen.getByLabelText("Operation"), { target: { value: "MODULE_RESET" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Preview" })); });
    expect(api.post).toHaveBeenCalledWith("/cms/data-operations/preview", expect.objectContaining({ kind: "MODULE_RESET", scope: { module: "activity" } }));
    expect(screen.getByRole("alert").textContent).toMatch(/verified full backup/);
    expect(screen.queryByRole("button", { name: "Run operation" })).toBeNull();
  });

  test("record-level purge previews one record type and explains what is kept", async () => {
    mockGets();
    api.post.mockResolvedValueOnce({ data: { id: "op2", kind: "RETENTION_PURGE", plan: { tables: [{ table: "employees", rows: 2 }], files: 0, blockers: [],
      excluded: { legalHold: 1, dependentRetention: 2, stillReferenced: 0, outsideScope: 0 } } } });
    await act(async () => { render(<DataManagementPanel />); });
    fireEvent.change(screen.getByLabelText("Operation"), { target: { value: "RETENTION_PURGE" } });
    fireEvent.change(screen.getByLabelText("Record type"), { target: { value: "LEAVE" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Preview" })); });
    expect(api.post).toHaveBeenCalledWith("/cms/data-operations/preview", expect.objectContaining({ kind: "RETENTION_PURGE", scope: { recordType: "LEAVE" } }));
    expect(screen.getByText(/1 under legal hold, 2 with related records still inside their retention period/)).toBeTruthy();
  });

  test("a clean preview runs only after the exact confirmation phrase", async () => {
    mockGets();
    api.post
      .mockResolvedValueOnce({ data: { id: "op2", kind: "MODULE_RESET", plan: { tables: [{ table: "notification_outbox", rows: 3 }], files: 0, blockers: [] } } })
      .mockResolvedValueOnce({ data: { status: "COMPLETED", result: { rowsRemoved: 3 } } });
    await act(async () => { render(<DataManagementPanel />); });
    fireEvent.change(screen.getByLabelText("Operation"), { target: { value: "MODULE_RESET" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Preview" })); });
    const run = screen.getByRole("button", { name: "Run operation" });
    expect(run.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Type "RESET MODULE"/), { target: { value: "RESET MODULE" } });
    await act(async () => { fireEvent.click(run); });
    expect(api.post).toHaveBeenLastCalledWith("/cms/data-operations/op2/execute", { confirmation: "RESET MODULE" });
    expect(screen.getByText(/3 record\(s\) removed/)).toBeTruthy();
  });

  test("the full operational reset is offered to the CEO only", async () => {
    role = "IT_MANAGER";
    mockGets();
    await act(async () => { render(<DataManagementPanel />); });
    expect(screen.queryByRole("option", { name: /Full operational reset/ })).toBeNull();
  });
});

describe("Retention & Legal Holds (V2.1 Phase E)", () => {
  test("approves a retention period with a stated basis", async () => {
    api.get.mockResolvedValue({ data: { recordTypes: ["EMPLOYEE_DOCUMENT"], policies: [], holds: [] } });
    api.post.mockResolvedValue({ data: {} });
    await act(async () => { render(<RetentionPanel />); });
    expect(screen.getByText("No approved retention policies.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Keep for/), { target: { value: "84" } });
    fireEvent.change(screen.getByLabelText(/^Basis/), { target: { value: "Board resolution 12/2026" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Approve policy" })); });
    expect(api.post).toHaveBeenCalledWith("/cms/retention/policies", { recordType: "EMPLOYEE_DOCUMENT", retentionMonths: 84, basis: "Board resolution 12/2026" });
  });
});
