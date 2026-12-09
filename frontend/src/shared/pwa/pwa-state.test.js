import { describe, test, expect, beforeEach, vi } from "vitest";
import { detectPlatform, initPwaState, isStandalone, promptInstall, resetPwaStateForTests, usePwaState } from "./pwa-state.js";
import { renderHook, act } from "@testing-library/react";

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36",
  winEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0",
  winChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36",
  firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
};

describe("detectPlatform", () => {
  test.each([
    ["iphone", 5, "ios"],
    ["ipad", 5, "ipados"],
    ["macSafari", 0, "macos-safari"],
    ["android", 5, "android"],
    ["winEdge", 0, "edge"],
    ["winChrome", 0, "chromium"],
    ["macChrome", 0, "chromium"],
    ["firefox", 0, "firefox"],
  ])("%s → %s", (key, maxTouchPoints, expected) => {
    expect(detectPlatform({ userAgent: UA[key], maxTouchPoints })).toBe(expected);
  });
});

describe("isStandalone", () => {
  test("detects display-mode standalone and iOS navigator.standalone", () => {
    expect(isStandalone({ matchMedia: () => ({ matches: true }), navigator: {} })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }), navigator: { standalone: true } })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }), navigator: {} })).toBe(false);
  });
});

function fakeWindow({ standalone = false, onLine = true } = {}) {
  const target = new EventTarget();
  target.navigator = { onLine };
  target.matchMedia = () => ({ matches: standalone, addEventListener() {} });
  return target;
}

function installPromptEvent(outcome) {
  const event = new Event("beforeinstallprompt", { cancelable: true });
  event.prompt = vi.fn(async () => {});
  event.userChoice = Promise.resolve({ outcome });
  return event;
}

describe("install lifecycle", () => {
  beforeEach(() => resetPwaStateForTests());

  test("an accepted native prompt is 'installing' until the browser reports appinstalled", async () => {
    const win = fakeWindow();
    initPwaState(win);
    const { result } = renderHook(() => usePwaState());
    const event = installPromptEvent("accepted");
    act(() => win.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true); // no unsolicited browser mini-infobar
    expect(result.current.promptAvailable).toBe(true);

    let outcome;
    await act(async () => { outcome = await promptInstall(); });
    expect(outcome).toBe("accepted");
    expect(event.prompt).toHaveBeenCalledOnce();
    expect(result.current).toMatchObject({ installing: true, installed: false, promptAvailable: false });

    act(() => win.dispatchEvent(new Event("appinstalled")));
    expect(result.current).toMatchObject({ installing: false, installed: true });
  });

  test("a dismissed prompt changes nothing and the event is not reused", async () => {
    const win = fakeWindow();
    initPwaState(win);
    const { result } = renderHook(() => usePwaState());
    act(() => win.dispatchEvent(installPromptEvent("dismissed")));
    await act(async () => { await promptInstall(); });
    expect(result.current).toMatchObject({ installing: false, installed: false, promptAvailable: false });
    expect(await promptInstall()).toBeNull();
  });

  test("standalone launch counts as installed; offline/online events are tracked", () => {
    const win = fakeWindow({ standalone: true, onLine: false });
    initPwaState(win);
    const { result } = renderHook(() => usePwaState());
    expect(result.current).toMatchObject({ installed: true, online: false });
    act(() => win.dispatchEvent(new Event("online")));
    expect(result.current.online).toBe(true);
  });
});
