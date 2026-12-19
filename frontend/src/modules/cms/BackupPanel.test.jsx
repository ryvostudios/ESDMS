import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), getBlob: vi.fn() }));
const perms = vi.hoisted(() => ({ codes: new Set() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: api }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({ useAuth: () => ({ hasPermission: (code) => perms.codes.has(code) }) }));
const { BackupPanel } = await import("./BackupPanel.jsx");

const overview = {
  lastVerified: null, lastRestoreTest: null, lastArchive: null, lastComplete: null, ageDays: null, nextFull: null, timezone: "Asia/Karachi",
  warnings: ["No backup destination is configured, so nothing can be backed up yet.", "No backup has been restore-tested yet. A checksum alone doesn't prove recovery."],
  settings: { retentionDays: 90, minVerifiedPoints: 2, notifyOnFailure: true, archiveReports: [], archiveMaxConfidentiality: "CONFIDENTIAL", revision: 1 },
  schedules: [{ job: "backup.full", cadence: "WEEKLY", weekday: 0, localTime: "02:00", timezone: "Asia/Karachi", enabled: false, revision: 1 }],
  destinations: [],
  runs: [
    { id: "11111111-1111-1111-1111-111111111111", kind: "DATABASE_ONLY", kindLabel: "Database-only backup", status: "FAILED", createdAt: "2026-12-01T00:00:00Z", error: "No destination holds a verified copy.", uploads: [] },
    { id: "22222222-2222-2222-2222-222222222222", kind: "FULL", kindLabel: "Full recovery backup", status: "COMPLETED", verifiedAt: "2026-12-02T00:00:00Z", sizeBytes: 3145728, fileCount: 4, createdAt: "2026-12-02T00:00:00Z", uploads: [{ destination: "Primary", status: "VERIFIED" }] },
  ],
};
const scope = { permissions: [], allowed: ["leave.export"], sites: [{ id: "s1", name: "Main" }], siteId: "s1", reports: [{ id: "leave.balances", title: "Leave balances", confidentiality: "CONFIDENTIAL", available: false }] };

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const mount = async () => {
  api.get.mockImplementation((p) => Promise.resolve({ data: p === "/backup" ? overview : scope }));
  await act(async () => render(<BackupPanel />));
};

describe("BackupPanel", () => {
  test("viewer sees honest status and history, but no controls", async () => {
    perms.codes = new Set(["backup.view"]);
    await mount();
    expect(screen.getByText(/No backup has been restore-tested yet/)).toBeTruthy();
    expect(screen.getByText(/Database only: private files aren't included/)).toBeTruthy();
    expect(screen.getAllByText("None yet", { selector: "span" }).length).toBe(2);
    for (const name of [/Full recovery backup/, "Retry", "Add destination", /Download/, "Save settings"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(api.get).not.toHaveBeenCalledWith("/backup/archive-scope");
  });

  test("IT staff queue, retry and schedule, but can't download recovery packages", async () => {
    perms.codes = new Set(["backup.view", "backup.run", "backup.retry", "backup.configure", "backup.destinations.manage"]);
    api.post.mockResolvedValue({ data: {} });
    api.put.mockResolvedValue({ data: {} });
    await mount();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Full recovery backup" })));
    expect(api.post).toHaveBeenCalledWith("/backup/runs", { kind: "FULL" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
    expect(api.post).toHaveBeenCalledWith("/backup/runs/11111111-1111-1111-1111-111111111111/retry");
    fireEvent.click(screen.getAllByRole("checkbox", { name: "On" })[0]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(api.put).toHaveBeenCalledWith("/backup/schedules/backup.full", expect.objectContaining({ enabled: true, cadence: "WEEKLY", weekday: 0, localTime: "02:00", revision: 1 }));
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
    expect(screen.getByText(/needs permission/)).toBeTruthy();
  });

  test("the CEO downloads an encrypted package", async () => {
    perms.codes = new Set(["backup.view", "backup.recovery.download"]);
    api.getBlob.mockRejectedValue(new Error("Confirm your password"));
    await mount();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Download (encrypted)" })));
    expect(api.getBlob).toHaveBeenCalledWith("/backup/runs/22222222-2222-2222-2222-222222222222/download");
    expect(screen.getByRole("status").textContent).toMatch(/Confirm your password/);
  });
});
