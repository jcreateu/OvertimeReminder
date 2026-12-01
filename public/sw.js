self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Wakes up the phone even when the screen is turned OFF (Web Push from server.ts)
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: '00:00 남음 🔔 알림!', body: '터치하여 알림 끄기' };
  }

  if (data.type === 'ALARM_DISMISSED') {
    event.waitUntil(
      Promise.all([
        self.registration.getNotifications({ tag: 'overtime-sync-alarm' }),
        self.registration.getNotifications({ tag: 'overtime-webpush-alarm' }),
      ]).then(([listA, listB]) => {
        [...listA, ...listB].forEach((n) => n.close());
      })
    );
    return;
  }

  const title = data.title || '00:00 남음 🔔 알림!';
  const options = {
    body: data.body || '터치하여 알림 끄기 (다음 50분 자동 시작)',
    tag: 'overtime-sync-alarm',
    requireInteraction: true,
    renotify: true,
    silent: false,
    timestamp: Date.now(),
    // 4.4-second strong continuous alarm vibration pattern
    vibrate: [800, 150, 800, 150, 800, 150, 800, 150, 600],
    data: {
      roomCode: data.roomCode || 'SYNC-50',
      actionType: data.type || 'ALARM_RINGING',
    },
    actions: [
      {
        action: 'dismiss',
        title: '알림 끄기 · 다음 50분 시작',
      },
    ],
  };

  event.waitUntil(
    (async () => {
      try {
        // 1) Close any ongoing status-bar text notifications ('overtime-top-bar') first!
        // When another notification from the same origin is active in the shade, Android/Samsung One UI
        // bundles the new alarm notification into a Notification Group and shortens its vibration to a brief "두둑".
        const [topBarList, oldStatusBarList] = await Promise.all([
          self.registration.getNotifications({ tag: 'overtime-top-bar' }),
          self.registration.getNotifications({ tag: 'overtime-status-bar' }),
        ]);
        [...topBarList, ...oldStatusBarList].forEach((n) => n.close());
      } catch {
        // Ignore cleanup errors
      }

      // 2) NEVER call `n.close()` on `overtime-sync-alarm` before `showNotification`!
      // Calling `close()` sends an async `cancelVibration()` IPC in Android NotificationManagerService
      // that races with the new notification and cuts off vibration after ~200ms ("두둑").
      // Calling `showNotification` with the same `tag` and `renotify: true` atomically replaces it
      // and satisfies Chrome's `userVisibleOnly: true` requirement on every push!
      await self.registration.showNotification(title, options);
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  const action = event.action || 'default';
  const tag = event.notification.tag;
  const roomCode = (event.notification.data && event.notification.data.roomCode) || 'SYNC-50';

  if (tag === 'overtime-sync-alarm' || tag === 'overtime-webpush-alarm' || action === 'dismiss') {
    event.notification.close();
  }

  event.waitUntil(
    (async () => {
      // If alarm notification was clicked on lock screen, immediately call server API to dismiss on all devices!
      if (tag === 'overtime-sync-alarm' || tag === 'overtime-webpush-alarm' || action === 'dismiss') {
        try {
          await fetch(`/api/room/${encodeURIComponent(roomCode)}/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'DISMISS_ALARM',
              payload: { memo: '스마트폰 알림창에서 해제' },
              device: {
                deviceId: 'sw-mobile',
                deviceName: '내 스마트폰 (알림창)',
                deviceType: 'mobile',
              },
            }),
          });
        } catch {
          // Ignore network error; client postMessage below will also handle
        }
      }

      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of clientList) {
        client.postMessage({
          type: 'NOTIFICATION_ACTION',
          action,
          tag,
        });
      }

      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
    })()
  );
});
