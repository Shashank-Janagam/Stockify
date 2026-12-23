/* PaperBull Service Worker — Native OS & Mobile Push Notifications */

const DEFAULT_ICON = "https://mystockifyassets.blob.core.windows.net/assets/logos/pbbg.png";

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: "PaperBull", body: event.data.text() };
  }

  const title = payload.title || "PaperBull";
  const actions = Array.isArray(payload.actions) && payload.actions.length > 0
    ? payload.actions
    : [
        { action: "view", title: payload.actionLabel || "Open" },
        { action: "dismiss", title: "Dismiss" },
      ];

  const options = {
    body: payload.body || "",
    icon: payload.icon || DEFAULT_ICON,
    badge: payload.badge || DEFAULT_ICON,
    tag: payload.tag || undefined,
    renotify: Boolean(payload.tag),
    timestamp: payload.timestamp || Date.now(),
    requireInteraction: Boolean(payload.requireInteraction),
    vibrate: Array.isArray(payload.vibrate) ? payload.vibrate : [100, 40, 100],
    actions,
    data: {
      url: (payload.data && payload.data.url) || "/dashboard",
      ...(payload.data || {}),
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.action === "dismiss") return;

  const targetUrl = (event.notification.data && event.notification.data.url) || "/dashboard";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          client.focus();
          if ("navigate" in client && targetUrl) {
            return client.navigate(targetUrl);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
