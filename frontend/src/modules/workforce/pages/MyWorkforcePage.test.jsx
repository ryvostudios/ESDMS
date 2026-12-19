import { describe, test, expect, vi, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MyWorkforcePage } from "./MyWorkforcePage.jsx";

const emptyList = vi.hoisted(() => () => Promise.resolve({ data: [] }));
const getMyLeaveMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: [] })));
const cancelMyLeaveMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const submitMyLeaveMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: null })));
const listLeaveTypesMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ data: [{ id: "type-1", name: "Annual" }] })));

vi.mock("../../leave/api.js", () => ({
  leaveApi: { mine: () => Promise.resolve({ data: [] }), myBalances: () => Promise.resolve({ data: [] }), types: () => Promise.resolve({ data: [] }) },
}));
vi.mock("../../rotation/api.js", async (importOriginal) => ({
  ...(await importOriginal()),
  rotationApi: { mine: () => Promise.resolve({ data: { entitlement: { setup: "NOT_ENROLLED" } } }) },
}));

vi.mock("../api.js", () => ({
  getMyProfile: () =>
    Promise.resolve({
      data: {
        completion: { percent: 50, missingCoreFields: [], missingCustomFields: [] },
        personalDetails: {},
        emergencyContacts: [],
        customFieldValues: [],
        employee: { full_legal_name: "Test Employee", employee_code: "EMP-1", status: "ACTIVE" },
      },
    }),
  getMyPhotoBlob: vi.fn(() => Promise.reject(new Error("No photo"))),
  removeMyEmergencyContact: vi.fn(),
  listCustomFieldsSelf: emptyList,
  getMyDocuments: emptyList,
  getMyDocumentRequests: emptyList,
  listDocumentTypesSelf: emptyList,
  uploadMyDocument: vi.fn(),
  getMyDocumentBlob: vi.fn(),
  listLeaveTypes: listLeaveTypesMock,
  getMyLeave: getMyLeaveMock,
  submitMyLeave: submitMyLeaveMock,
  cancelMyLeave: cancelMyLeaveMock,
  getMyCompensation: () => Promise.resolve({ data: null }),
  getMyRotation: () => Promise.resolve({ data: null }),
  getMyContracts: emptyList,
  getMyContractBlob: vi.fn(),
}));

let mockUser = { employeeId: "employee-1" };
let mockPermissions = new Set();
vi.mock("../../../core/auth/AuthContext.jsx", () => ({
  useAuth: () => ({
    user: mockUser,
    hasPermission: (...codes) => codes.some((code) => mockPermissions.has(code)),
  }),
}));

afterEach(() => {
  cleanup();
  mockUser = { employeeId: "employee-1" };
  mockPermissions = new Set();
  getMyLeaveMock.mockReset().mockResolvedValue({ data: [] });
  cancelMyLeaveMock.mockReset().mockResolvedValue({ data: null });
  submitMyLeaveMock.mockReset().mockResolvedValue({ data: null });
  listLeaveTypesMock.mockReset().mockResolvedValue({ data: [{ id: "type-1", name: "Annual" }] });
});

async function renderPage() {
  await act(async () => {
    render(<MyWorkforcePage />);
  });
}

describe("MyWorkforcePage self-service capability decoupling (ESDMS-018)", () => {
  test("only profile.self.view -> Profile tab is accessible", async () => {
    mockPermissions = new Set(["profile.self.view"]);
    await renderPage();

    expect(screen.getByRole("button", { name: "Profile" })).toBeTruthy();
    expect(screen.getByText(/profile 50% complete/i)).toBeTruthy();
  });

  test("leave capability without profile.self.view -> My Workforce and Leave are accessible", async () => {
    mockPermissions = new Set(["leave.self.view"]);
    await renderPage();

    expect(screen.queryByText(/my workforce unavailable/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Leave" })).toBeTruthy();
  });

  test("document capability without profile.self.view -> My Workforce and Documents are accessible", async () => {
    mockPermissions = new Set(); // Documents needs no permission at all, just identity.
    await renderPage();

    expect(screen.queryByText(/my workforce unavailable/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Documents" })).toBeTruthy();
  });

  test("unauthorized Profile remains hidden", async () => {
    mockPermissions = new Set(["leave.self.view"]);
    await renderPage();

    expect(screen.queryByRole("button", { name: "Profile" })).toBeNull();
  });

  test("only authorized child items are shown (Profile and Leave both denied)", async () => {
    mockPermissions = new Set();
    await renderPage();

    expect(screen.queryByRole("button", { name: "Profile" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
    expect(screen.getByRole("button", { name: "Documents" })).toBeTruthy();
    // V2 Phase 4: Rotation is gated by rotation.self.view (an explicit DENY
    // now hides it), like Profile and Leave.
    expect(screen.queryByRole("button", { name: "Rotation" })).toBeNull();
    expect(screen.getByRole("button", { name: "Contracts" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Compensation" })).toBeTruthy();
  });

  test("rotation.self.view shows the Rotation tab", async () => {
    mockPermissions = new Set(["rotation.self.view"]);
    await renderPage();
    expect(screen.getByRole("button", { name: "Rotation" })).toBeTruthy();
  });

  test("no linked Employee record -> My Workforce is unavailable", async () => {
    mockUser = { employeeId: null };
    mockPermissions = new Set(["profile.self.view"]);
    await renderPage();

    expect(screen.getByText(/my workforce unavailable/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Profile" })).toBeNull();
  });

  test("default landing chooses an authorized child instead of forcing Profile", async () => {
    mockPermissions = new Set(["leave.self.view"]); // no profile.self.view
    await renderPage();

    // Documents precedes Leave in tab order and needs no permission, so it
    // is the default landing tab — its content renders without clicking
    // anything, and no Profile-loading/error state blocks it.
    expect(screen.getByText("My documents")).toBeTruthy();
  });
});

// The Leave and Rotation tabs render their own modules' components; their
// permission-gating tests (ADV-P1-03) live in modules/leave/leave.test.jsx
// and modules/rotation/rotation.test.jsx.
