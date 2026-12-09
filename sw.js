// Offline cache so the app opens instantly at the field. Bump VERSION on each deploy.
const VERSION = 'baserace-v11';
const CORE = ['./', 'index.html', 'styles.css', 'app.js', 'race.js', 'sync.js', 'config.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  // cache:'reload' skips the browser's HTTP cache so a new version never caches stale files.
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Never cache Supabase API/realtime traffic.
  if (url.hostname.endsWith('supabase.co') || url.hostname.endsWith('supabase.in')) return;
  // App files: network first (so updates arrive), cache as fallback.
  // CDN library: cache first.
  const cdn = url.hostname === 'cdn.jsdelivr.net';
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    if (cdn) {
      const hit = await cache.match(e.request);
      if (hit) return hit;
    }
    try {
      // App files: always check with the server (GitHub Pages caches for 10 minutes otherwise).
      // (A navigation request can't be copied with options, so fetch its URL instead.)
      const res = cdn ? await fetch(e.request)
        : await fetch(e.request.mode === 'navigate' ? e.request.url : e.request, { cache: 'no-cache' });
      if (res.ok && (cdn || url.origin === location.origin)) cache.put(e.request, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(e.request, { ignoreSearch: url.origin === location.origin });
      if (hit) return hit;
      throw err;
    }
  })());
});
