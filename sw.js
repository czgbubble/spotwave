const CACHE_NAME = 'spotwave-shell-v21';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css?v=2.12.0',
  './zh-fold.js?v=2.12.0',
  './spotify-client.js?v=2.12.0',
  './local-audio-store.js?v=2.12.0',
  './audio-engine.js?v=2.12.0',
  './app.js?v=2.12.0',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // CRITICAL for iOS Safari background audio: NEVER intercept Range requests,
  // non-GET requests, audio media, or cross-origin API/Worker traffic.
  if (req.method !== 'GET') return;
  if (req.headers.has('range')) return;
  if (req.destination === 'audio' || req.destination === 'video') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/api/')) return;

  event.respondWith(
    fetch(req, { cache: 'no-store' })
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
