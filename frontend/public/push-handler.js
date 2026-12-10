/* Push display and click handling, imported into the generated service
   worker (vite.config.js workbox.importScripts). The payload carries only
   a generic title and an in-app path; nothing confidential reaches the
   lock screen. Clicks open only same-origin paths. */
function readPushPayload(message) {
  try {
    return message?.json() ?? {};
  } catch {
    return {};
  }
}

self.addEventListener("push", (event) => {
  const data = readPushPayload(event.data);
  const url = typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//") ? data.url : "/notifications";
  event.waitUntil(self.registration.showNotification(data.title || "E-Set DMS", {
    body: data.body || "You have a new notification", icon: "/icon-192.png", badge: "/icon-192.png", data: { url },
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/notifications", self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
    const win = wins.find((w) => new URL(w.url).origin === url.origin);
    if (win) return win.focus().then(() => win.navigate(url.href)).catch(() => self.clients.openWindow(url.href));
    return self.clients.openWindow(url.href);
  }));
});
