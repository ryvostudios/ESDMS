import { useSyncExternalStore } from "react";

// One shared, honest view of PWA install/update/connection state for every
// "Install ESDMS" entry point. Nothing here is persisted and nothing is
// claimed that the browser hasn't actually reported:
//   - `installed` is true only in standalone display mode or after the
//     browser's own `appinstalled` event;
//   - `promptAvailable` is true only while the browser has handed us a real
//     `beforeinstallprompt` event (Chromium on desktop/Android);
//   - `installing` follows a user "accept" in the native prompt, until
//     `appinstalled` arrives — it is never reported as finished on its own.

let deferredPrompt = null;
let applyUpdate = null;
let state = {
  installed: false,
  promptAvailable: false,
  installing: false,
  updateReady: false,
  online: true,
};
const listeners = new Set();

function set(patch) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isStandalone(win = globalThis.window) {
  if (!win) return false;
  return Boolean(win.matchMedia?.("(display-mode: standalone)").matches || win.navigator?.standalone === true);
}

// Platform buckets that need different installation instructions. iPadOS
// reports a desktop Mac user agent, so touch support distinguishes it.
export function detectPlatform(nav = globalThis.navigator) {
  const ua = nav?.userAgent || "";
  if (/iPhone|iPod/.test(ua)) return "ios";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1)) return "ipados";
  if (/Android/.test(ua)) return "android";
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Edg\//.test(ua)) return "edge";
  if (/Chrome\/|Chromium\//.test(ua)) return "chromium";
  if (/Macintosh/.test(ua) && /Safari\//.test(ua)) return "macos-safari";
  return "other";
}

// Must run before React renders: Chromium fires `beforeinstallprompt` once,
// early, and only to listeners that already exist.
export function initPwaState(win = globalThis.window) {
  if (!win) return;
  set({ installed: isStandalone(win), online: win.navigator?.onLine !== false });
  win.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    set({ promptAvailable: true });
  });
  win.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    set({ installed: true, installing: false, promptAvailable: false });
  });
  win.addEventListener("online", () => set({ online: true }));
  win.addEventListener("offline", () => set({ online: false }));
  win.matchMedia?.("(display-mode: standalone)").addEventListener?.("change", (event) => {
    if (event.matches) set({ installed: true, installing: false });
  });
}

// Shows the browser's own install prompt. Resolves to the browser-reported
// outcome ("accepted" | "dismissed"), or null when no native prompt exists.
export async function promptInstall() {
  const event = deferredPrompt;
  if (!event) return null;
  deferredPrompt = null; // a prompt event can be used only once
  set({ promptAvailable: false });
  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === "accepted") set({ installing: true });
  return outcome;
}

export function setUpdateHandler(handler) {
  applyUpdate = handler;
  set({ updateReady: true });
}

export function reloadForUpdate() {
  applyUpdate?.();
}

export function usePwaState() {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

// Test-only reset.
export function resetPwaStateForTests() {
  deferredPrompt = null;
  applyUpdate = null;
  state = { installed: false, promptAvailable: false, installing: false, updateReady: false, online: true };
  listeners.forEach((listener) => listener());
}
