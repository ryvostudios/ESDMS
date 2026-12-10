import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  n: { list: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn(), preferences: vi.fn(), savePreferences: vi.fn(), pushConfig: vi.fn(), devices: vi.fn(), removeDevice: vi.fn() },
  a: { list: vi.fn(), summary: vi.fn() },
  ann: { current: vi.fn(), manage: vi.fn(), create: vi.fn(), publish: vi.fn(), archive: vi.fn() },
}));
vi.mock("../../core/api/notifications.js", () => ({ notificationsApi: api.n, actionsApi: api.a, announcementsApi: api.ann, listNotifications: api.n.list }));
const perms = vi.hoisted(() => ({ codes: new Set() }));
vi.mock("../../core/auth/AuthContext.jsx", () => ({ useAuth: () => ({ user: { id: "u1" }, hasPermission: (...c) => c.some((x) => perms.codes.has(x)) }) }));
vi.mock("./push.js", () => ({ pushSupported: () => true, currentSubscription: async () => null, enablePush: vi.fn(), releaseThisDevice: vi.fn() }));

const { NotificationsPage } = await import("./pages/NotificationsPage.jsx");
const { ActionCenterPage } = await import("./pages/ActionCenterPage.jsx");
const { NotificationSettingsPage } = await import("./pages/NotificationSettingsPage.jsx");
const { AnnouncementsPage } = await import("./pages/AnnouncementsPage.jsx");

const wrap = (ui, path = "/") => act(async () => render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>));
afterEach(() => { cleanup(); vi.clearAllMocks(); perms.codes = new Set(); });

describe("notification center", () => {
  test("shows server titles, marks read on request, and only links what's available", async () => {
    api.n.list.mockResolvedValue({ data: [
      { id: "1", title: "A gate pass needs approval", summary: "GP-1", categoryLabel: "Gate Pass", createdAt: "2026-12-01T08:00:00Z", read: false, link: "/gate-passes/1", available: true },
      { id: "2", title: "Gate pass approved", summary: null, categoryLabel: "Gate Pass", createdAt: "2026-12-01T07:00:00Z", read: true, link: null, available: false },
    ], meta: { unread: 1, total: 2, categories: { GATE_PASS: "Gate Pass" } } });
    api.n.markRead.mockResolvedValue({});
    api.n.markAllRead.mockResolvedValue({});
    await wrap(<NotificationsPage />);
    expect(screen.getByText("A gate pass needs approval")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Open" })).toHaveLength(1);
    expect(screen.getByText("This module is currently unavailable.")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Mark read" })));
    expect(api.n.markRead).toHaveBeenCalledWith("1");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Mark all as read" })));
    expect(api.n.markAllRead).toHaveBeenCalled();
  });
});

describe("action center", () => {
  test("lists module work with links, and says when a source couldn't be checked", async () => {
    api.a.summary.mockResolvedValue({ data: { total: 1, providers: [{ id: "gate_pass.approvals", label: "Gate passes awaiting approval", count: 1, error: false }, { id: "x", label: "Broken source", count: null, error: true }], unavailable: [] } });
    api.a.list.mockResolvedValue({ data: { items: [{ id: "gp:1", provider: "gate_pass.approvals", title: "Gate pass GP-1", status: "Awaiting approval", category: "Gate pass approvals", to: "/gate-passes/1", createdAt: "2026-12-01T08:00:00Z" }],
      total: 1, facets: { categories: ["Gate pass approvals"], sites: [], departments: [] }, providerErrors: [{ id: "x", label: "Broken source" }], unavailable: [{ id: "y", label: "Leave requests", module: "leave", state: "DISABLED" }] } });
    await wrap(<ActionCenterPage />, "/actions?provider=gate_pass.approvals");
    expect(screen.getByRole("link", { name: "Gate pass GP-1" }).getAttribute("href")).toBe("/gate-passes/1");
    expect(screen.getByRole("status").textContent).toMatch(/Couldn't check: Broken source/);
    expect(screen.getByText(/Unavailable right now: Leave requests/)).toBeTruthy();
    expect(api.a.list).toHaveBeenCalledWith(expect.objectContaining({ provider: "gate_pass.approvals" }));
    expect(screen.queryByRole("button", { name: /approve/i })).toBeNull();
  });
});

describe("notification settings", () => {
  test("is honest about push, keeps required notices on, and saves only what changed", async () => {
    api.n.preferences.mockResolvedValue({ data: {
      categories: [{ id: "LEAVE", label: "Leave", channels: { IN_APP: true, PUSH: false }, events: [{ type: "LEAVE_INFO_REQUESTED", title: "A question about your request", mandatory: true }] }],
      channels: [{ id: "IN_APP", state: "AVAILABLE" }, { id: "PUSH", state: "NOT_CONFIGURED" }, { id: "EMAIL", label: "Email", state: "NOT_AVAILABLE", note: "Not available yet." }],
      digest: { note: "Digests aren't available yet." },
    } });
    api.n.pushConfig.mockResolvedValue({ data: { configured: false, publicKey: null } });
    api.n.devices.mockResolvedValue({ data: [] });
    api.n.savePreferences.mockResolvedValue({});
    await wrap(<NotificationSettingsPage />);
    expect(screen.getByText(/aren't set up on this server yet/)).toBeTruthy();
    expect(screen.getByText("Always on (required)")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Leave: In the app" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(api.n.savePreferences).toHaveBeenCalledWith([{ key: "category:LEAVE", channel: "IN_APP", enabled: false }]);
  });
});

describe("announcements", () => {
  test("text is shown as text, and publishing tools need the permission", async () => {
    api.ann.current.mockResolvedValue({ data: [{ id: "a1", category: "COMPANY", title: "Site notice", body: "<script>alert(1)</script> hello", priority: "NORMAL", publishAt: "2026-12-01T08:00:00Z" }] });
    await wrap(<AnnouncementsPage />);
    expect(screen.getByText("<script>alert(1)</script> hello")).toBeTruthy();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.queryByText("Publish announcements")).toBeNull();
    expect(api.ann.manage).not.toHaveBeenCalled();
  });

  test("a publisher saves drafts and publishes them", async () => {
    perms.codes = new Set(["announcements.company.publish"]);
    api.ann.current.mockResolvedValue({ data: [] });
    api.ann.manage.mockResolvedValue({ data: [{ id: "d1", category: "COMPANY", title: "Draft one", status: "DRAFT", revision: 1 }] });
    api.ann.publish.mockResolvedValue({});
    await wrap(<AnnouncementsPage />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Publish" })));
    expect(api.ann.publish).toHaveBeenCalledWith("d1", 1);
  });
});
