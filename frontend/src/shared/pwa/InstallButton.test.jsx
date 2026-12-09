import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";

afterEach(cleanup);
import { InstallButton } from "./InstallButton.jsx";
import { INSTALL_INSTRUCTIONS } from "./install-instructions.js";
import { AppStatusBanner } from "./AppStatusBanner.jsx";
import { initPwaState, resetPwaStateForTests, setUpdateHandler } from "./pwa-state.js";

function fakeWindow({ standalone = false } = {}) {
  const target = new EventTarget();
  target.navigator = { onLine: true };
  target.matchMedia = () => ({ matches: standalone, addEventListener() {} });
  return target;
}

describe("InstallButton", () => {
  beforeEach(() => resetPwaStateForTests());

  test("renders nothing when ESDMS already runs installed", () => {
    initPwaState(fakeWindow({ standalone: true }));
    const { container } = render(<InstallButton />);
    expect(container.innerHTML).toBe("");
  });

  test("uses the browser's native prompt when one is available, without opening instructions", async () => {
    const win = fakeWindow();
    initPwaState(win);
    render(<InstallButton />);
    const event = new Event("beforeinstallprompt", { cancelable: true });
    event.prompt = vi.fn(async () => {});
    event.userChoice = Promise.resolve({ outcome: "accepted" });
    act(() => win.dispatchEvent(event));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Install ESDMS" })));
    expect(event.prompt).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Accepted is not installed: the label says so until appinstalled arrives.
    expect(screen.getByRole("button", { name: "Installing…" }).disabled).toBe(true);
    act(() => win.dispatchEvent(new Event("appinstalled")));
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("without a native prompt it opens accessible, platform-specific instructions", async () => {
    initPwaState(fakeWindow());
    render(<InstallButton variant="nav" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Install ESDMS" })));
    const dialog = screen.getByRole("dialog", { name: "Install ESDMS" });
    expect(dialog).toBeTruthy();
    expect(dialog.querySelectorAll("li").length).toBeGreaterThan(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("every platform has instructions and none claims installation is complete", () => {
    for (const guide of Object.values(INSTALL_INSTRUCTIONS)) {
      expect(guide.steps.length).toBeGreaterThan(0);
      expect(guide.steps.join(" ")).not.toMatch(/installed successfully|installation complete/i);
    }
  });
});

describe("AppStatusBanner", () => {
  beforeEach(() => resetPwaStateForTests());

  test("shows an honest offline notice and a user-initiated update reload", () => {
    const win = fakeWindow();
    initPwaState(win);
    render(<AppStatusBanner />);
    expect(screen.queryByRole("status")).toBeNull();

    act(() => win.dispatchEvent(new Event("offline")));
    expect(screen.getByRole("status").textContent).toMatch(/You.re offline/);

    const apply = vi.fn();
    act(() => setUpdateHandler(apply));
    fireEvent.click(screen.getByRole("button", { name: "Reload to update" }));
    expect(apply).toHaveBeenCalledOnce();
  });
});
