// V2.1 Phase A administration controls on the employee record.
import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { EmployeeDetailPage } from "./EmployeeDetailPage.jsx";

const mockGetEmployee = vi.hoisted(() => vi.fn());
const mockChangeEmployeeId = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockWithdrawDocument = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const mockDeleteContractDraft = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
const mockListDocuments = vi.hoisted(() => vi.fn());
const mockListContracts = vi.hoisted(() => vi.fn());

vi.mock("../api.js", () => ({
  getEmployee: mockGetEmployee,
  changeEmployeeId: mockChangeEmployeeId,
  withdrawDocument: mockWithdrawDocument,
  deleteContractDraft: mockDeleteContractDraft,
  listEmployeeDocuments: mockListDocuments,
  listDocumentTypesManage: vi.fn(() => Promise.resolve({ data: [] })),
  listEmployeeContracts: mockListContracts,
  getEmployeeAssignments: vi.fn(() => Promise.resolve({ data: [] })),
  listSites: vi.fn(() => Promise.resolve({ data: [] })),
  listDepartments: vi.fn(() => Promise.resolve({ data: [] })),
  listPositions: vi.fn(() => Promise.resolve({ data: [] })),
  listEmploymentTypes: vi.fn(() => Promise.resolve({ data: [] })),
}));

let mockPermissions = new Set();
vi.mock("../../../core/auth/AuthContext.jsx", () => ({
  useAuth: () => ({ hasPermission: (...codes) => codes.some((code) => mockPermissions.has(code)) }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mockPermissions = new Set();
});

const EMPLOYEE = { id: "e1", fullLegalName: "Test Employee", employeeCode: "EMP-1", revision: 3, status: "ACTIVE", primarySiteId: "s1", hasLogin: false };

async function renderPage() {
  mockGetEmployee.mockResolvedValue({ data: EMPLOYEE });
  mockListDocuments.mockResolvedValue({ data: [{ id: "d1", document_type_id: "t1", document_type_name: "CNIC", version: 2, verification_status: "UPLOADED" }] });
  mockListContracts.mockResolvedValue({ data: [{ id: "c1", contract_number: "EC-1", kind: "ORIGINAL", status: "DRAFT", has_file: false }] });
  render(
    <MemoryRouter initialEntries={["/workforce/employees/e1"]}>
      <Routes><Route path="/workforce/employees/:id" element={<EmployeeDetailPage />} /></Routes>
    </MemoryRouter>,
  );
  await screen.findByText("Test Employee");
}

describe("Change Employee ID", () => {
  test("is hidden without employees.id_change", async () => {
    await renderPage();
    expect(screen.queryByRole("button", { name: "Change Employee ID" })).toBeNull();
  });

  test("validates, then submits the new ID with reason and the record's revision", async () => {
    mockPermissions = new Set(["employees.id_change"]);
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Change Employee ID" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/new employee id/i), { target: { value: "bad id" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Change Employee ID" })); });
    expect(within(dialog).getByRole("alert").textContent).toMatch(/2–30/);
    expect(mockChangeEmployeeId).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/new employee id/i), { target: { value: "EMP-100" } });
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: "HR renumbering" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Change Employee ID" })); });
    expect(mockChangeEmployeeId).toHaveBeenCalledWith("e1", { newEmployeeId: "EMP-100", reason: "HR renumbering", revision: 3 });
  });

  test("a server conflict stays visible in the dialog", async () => {
    mockPermissions = new Set(["employees.id_change"]);
    mockChangeEmployeeId.mockRejectedValueOnce(new Error("This Employee ID is already in use."));
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Change Employee ID" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/new employee id/i), { target: { value: "EMP-2" } });
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: "Duplicate fix" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Change Employee ID" })); });
    expect(within(dialog).getByRole("alert").textContent).toBe("This Employee ID is already in use.");
  });
});

describe("Document withdrawal", () => {
  test("Withdraw needs employee_documents.withdraw and a reason", async () => {
    mockPermissions = new Set(["employee_documents.withdraw"]);
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Documents" }));
    fireEvent.click(await screen.findByRole("button", { name: "Withdraw" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/moves to the Recycle Bin/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/reason/i), { target: { value: "Wrong file" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw" })); });
    expect(mockWithdrawDocument).toHaveBeenCalledWith("e1", "d1", { reason: "Wrong file" });
  });

  test("Withdraw is hidden without the permission", async () => {
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Documents" }));
    await screen.findByText(/CNIC/);
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });
});

describe("Contract draft deletion", () => {
  test("a DRAFT can be deleted after confirmation", async () => {
    mockPermissions = new Set(["contract.edit_draft"]);
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Contracts" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete draft" }));
    const dialog = screen.getByRole("dialog");
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Delete draft" })); });
    expect(mockDeleteContractDraft).toHaveBeenCalledWith("e1", "c1");
  });
});
