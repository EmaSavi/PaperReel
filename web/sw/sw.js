/* PaperReels service worker (hand-written). the version and precache list below are injected at build time
   by the paperreels-sw plugin in vite.config.ts. Strategy:
   - app shell (hashed assets, index.html, manifest, icons): precached, cache-first
   - navigations: network-first, falling back to the cached shell
   - data/index.json: network-first (cached copy when offline)
   - data/*.json day files: stale-while-revalidate, at most DAY_CAP entries
   - /api/* and every cross-origin request (publisher images): not handled at all */
const VERSION = '__VERSION__';
const SHELL = `pr-shell-${VERSION}`;
const DATA = 'pr-data-v1';
const PRECACHE = __PRECACHE__;
const DAY_CAP = 40;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL).then((cache) => cache.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL, DATA]);
      for (const k of await caches.keys()) if (k.startsWith('pr-') && !keep.has(k)) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

const isIndex = (url) => /\/data\/index\.json$/.test(url.pathname);
const isDay = (url) => /\/data\/[^/]+\.json$/.test(url.pathname);

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]); // oldest first (insertion order)
}

async function networkFirst(request, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = (await cache.match(request)) || (fallbackUrl && (await caches.match(fallbackUrl)));
    if (hit) return hit;
    throw err;
  }
}

async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(DATA);
  const hit = await cache.match(request);
  const update = fetch(request)
    .then(async (res) => {
      if (res.ok) {
        await cache.put(request, res.clone());
        await trim(cache, DAY_CAP + 1); // +1 for index.json
      }
      return res;
    })
    .catch(() => null);
  if (hit) {
    event.waitUntil(update);
    return hit;
  }
  const res = await update;
  return res || Response.error();
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // publisher images etc.: browser handles them
  if (/\/api\//.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, SHELL, new URL('./index.html', self.registration.scope).href));
    return;
  }
  if (isIndex(url)) {
    event.respondWith(networkFirst(request, DATA));
    return;
  }
  if (isDay(url)) {
    event.respondWith(staleWhileRevalidate(request, event));
    return;
  }
  event.respondWith(caches.match(request).then((hit) => hit || fetch(request)));
});
