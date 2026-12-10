// HO[LO] Desk offline. The build writes this as sw.js and fills in BUILD with its files.
//
// - The app (the page, its scripts, styles and icons) is cached when a version installs, so an
//   installed HO[LO] opens with no network. The fonts the page uses stay in the browser's own cache.
// - The page itself comes from the network whenever it answers, so a new version shows next time;
//   offline it comes from the cache. Hashed files are always served from the cache.
// - Projects (/api) are never cached here: the studio keeps its own copy while it works offline.
//   Samples (/packs) have their own cache, filled by the studio as instruments load.
const BUILD = /* BUILD */ null;
const SHELL = `holo-shell-${BUILD.version}`;
// big files only some devices use (the score's engraver): kept the first time they're fetched
const LAZY = 'holo-lazy';

const at = (path) => new URL(path, self.registration.scope).href;
const shell = new Set(BUILD.shell.map(at));
const lazy = new Set((BUILD.lazy ?? []).map(at));
const shellCache = caches.open(SHELL);
const lazyCache = caches.open(LAZY);

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await shellCache;
      // only look in previous shell caches for reused hashed assets (never scan holo-samples-v1)
      const prevNames = (await caches.keys()).filter((name) => name.startsWith('holo-shell-') && name !== SHELL);
      const prevCaches = await Promise.all(prevNames.map((name) => caches.open(name)));
      const matchPrev = async (url) => {
        for (const prev of prevCaches) {
          const hit = await prev.match(url);
          if (hit) return hit;
        }
        return undefined;
      };
      const queue = [...shell];
      const concurrency = Math.min(6, queue.length);
      const worker = async () => {
        while (queue.length) {
          const url = queue.shift();
          // a hashed file is the same file for as long as it has that name: the last version's copy
          // does, or the browser's own (the page has just loaded most of them). The page, the
          // manifests and the icons keep their names, so those are fetched afresh
          const hashed = url.includes('/assets/');
          const kept = hashed ? await matchPrev(url) : undefined;
          if (kept) {
            await cache.put(url, kept);
            continue;
          }
          const response = await fetch(new Request(url, { cache: hashed ? 'default' : 'reload' }));
          if (!response.ok) throw new Error(`${url}: ${response.status}`);
          await cache.put(url, response);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      for (const name of await caches.keys())
        if (name.startsWith('holo-shell-') && name !== SHELL) await caches.delete(name);
      // an older version's big files go once this one is in charge
      const kept = await lazyCache;
      for (const request of await kept.keys()) if (!lazy.has(request.url)) await kept.delete(request);
      await self.clients.claim();
    })(),
  );
});

async function fresh(url, request, preloadResponse) {
  try {
    let response;
    if (preloadResponse) {
      try {
        response = await preloadResponse;
      } catch {
        // fall through to explicit network fetch
      }
    }
    if (!response) response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) (await shellCache).put(url, response.clone());
    return response;
  } catch {
    const cached = await (await shellCache).match(url);
    if (cached) return cached;
    throw new Error('offline');
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/packs')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fresh(at('./'), request, event.preloadResponse));
    return;
  }
  if (shell.has(url.href)) {
    event.respondWith(
      (async () => {
        const hit = await (await shellCache).match(url.href);
        return hit ?? fetch(request);
      })(),
    );
  } else if (lazy.has(url.href)) {
    event.respondWith(
      (async () => {
        const cache = await lazyCache;
        const hit = await cache.match(url.href);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) await cache.put(url.href, response.clone());
        return response;
      })(),
    );
  }
});
