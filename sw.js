// Service Worker — GDM Tracker
const CACHE = 'gdm-tracker-v1';
const ASSETS = [
  '/gdm-tracker/',
  '/gdm-tracker/index.html',
  '/gdm-tracker/css/style.css',
  '/gdm-tracker/js/app.js',
  '/gdm-tracker/js/store.js',
  '/gdm-tracker/js/api.js',
  '/gdm-tracker/js/ui.js',
  '/gdm-tracker/js/calendar.js',
  '/gdm-tracker/js/common-foods.js',
  '/gdm-tracker/js/export.js',
  '/gdm-tracker/js/firebase.js',
  '/gdm-tracker/js/pulse-theme.js',
  '/gdm-tracker/js/sw-manager.js',
  '/gdm-tracker/manifest.json',
  '/gdm-tracker/icons/icon-192.png',
  '/gdm-tracker/icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(ASSETS))
  );
  // Don't skip waiting here - let the user explicitly update via the banner
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('message', e => {
  if (e.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', e => {
  // Network first for API calls, cache first for app shell
  const url = new URL(e.request.url);
  const isAPI = url.hostname.includes('usda') ||
                url.hostname.includes('openfoodfacts');

  if (isAPI) {
    // Network only for external APIs — don't cache food search results
    return;
  }

  // Network-first for HTML (always get fresh index.html so SW updates propagate)
  const isHTML = e.request.mode === 'navigate' || e.request.headers.get('accept')?.includes('text/html');

  if (isHTML) {
    e.respondWith(
      fetch(e.request).then(res => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE).then(cache => cache.put(e.request, clone));
        }
        return res;
      }).catch(() => caches.match(e.request))
    );
    return;
  }

  // Cache-first for everything else (JS, CSS, images)
  e.respondWith(
    caches.match(e.request).then(cached => {
      if (cached) return cached;
      return fetch(e.request).then(res => {
        if (res.ok && e.request.url.startsWith(self.location.origin)) {
          const clone = res.clone();
          caches.open(CACHE).then(cache => cache.put(e.request, clone));
        }
        return res;
      });
    })
  );
});
