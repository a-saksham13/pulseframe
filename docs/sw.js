const CACHE_NAME = 'pulseframe-static-v18-app-4-2-1-archive-backpressure';
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/app.js',
  './js/ble.js',
  './js/database.js',
  './js/processor.js',
  './js/session-validation.js',
  './js/contact-monitor.js',
  './js/motion.js',
  './js/charts.js',
  './js/data-management.js',
  './js/offline-archive.js',
  './js/archive-import.js',
  './assets/pulseframe.svg',
  './assets/pulseframe-192.png',
  './assets/pulseframe-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
    ))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
      }
      return response;
    }))
  );
});
