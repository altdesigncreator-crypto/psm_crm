/**
 * PSM Sale CRM — Service Worker
 * Static asset caching for PWA installability. There is no offline data
 * sync (Supabase requires a live connection), so this only precaches the
 * app shell and serves a stale-while-revalidate strategy for static assets.
 */

// Stamped with a fresh build id on every production build (see
// stampServiceWorkerVersion in vite.config.ts) so this file's bytes always
// differ from whatever's currently installed, guaranteeing the browser
// detects an update on every deploy. This literal only shows up as-is in
// dev, where the build step never runs.
const CACHE_VERSION = 'dev';
const STATIC_CACHE = `static-${CACHE_VERSION}`;
const DYNAMIC_CACHE = `dynamic-${CACHE_VERSION}`;

const PRECACHE_ASSETS = [
  '/', '/index.html', '/favicon.png',
  '/icons/icon-192.png', '/icons/icon-512.png',
  '/icons/icon-maskable-192.png', '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  // __BUILD_ASSETS__ (the build inserts this release's start-up JS/CSS here)
];

// How long a launch waits for a fresh app shell before opening the cached
// one. Without a cap, a stalled network (weak signal, a VPN reconnecting, a
// blocked host) held the app on a blank screen until the request failed.
const NAV_TIMEOUT_MS = 3000;

// No self.skipWaiting() here on purpose. A new version installs in the
// background and then *waits*; the page sees `registration.waiting`, shows
// the update dot/banner, and only when the user taps Update does it post
// {action:'skipWaiting'} (handled below). Activating immediately used to
// swap the worker out from under an open session and force a surprise
// reload — mid-form, mid-call — and raced the "update available" prompt so
// it often never appeared at all. A very first install has no active
// worker to wait on, so it still activates straight away.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE_ASSETS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith('static-') || k.startsWith('dynamic-'))
          .filter((k) => k !== STATIC_CACHE && k !== DYNAMIC_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== 'GET') return;
  if (!url.protocol.startsWith('http')) return;

  // Let Supabase API calls (both direct and via our same-origin proxy) go
  // straight to the network — never cache live auth/REST/storage API traffic
  // in the Service Worker (prevents stale data, auth leakage, and poisoning
  // DYNAMIC_CACHE/STATIC_CACHE with 401/5xx responses).
  if (url.hostname.includes('supabase.co')) return;
  if (url.origin === self.location.origin && url.pathname.startsWith('/supabase-proxy/')) return;

  // App shell (HTML) is network-first: serving it cache-first left users
  // running an old build until the cache version bumped — new features
  // simply never appeared. The cache is only an offline fallback now.
  // It's a single-page app, so every navigation gets the same shell, cached
  // under /index.html. Fresh when the network answers within
  // NAV_TIMEOUT_MS; otherwise the cached shell, while the fresh one still
  // lands in the cache for next time.
  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith((async () => {
      const network = fetch(request).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(STATIC_CACHE).then((cache) => cache.put('/index.html', clone));
        }
        return response;
      });
      const cached = await caches.match('/index.html');
      if (!cached) return network;
      const timedOut = new Promise((resolve) => setTimeout(() => resolve(cached), NAV_TIMEOUT_MS));
      return Promise.race([network.catch(() => cached), timedOut]);
    })());
    return;
  }

  // Build output (/assets/name-<hash>.js|css) never changes under the same
  // name: cache-first and done. Re-downloading it on every launch only
  // competed with the requests the user was waiting for.
  if (url.origin === self.location.origin && url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(STATIC_CACHE).then((cache) => cache.put(request, clone));
        }
        return response;
      }))
    );
    return;
  }

  // Other static files (icons, images): cached copy now, refreshed in the background.
  if (url.pathname.match(/\.(js|css|png|jpg|jpeg|svg|woff2?|ttf|ico)$/)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) {
          fetch(request).then((response) => {
            if (response.ok) {
              caches.open(STATIC_CACHE).then((cache) => cache.put(request, response.clone()));
            }
          }).catch(() => {});
          return cached;
        }
        return fetch(request).then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(DYNAMIC_CACHE).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.action === 'skipWaiting') {
    self.skipWaiting();
  }
});

// Web Push — sent from supabase/functions/banner-messages (action:'send_push')
// via the System Banner Admin. Shows even if the app isn't open.
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }

  const title = payload.title || 'PSM Sale CRM';
  const options = {
    body: payload.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: payload.url || '/' },
    // silent: false is already the Notification API default, but stated
    // explicitly so the OS plays its default notification sound instead of
    // silently relying on that default holding. vibrate only has any
    // effect on devices with vibration hardware (Android) — desktop/iOS
    // silently ignore it, no separate branch needed.
    silent: false,
    vibrate: [200, 100, 200],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(url) && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow ? self.clients.openWindow(url) : undefined;
    })
  );
});
