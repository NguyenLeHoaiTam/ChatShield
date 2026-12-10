// Service worker: chỉ để nhận web push (Q16). Không cache gì (app cần mạng để chat).
// Server chỉ push tin ĐÃ DUYỆT cho người không đang xem phòng (DESIGN 8.2 bước 4).

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'ChatShield', body: event.data ? event.data.text() : '' };
  }
  const extra = data.data || {};
  // Trình duyệt bắt buộc hiện notification cho mỗi push (userVisibleOnly), nên luôn hiện.
  // tag theo phòng: tin mới của cùng phòng thay notification cũ thay vì xếp chồng.
  event.waitUntil(
    self.registration.showNotification(data.title || 'ChatShield', {
      body: data.body || 'Tin nhắn mới',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: extra.conversationId ? `conv-${extra.conversationId}` : undefined,
      renotify: Boolean(extra.conversationId),
      data: extra,
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Có tab đang mở app thì dùng lại tab đó: app tự chuyển phòng (không tải lại trang)
      const existing = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (existing) {
        existing.postMessage({ type: 'open', url: event.notification.data?.url || '/' });
        await existing.focus();
        return;
      }
      await self.clients.openWindow(target);
    })()
  );
});
