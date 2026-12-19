import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../../core/api/client.js", () => ({ apiClient: api }));
const { OverviewPanel } = await import("./OverviewPanel.jsx");

afterEach(cleanup);

test("shows server-reported values and labels unbuilt or unverified parts honestly", async () => {
  api.get.mockResolvedValue({ data: {
    revision: { backend: "abc123", environment: "production" },
    database: { ready: false, latestMigration: "m53", expectedMigration: "m54" },
    storage: { provider: "supabase", verified: false },
    notifications: { whatsapp: "simulated / not configured", queue: [{ channel: "SYSTEM", status: "FAILED", n: 2 }] },
    modules: { counts: { ENABLED: 14, NOT_IMPLEMENTED: 6, DISABLED: 2 }, total: 22 },
    privilegedAccounts: [{ role: "CEO", total: 1, withMfa: 0 }, { role: "IT_MANAGER", total: 0, withMfa: 0 }],
    backups: { status: "not_implemented" },
    securityEvents: [],
    warnings: [{ level: "danger", text: "The database is not ready for this backend revision." }],
    generatedAt: new Date().toISOString(),
  } });
  await act(async () => render(<MemoryRouter><OverviewPanel /></MemoryRouter>));
  expect(screen.getByText("Not ready")).toBeTruthy();
  expect(screen.getByText("Expected m54")).toBeTruthy();
  expect(screen.getByText(/2 failed or uncertain/)).toBeTruthy();
  expect(screen.getByText("Not implemented")).toBeTruthy();
  expect(screen.getByText(/Connectivity isn't tested here/)).toBeTruthy();
  expect(screen.getByText(/The database is not ready/)).toBeTruthy();
  expect(screen.queryByText(/healthy/i)).toBeNull();
});
