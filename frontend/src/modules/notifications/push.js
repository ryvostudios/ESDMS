import { notificationsApi } from "../../core/api/notifications.js";

// Browser push (opt-in, per device). Permission is only ever requested from
// a user's click, never on page load.
export const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function keyBytes(base64url) {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration() {
  return navigator.serviceWorker.getRegistration();
}

export async function currentSubscription() {
  if (!pushSupported()) return null;
  return (await registration())?.pushManager.getSubscription() ?? null;
}

export async function enablePush(publicKey) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(permission === "denied" ? "Notifications are blocked for this site in your browser settings." : "Permission wasn't given.");
  const reg = await registration();
  if (!reg) throw new Error("The app isn't installed as a web app in this browser yet. Reload the page and try again.");
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  const json = sub.toJSON();
  await notificationsApi.subscribe({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth }, label: navigator.userAgentData?.platform || "This browser" });
}

// On sign-out and "turn off on this device": the server forgets this
// endpoint for the user, then the browser drops it. Best effort — sign-out
// never waits on it failing.
export async function releaseThisDevice() {
  try {
    const sub = await currentSubscription();
    if (!sub) return;
    await notificationsApi.unsubscribe(sub.endpoint).catch(() => {});
    await sub.unsubscribe();
  } catch {
    // Push isn't available here; nothing to release.
  }
}
