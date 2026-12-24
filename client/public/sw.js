// ==============================================================================
// Ngư Dân Quỳnh Lập 3D — Safe Network-First PWA Service Worker
// - Network-First for HTML / JS / CSS so Vercel updates always arrive immediately
// - Cache-First + refresh for static PWA icons & manifest
// - STRICTLY bypasses /api/, /ws/, WebSockets, non-GET, and cross-origin requests (Render backend)
// ==============================================================================

const CACHE_NAME = 'quynhlap-3d-pwa-v1';
const STATIC_ICONS = [
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ICONS))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // 1. NEVER intercept non-GET methods (POST/PUT/DELETE) or WebSocket upgrades
  if (req.method !== 'GET') return;
  if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // 2. NEVER intercept cross-origin requests (Render backend API/WS, STUN, etc.)
  if (url.origin !== self.location.origin) return;

  // 3. NEVER intercept /api/ or /ws/ endpoints
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/api' ||
    url.pathname.startsWith('/ws/') ||
    url.pathname === '/ws' ||
    url.pathname.includes('/ws/')
  ) {
    return;
  }

  // 4. Static PWA icons: Cache-First for instant icon loading
  if (url.pathname.startsWith('/icons/') || url.pathname === '/manifest.json') {
    event.respondWith(
      caches.match(req).then((cached) => {
        const netFetch = fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => undefined);
            }
            return res;
          })
          .catch(() => cached);
        return cached || netFetch;
      }),
    );
    return;
  }

  // 5. Network-First for HTML / JS / CSS / Vite assets so new deploys never get stuck on stale cache
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => undefined);
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate') {
            return caches.match('/');
          }
          return undefined;
        }),
      ),
  );
});
