/* My Marimo service worker: network-only pass-through.
 * Present so Chrome/Edge accept the site as an installable PWA and create a
 * proper app shortcut with the manifest icon. Deliberately caches nothing so
 * upgrades and API responses never go stale.
 */
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(event.request));
});
