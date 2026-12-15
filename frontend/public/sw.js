// Manageo Service Worker - v2.0

// PWA CACHING
const CACHE_VERSION = "manageo-v8";
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const DYNAMIC_CACHE = `${CACHE_VERSION}-dynamic`;

const STATIC_ASSETS = [
  "/offline",
  "/manifest.json",
  "/icon-192x192.png",
  "/icon-512x512.png",
  "/apple-icon.png",
  "/favicon-32x32.png",
  "/monochrome-icon.png",
  "/logo.png",
];

const NEVER_CACHE = [
  /\/api\//,
  /\/dashboard/,
  /\/_next\/data\//,
  /\/_next\/webpack-hmr/,
  /\/__nextjs/,
  /\/socket\.io/,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => {
        return cache.addAll(STATIC_ASSETS).catch((err) => {
          console.warn("[SW] Some static assets failed to cache:", err);
        });
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        return Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE && key !== DYNAMIC_CACHE)
            .map((key) => caches.delete(key)),
        );
      })
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== "GET") return;
  if (!url.protocol.startsWith("http")) return;

  // On localhost / development, completely bypass service worker fetch caching
  // so HMR and live reload are never intercepted, while keeping push notification listeners active!
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return;

  if (request.mode === "navigate" && /\/dashboard/.test(url.pathname)) {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match("/offline").then((res) => res || Response.error())
      )
    );
    return;
  }

  const shouldSkip = NEVER_CACHE.some((pattern) => pattern.test(url.pathname));
  if (shouldSkip) return;

  const trimCache = async (cacheName, maxEntries = 60) => {
    try {
      const cache = await caches.open(cacheName);
      const keys = await cache.keys();
      if (keys.length > maxEntries) {
        const excess = keys.length - maxEntries;
        await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
      }
    } catch {}
  };

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && !response.redirected) {
            const clone = response.clone();
            caches
              .open(DYNAMIC_CACHE)
              .then((cache) => cache.put(request, clone))
              .then(() => trimCache(DYNAMIC_CACHE, 60));
          }
          return response;
        })
        .catch(() => {
          return caches
            .match(request)
            .then((cached) => cached || caches.match("/offline"))
            .then((res) => res || Response.error());
        }),
    );
    return;
  }

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            if (response.ok) {
              const clone = response.clone();
              caches
                .open(DYNAMIC_CACHE)
                .then((cache) => cache.put(request, clone))
                .then(() => trimCache(DYNAMIC_CACHE, 60));
            }
            return response;
          })
          .catch(() => Response.error());
      }),
    );
    return;
  }

  if (url.pathname.match(/\.(png|jpg|jpeg|svg|gif|webp|ico|woff|woff2|ttf|otf)$/)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response.ok) {
              const clone = response.clone();
              caches
                .open(DYNAMIC_CACHE)
                .then((cache) => cache.put(request, clone))
                .then(() => trimCache(DYNAMIC_CACHE, 60));
            }
            return response;
          })
          .catch(() => cached || Response.error());
        return cached || networkFetch;
      }),
    );
    return;
  }

  event.respondWith(
    fetch(request).catch(() =>
      caches.match(request).then((cached) => cached || Response.error()),
    ),
  );
});

self.addEventListener("push", (event) => {
  console.log("[SW] Push received");

  if (!event.data) return;

  try {
    let payload = {};
    try {
      payload = event.data.json();
    } catch {
      payload = { notification: { body: event.data.text() } };
    }
    console.log("[SW] Push payload:", payload);

    // Broadcast refresh to any open windows/tabs
    const data = payload.data || {};
    const notification = payload.notification || payload.webpush?.notification || {};
    const isCallPush = data.type === "comm_call" || data.type === "ai_incident";

    // Broadcast refresh to any open windows/tabs & check if user has focused tab for active-thread chat dedupe
    const pushWorkPromise = clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windowClients) => {
        let isViewingSameActiveThread = false;
        const threadId = (data.entityId || "").trim();
        for (const client of windowClients) {
          if (
            client.focused &&
            client.visibilityState === "visible" &&
            data.type === "comm_message" &&
            threadId &&
            typeof client.url === "string" &&
            client.url.includes(threadId)
          ) {
            isViewingSameActiveThread = true;
          }
          client.postMessage({ type: "notification-refresh" });
        }

        if (isViewingSameActiveThread) {
          return;
        }

        const title = notification.title || data.title || "New Notification";
        const targetUrl =
          notification.data?.url ||
          data.url ||
          data.link ||
          payload.fcmOptions?.link ||
          payload.webpush?.fcmOptions?.link ||
          payload.webpush?.notification?.data?.url ||
          "/dashboard";

        const rawTag = String(data.notificationId || data.entityId || "").trim();
        const tag = rawTag || `manageo-${Date.now()}`;
        const options = {
          body: notification.body || data.body || "",
          icon: notification.icon || data.icon || "/icon-192x192.png",
          badge: notification.badge || data.badge || "/monochrome-icon.png",
          tag,
          timestamp: Date.now(),
          renotify: true,
          requireInteraction: isCallPush,
          vibrate: isCallPush ? [300, 120, 300, 120, 300] : [200, 100, 200],
          data: { url: targetUrl },
        };

        return self.registration.showNotification(title, options).catch(() =>
          self.registration.showNotification(title, {
            body: options.body,
            icon: "/icon-192x192.png",
            tag,
            data: { url: targetUrl },
          })
        );
      })
      .catch(() => {});

    event.waitUntil(pushWorkPromise);
  } catch (err) {
    console.error("[SW] Push event error:", err);
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification.data?.url || "/dashboard";
  const urlToOpen = new URL(rawUrl, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const windowClients = await clients.matchAll({ type: "window", includeUncontrolled: true });
      // 1. If an exact tab/window is already open to this URL, focus it
      for (let client of windowClients) {
        if (client.url === urlToOpen && "focus" in client) {
          return client.focus();
        }
      }
      // 2. If any client window from the same origin is open, focus then navigate
      for (let client of windowClients) {
        if (client.url.startsWith(self.location.origin) && "focus" in client) {
          await client.focus().catch(() => {});
          if ("navigate" in client) {
            return client.navigate(urlToOpen).catch(() =>
              clients.openWindow ? clients.openWindow(urlToOpen) : undefined
            );
          }
          return;
        }
      }
      // 3. Otherwise, open a fresh window to the target URL
      if (clients.openWindow) {
        return clients.openWindow(urlToOpen);
      }
    })(),
  );
});
