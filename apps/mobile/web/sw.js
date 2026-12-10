/*
 * Offline fallback for the web app shell (spec §24). Same-origin GETs go to the network first and
 * are cached; when the network fails, the cached copy answers, so a student who has opened the app
 * once can reload it (or launch the installed app) offline and keep studying from local data.
 * Online behaviour is unchanged: freshness comes from HTTP revalidation, never from a stale cache
 * (old engine files must not meet a new main.dart.js). API requests are never touched, including
 * `/api/*` on hosts that proxy the API on the app's own origin (demo hosting), and media requests
 * are cross-origin.
 *
 * `tool/web_sw_version.mjs` replaces the build marker below with a hash of the build, so every
 * deploy changes this file: the browser installs the new worker, which drops the old cache.
 */
const CACHE = 'plengo-shell-__PLENGO_BUILD__';

/*
 * The whole app shell is downloaded when this worker installs (owner decision: the web app works
 * offline like the APK), so a screen, font or image the student has not opened yet is still there
 * offline. `tool/web_sw_version.mjs` writes the build's file list here. Flutter loads one CanvasKit
 * build per browser: the Chromium one where `Intl.v8BreakIterator` and `Intl.Segmenter` exist, the
 * full one elsewhere (Safari, Firefox), so only that one is fetched; the others (~20 MB) never are.
 */
const PRECACHE = [] /*__PLENGO_PRECACHE__*/;
const CANVASKIT =
  typeof Intl.v8BreakIterator !== 'undefined' && typeof Intl.Segmenter !== 'undefined'
    ? ['canvaskit/chromium/canvaskit.js', 'canvaskit/chromium/canvaskit.wasm']
    : ['canvaskit/canvaskit.js', 'canvaskit/canvaskit.wasm'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // One missing file must not stop the rest (or the update): it is fetched on first use instead.
      await Promise.allSettled(
        [...PRECACHE, ...(PRECACHE.length ? CANVASKIT : [])].map(async (path) => {
          const response = await fetch(path, { cache: 'reload' });
          if (response.ok) await cache.put(path === 'index.html' ? '/' : path, response);
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  // App navigations are stored under the app root: any deep link falls back to index.html. Static
  // pages (privacy.html, terms.html) keep their own entry.
  const appPage = request.mode === 'navigate' && !/\.html$/.test(url.pathname);
  const key = appPage ? '/' : request;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') await cache.put(key, response.clone());
        return response;
      } catch (err) {
        const cached = await cache.match(key, { ignoreSearch: true });
        if (cached) return cached;
        throw err;
      }
    })(),
  );
});
