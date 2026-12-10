// Notification-only service worker for the patient tracker (/tracker).
// Android Chrome can only show notifications through a service worker.
// It deliberately has no fetch handler and caches nothing.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Tapping the notification brings the tracker tab back to the front.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((tabs) => {
      const tracker = tabs.find((tab) => new URL(tab.url).pathname.startsWith('/tracker'));
      if (tracker) return tracker.focus();
      return self.clients.openWindow(event.notification.data?.url || '/tracker');
    })
  );
});
