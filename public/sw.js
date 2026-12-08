'use strict';

// Minimal service worker: cache the app shell so the UI loads instantly,
// but never cache /api/ — matching data must always be live.
const CACHE = 'spotswap-shell-v5';
const SHELL = [
  '/', '/styles.css', '/app.js', '/spotmap.js', '/connecting.js',
  '/vendor/maplibre-gl/maplibre-gl.js', '/vendor/maplibre-gl/maplibre-gl.css',
  '/manifest.webmanifest', '/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Only the app's own files. Map imagery comes from another site and is left
  // to the browser's ordinary cache — keeping every tile here would never stop growing.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
