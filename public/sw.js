/*
 * GO Tracker service worker.
 *
 * Two rules hold this file together.
 *
 * A document and the hashed assets it names belong to one build and only one
 * build. The HTML Next.js emits points at `/_next/static/chunks/<id>.<hash>.js`,
 * and those paths move every time the app is rebuilt. Serve last week's HTML to
 * somebody and the browser goes looking for chunks that are no longer where that
 * document says they are: the script request comes back as something that is not
 * a script, the page throws a ChunkLoadError before it has drawn anything, and
 * the only way out a visitor has is to know how to clear a service worker. So
 * documents are never served from the cache while the network can answer, and
 * everything that belongs to a build is kept in a cache named after that build
 * and thrown away whole when the next one takes over.
 *
 * Transit data is the opposite: it has to outlive a deploy. The API cache is
 * deliberately not keyed to the build, and when a cached API response is served
 * the `x-gt-cached-at` header tells the UI exactly how old it is so it is never
 * presented as live.
 */

/*
 * Which build this worker belongs to, read from the `?v=` on its own script
 * URL — `self.location` in a worker is the script it was loaded from.
 *
 * This is also what makes a deploy reach an existing visitor at all. The bytes
 * of public/sw.js are identical from one build to the next, so a browser that
 * re-checks it finds no change and keeps the worker it already has, forever.
 * ServiceWorker.tsx registers `/sw.js?v=<build id>`, so the script URL itself
 * changes on every deploy and the browser installs a new worker.
 */
const BUILD = new URL(self.location.href).searchParams.get('v') || 'unversioned';

/* This build's documents and hashed assets. Disposable by design. */
const SHELL_CACHE = `gt-shell-${BUILD}`;

/* Timetables and vehicle positions. Must survive a deploy — see above. */
const API_CACHE = 'gt-api-v1';

const KEEP = [SHELL_CACHE, API_CACHE];

const SHELL_URLS = [
  '/',
  '/map',
  '/stations',
  '/plan',
  '/my-trip',
  '/commute',
  '/favorites',
  '/offline',
  '/icons/icon.svg',
];
const OFFLINE_URL = '/offline';

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

async function precache() {
  const cache = await caches.open(SHELL_CACHE);
  /*
   * `cache: 'reload'` because the HTTP cache may still be holding the documents
   * of the build this one replaces, and a precache that seeds itself from those
   * would hand the stale-HTML problem straight back. One URL that fails must not
   * cost us the whole offline shell either, so they are settled one at a time
   * rather than through addAll, which is all-or-nothing.
   */
  const assets = new Set();
  await Promise.allSettled(
    SHELL_URLS.map(async (url) => {
      const response = await fetch(new Request(url, { cache: 'reload' }));
      if (!response.ok) return;
      const copy = response.clone();
      await cache.put(url, response);
      for (const asset of assetsIn(await copy.text())) assets.add(asset);
    }),
  );

  /*
   * And the scripts, styles and fonts those documents name. Without them a page
   * that had never been opened came out of the cache offline and fell straight
   * over on its first missing chunk — the offline page included, which nobody
   * ever visits before they need it.
   *
   * These come from the HTTP cache when it has them, since a hashed file cannot
   * be out of date, so the page that is open now is not downloaded twice.
   */
  await Promise.allSettled(
    [...assets].map(async (url) => {
      if (await cache.match(url)) return;
      const response = await fetch(url);
      if (response.ok) await cache.put(url, response);
    }),
  );
}

/* Every build asset a document mentions, in a tag or in the data Next inlines. */
function assetsIn(html) {
  const found = html.match(/\/_next\/static\/[\w./%()[\]@~-]+\.(?:js|css|woff2)/g) ?? [];
  const inlined = html.match(/static\/(?:chunks|css|media)\/[\w./%()[\]@~-]+\.(?:js|css|woff2)/g) ?? [];
  return new Set([...found, ...inlined.map((path) => `/_next/${path}`)]);
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // Every shell cache but this build's, and anything else left behind by an
      // older version of this file.
      .then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/transit/')) {
    event.respondWith(networkFirst(request));
    return;
  }

  /*
   * Build output: content-hashed and immutable, so cache-first costs nothing and
   * makes the offline shell genuinely render rather than load a document whose
   * scripts are missing.
   *
   * It is answered here, ahead of every other branch, for one reason: nothing
   * under /_next/static/ may ever be answered with a document. If a chunk cannot
   * be fetched the request has to fail as a chunk — a fallback page returned
   * under a .js URL is what turns one missing asset into a dead screen instead
   * of a retryable ChunkLoadError.
   */
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(assetFirst(request));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(documentNetworkFirst(request));
    return;
  }

  if (url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(assetFirst(request));
    return;
  }

  /*
   * Everything else — RSC payloads, the other API routes — is left to the
   * browser. There is nothing useful to add, and a handler that touches them is
   * a handler that can get them wrong.
   */
});

async function networkFirst(request) {
  const cache = await caches.open(API_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) {
      // Stamp the time so the client can label cached data honestly.
      const body = await response.clone().blob();
      const headers = new Headers(response.headers);
      headers.set('x-gt-cached-at', new Date().toISOString());
      await cache.put(request, new Response(body, { status: response.status, headers }));
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw err;
  }
}

async function documentNetworkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  // Keyed by path, so a page costs one entry however many query strings it is
  // visited with, and so this agrees with what precache() stored.
  const key = new URL(request.url).pathname;
  try {
    const response = await fetch(request);
    /*
     * Only a real document is worth keeping. An error page or a redirect would
     * be a poor thing to hand somebody who is offline, and a redirected response
     * cannot be replayed to a navigation in any case.
     */
    if (response.ok && !response.redirected) {
      cache.put(key, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    return (await cache.match(key)) ?? (await cache.match(OFFLINE_URL)) ?? Response.error();
  }
}

async function assetFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  // No fallback here on purpose: a failure has to surface as a failed asset.
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone()).catch(() => undefined);
  return response;
}

/* A stop alert opens the trip it came from. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification.data && event.notification.data.url;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          if (target && 'navigate' in client) client.navigate(target).catch(() => undefined);
          return client.focus();
        }
      }
      return self.clients.openWindow(target || '/');
    }),
  );
});

/* A platform alert, pushed from the server while the app is closed. */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    data = { title: 'GO Tracker', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(announce(data));
});

/*
 * With the app open in front of somebody, the news also goes up on the app
 * itself. The notification still sounds, because an open phone may be on a lap,
 * being looked at by nobody. Only when the page has already said it is this one
 * put away as soon as it has been shown. It is shown even then: Safari cancels
 * the subscription of an app that is sent a push and shows nothing.
 *
 * Anything not marked `loud` is quiet once the page has it. Everywhere else,
 * and whenever the page does not answer, it is an ordinary notification.
 */
async function announce(data) {
  const answer = data.popup ? await tellPage(data.popup) : '';
  const quiet = answer === 'known' || (answer === 'shown' && !data.loud);
  const tag = data.tag || 'gotracker';
  await self.registration.showNotification(data.title || 'GO Tracker', {
    body: data.body || '',
    tag,
    icon: data.icon || '/icons/icon-192.png?v=2',
    badge: '/icons/icon-192.png?v=2',
    data: { url: data.url || '/' },
    // A silent notification may not also vibrate; asking for both is an error.
    ...(quiet ? { silent: true } : { renotify: true, vibrate: [220, 120, 220] }),
  });
  // "5 min to Burlington" has nothing to add once it is the next stop.
  if (data.replaces) await putAway(data.replaces);
  if (quiet) await putAway(tag);
}

async function putAway(tag) {
  for (const shown of await self.registration.getNotifications({ tag })) shown.close();
}

/**
 * Hand it to the page in front of the rider. 'shown' once it says it is up,
 * 'known' when it had already told them, and nothing when nobody answers.
 */
async function tellPage(popup) {
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const visible = pages.filter((page) => page.visibilityState === 'visible');
  const page = visible.find((p) => p.focused) || visible[0];
  if (!page) return '';
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(''), 1200);
    channel.port1.onmessage = (reply) => {
      clearTimeout(timer);
      resolve(reply.data);
    };
    const type = popup.kind === 'stop' ? 'gotracker:stop' : 'gotracker:platform';
    page.postMessage({ type, popup }, [channel.port2]);
  });
}
