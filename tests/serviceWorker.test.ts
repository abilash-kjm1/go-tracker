import { beforeEach, describe, expect, it } from 'vitest';
import { pushBody } from '@/lib/transit/pushMessage';
import { html, js, json, loadServiceWorker, ORIGIN } from './stubs/serviceWorker';

/*
 * The reason this file exists.
 *
 * A production deploy left a returning visitor on the global error boundary:
 *
 *   Refused to execute script from '/_next/static/chunks/1064.<hash>.js'
 *   because its MIME type ('text/plain') is not executable
 *   ChunkLoadError: Loading chunk 1064 failed
 *
 * The asset was on the server; the document asking for it was not from the
 * build that was on the server. The old worker's shell cache was named
 * `gt-shell-v1` whatever the build, and public/sw.js never changed byte for
 * byte, so the worker installed on a visitor's first visit was the worker they
 * kept and the HTML in its cache was the HTML of whatever build they first saw.
 * Unregistering the worker and deleting the caches by hand was the only cure.
 *
 * So: a document is never served from cache while the network can answer it,
 * nothing under /_next/static/ is ever answered with a document, and the shell
 * cache carries the build id so a deploy empties it. And none of that may cost
 * the app its offline shell or its cached timetables.
 */

/** A build of the app: its documents name the chunk hashes of that build. */
function buildOf(id: string) {
  const chunk = `/_next/static/chunks/1064.${id}.js`;
  const pages: Record<string, string> = {
    '/': `<!doctype html><title>GO Tracker</title><script src="${chunk}">`,
    '/map': `<!doctype html><title>Map ${id}</title><script src="${chunk}">`,
    '/stations': `<!doctype html><title>Stations</title><script src="${chunk}">`,
    '/favorites': `<!doctype html><title>Favourites</title><script src="${chunk}">`,
    '/offline': `<!doctype html><title>Offline</title><script src="${chunk}">`,
  };

  return {
    id,
    chunk,
    /** What this deployment answers with. */
    serve(url: string) {
      const { pathname } = new URL(url);
      if (pages[pathname]) return html(pages[pathname]);
      if (pathname === chunk) return js(`/* chunk ${id} */`);
      if (pathname === '/icons/icon.svg') return new Response('<svg/>', { status: 200 });
      if (pathname.startsWith('/api/transit/')) {
        return json({ build: id, departures: [{ line: 'LW', min: 4 }] });
      }
      /*
       * A chunk from an older build is not here any more. Vercel answers an
       * unmatched path with a document, which is the whole trap: if the worker
       * passes that through to a <script> the page dies, and if the worker
       * substitutes its own fallback page it dies the same way.
       */
      return new Response('The page could not be found', {
        status: 404,
        headers: { 'content-type': 'text/plain' },
      });
    },
  };
}

const ONE = buildOf('aaa111');
const TWO = buildOf('bbb222');

const offline = () => undefined;

describe('service worker: a deploy and a returning visitor', () => {
  let storage: ReturnType<typeof loadServiceWorker>['caches'];

  /** The visitor's first visit, on build one, ending online and primed. */
  beforeEach(async () => {
    const first = loadServiceWorker({ build: ONE.id, network: ONE.serve });
    storage = first.caches;
    await first.install();
    await first.activate();
    await first.request('/map', { mode: 'navigate' });
    await first.request(ONE.chunk);
    await first.request('/api/transit/departures?stop=UN');
  });

  it('throws away the previous build’s documents when the new build activates', async () => {
    const next = loadServiceWorker({ build: TWO.id, network: TWO.serve, caches: storage });
    await next.install();
    await next.activate();

    expect((await storage.keys()).sort()).toEqual(['gt-api-v1', `gt-shell-${TWO.id}`]);
  });

  it('serves the new build’s document, not the one it has cached', async () => {
    const next = loadServiceWorker({ build: TWO.id, network: TWO.serve, caches: storage });
    await next.install();
    await next.activate();

    const { response } = await next.request('/map', { mode: 'navigate' });
    const body = await response!.text();
    expect(body).toContain(TWO.chunk);
    expect(body).not.toContain(ONE.chunk);
  });

  // Network-first means network-first even with a perfectly good copy in hand:
  // this is the one that was wrong, and the one that broke the page.
  it('asks the network for a document before looking in the cache', async () => {
    const next = loadServiceWorker({ build: TWO.id, network: TWO.serve, caches: storage });
    await next.install();
    next.networkLog.length = 0;

    await next.request('/map', { mode: 'navigate' });
    expect(next.networkLog).toContain('/map');
  });

  it('lets a chunk that has moved fail as a chunk', async () => {
    const next = loadServiceWorker({ build: TWO.id, network: TWO.serve, caches: storage });
    await next.install();
    await next.activate();

    const { response } = await next.request(ONE.chunk);
    // Passed through untouched: a 404 the loader can retry, not a 200 document
    // the parser will choke on.
    expect(response!.status).toBe(404);
    expect(response!.headers.get('content-type')).not.toContain('html');
  });

  it('never answers a chunk with the offline page', async () => {
    const next = loadServiceWorker({ build: TWO.id, network: TWO.serve, caches: storage });
    await next.install();
    await next.activate();

    const stillOffline = loadServiceWorker({ build: TWO.id, network: offline, caches: storage });
    // The offline document is cached and a navigation would be given it. A
    // script request must be refused instead.
    expect((await stillOffline.request('/map', { mode: 'navigate' })).handled).toBe(true);
    await expect(stillOffline.request('/_next/static/chunks/9.cccc.js')).rejects.toThrow();
  });

  it('keeps the cached timetable across the deploy', async () => {
    const next = loadServiceWorker({ build: TWO.id, network: TWO.serve, caches: storage });
    await next.install();
    await next.activate();

    const grounded = loadServiceWorker({ build: TWO.id, network: offline, caches: storage });
    const { response } = await grounded.request('/api/transit/departures?stop=UN');

    expect(response!.ok).toBe(true);
    expect(await response!.json()).toMatchObject({ departures: [{ line: 'LW', min: 4 }] });
    // Still labelled with its age, so the UI cannot pass it off as live.
    expect(response!.headers.get('x-gt-cached-at')).toBeTruthy();
  });
});

describe('service worker: offline', () => {
  it('serves a cached page, and the offline page for one it has never seen', async () => {
    const online = loadServiceWorker({ build: ONE.id, network: ONE.serve });
    await online.install();
    await online.activate();

    const grounded = loadServiceWorker({ build: ONE.id, network: offline, caches: online.caches });

    const cached = await grounded.request('/map', { mode: 'navigate' });
    expect(await cached.response!.text()).toContain('Map');

    const unknown = await grounded.request('/plan?from=UN', { mode: 'navigate' });
    expect(await unknown.response!.text()).toContain('Offline');
  });

  it('serves the shell’s scripts, so the cached page actually renders', async () => {
    const online = loadServiceWorker({ build: ONE.id, network: ONE.serve });
    await online.install();
    await online.activate();
    await online.request(ONE.chunk);

    const grounded = loadServiceWorker({ build: ONE.id, network: offline, caches: online.caches });
    const { response } = await grounded.request(ONE.chunk);

    expect(response!.ok).toBe(true);
    expect(await response!.text()).toContain(ONE.id);
  });

  it('precaches the shell over the network and not from the HTTP cache', async () => {
    const worker = loadServiceWorker({
      build: ONE.id,
      network: (url, request) => {
        // A precache seeded from the HTTP cache can hand back the documents of
        // the build being replaced, which is the problem all over again.
        // Hashed assets are exempt: their name changes whenever they do.
        const hashed = url.includes('/_next/static/');
        if (!hashed && request.cache !== 'reload') return undefined;
        return ONE.serve(url);
      },
    });
    await worker.install();

    const shell = await worker.caches.open(worker.shellCacheName);
    expect(shell.urls().sort()).toEqual(
      ['/', '/favorites', '/icons/icon.svg', '/map', '/offline', '/stations', ONE.chunk].sort(),
    );
  });

  // The offline page is one nobody opens before they need it, so waiting for a
  // visit to store its scripts left it unable to draw.
  it('stores the scripts of pages that were never opened', async () => {
    const online = loadServiceWorker({ build: ONE.id, network: ONE.serve });
    await online.install();
    await online.activate();

    const grounded = loadServiceWorker({ build: ONE.id, network: offline, caches: online.caches });
    const { response } = await grounded.request(ONE.chunk);
    expect(await response!.text()).toContain(ONE.id);
  });

  it('survives a shell URL that is missing at install time', async () => {
    const worker = loadServiceWorker({
      build: ONE.id,
      network: (url) => (new URL(url).pathname === '/favorites' ? undefined : ONE.serve(url)),
    });
    await worker.install();

    const shell = await worker.caches.open(worker.shellCacheName);
    expect(shell.urls()).toContain('/offline');
    expect(shell.urls()).not.toContain('/favorites');
  });
});

describe('service worker: what it leaves alone', () => {
  it('does not touch another origin, a POST, or an RSC payload', async () => {
    const worker = loadServiceWorker({ build: ONE.id, network: ONE.serve });
    await worker.install();
    await worker.activate();

    expect((await worker.request('https://api.openmetrolinx.test/x')).handled).toBe(false);
    expect((await worker.request('/api/transit/departures', { method: 'POST' })).handled).toBe(
      false,
    );
    expect((await worker.request('/map?_rsc=1a2b3c')).handled).toBe(false);
    expect(ORIGIN).toBe('https://go-tracker.test');
  });
});

/** In the app if it is open, on the lock screen if it is not, and never neither. */
describe('a platform change', () => {
  const news = {
    title: '⚠️ PLATFORM CHANGED: NOW 5',
    body: 'Union',
    tag: 'platform-1639-UN',
    popup: { say: 'changed', platform: 'Platform 5', from: 'Platform 12' },
  };
  const got: unknown[] = [];
  const page = (visibilityState: string, answers: string | false = 'shown') => ({
    visibilityState,
    postMessage: (data: unknown, [port]: MessagePort[]) => {
      got.push(data);
      if (answers) port.postMessage(answers);
      port.close();
    },
  });
  beforeEach(() => void (got.length = 0));

  it('goes up on the app when it is on screen, and is not left in the tray too', async () => {
    const sw = loadServiceWorker({ pages: [page('hidden'), page('visible')] });
    await sw.push(news);
    expect(got).toEqual([{ type: 'gotracker:platform', popup: news.popup }]);
    // Shown all the same, or Safari takes the subscription away.
    expect(sw.notifications).toMatchObject([{ options: { silent: true }, open: false }]);
  });

  it('is a notification when the app is closed or behind something', async () => {
    for (const pages of [[], [page('hidden')]]) {
      const sw = loadServiceWorker({ pages });
      await sw.push(news);
      expect(sw.notifications).toMatchObject([{ title: news.title, options: { renotify: true }, open: true }]);
      expect(sw.notifications[0].options.silent).toBeUndefined();
    }
    expect(got).toEqual([]);
  });

  it('is a notification when the page does not answer', async () => {
    const sw = loadServiceWorker({ pages: [page('visible', false)] });
    await sw.push(news);
    expect(sw.notifications).toMatchObject([{ open: true }]);
  });

  describe('and a stop alert', () => {
    const last = {
      title: '🔴 GET OFF NEXT: BURLINGTON',
      body: '',
      tag: 'stop-t-BU-last',
      replaces: 'stop-t-BU-soon',
      loud: true,
      popup: { kind: 'stop', step: 'next' },
    };

    // An open phone may be on a lap, with nobody looking at it.
    it('sounds even with the app on screen', async () => {
      const sw = loadServiceWorker({ pages: [page('visible')] });
      await sw.push(last);
      expect(got).toEqual([{ type: 'gotracker:stop', popup: last.popup }]);
      expect(sw.notifications).toMatchObject([{ options: { renotify: true }, open: true }]);
      expect(sw.notifications[0].options.silent).toBeUndefined();
    });

    it('does not sound twice when the app has already said it', async () => {
      const sw = loadServiceWorker({ pages: [page('visible', 'known')] });
      await sw.push(last);
      expect(sw.notifications).toMatchObject([{ options: { silent: true }, open: false }]);
    });

    it('clears "5 minutes" away when it is time to get off', async () => {
      const sw = loadServiceWorker();
      await sw.push({ ...last, title: '🟡 5 MIN', tag: last.replaces, replaces: undefined });
      await sw.push(last);
      expect(sw.notifications.map((n) => n.open)).toEqual([false, true]);
    });
  });

  // iOS wakes the worker for each push and shows nothing if it does not manage.
  describe('sent finished, to an iPhone', () => {
    const soon = {
      title: '🟡 5 MIN TO BURLINGTON',
      body: 'Get your things ready.',
      url: '/my-trip',
      tag: 'stop-t-BU-soon',
      loud: true,
      popup: { kind: 'stop', step: 'soon' },
    };
    const last = { ...soon, title: '🔴 GET OFF NEXT: BURLINGTON', tag: 'stop-t-BU-last', replaces: soon.tag };

    it('is up with the app closed, in the server’s own words', async () => {
      const sw = loadServiceWorker();
      await sw.pushFinished(pushBody(soon, ORIGIN));
      await sw.pushFinished(pushBody(last, ORIGIN));
      expect(sw.notifications).toMatchObject([
        { title: soon.title, open: false },
        { title: last.title, options: { body: last.body, navigate: `${ORIGIN}/my-trip` }, open: true },
      ]);
    });

    it('is up even when the worker can do nothing at all', async () => {
      const pages = [page('visible', 'known')];
      const sw = loadServiceWorker({ broken: 'all', pages });
      await sw.pushFinished(pushBody(last, ORIGIN));
      expect(sw.notifications).toMatchObject([{ title: last.title, open: true }]);
    });

    it('makes no second sound when the app has already said it', async () => {
      const sw = loadServiceWorker({ pages: [page('visible', 'known')] });
      await sw.pushFinished(pushBody(last, ORIGIN));
      expect(sw.notifications).toMatchObject([{ title: last.title, options: { silent: true } }]);
    });

    it('is read as data by a browser that does not know the kind', async () => {
      const sw = loadServiceWorker();
      await sw.push(JSON.parse(pushBody(last, ORIGIN)));
      expect(sw.notifications).toMatchObject([{ title: last.title, options: { data: { url: '/my-trip' } } }]);
    });
  });

  // Safari takes the subscription away after a few pushes that end in an error.
  it('is not failed by the tidying up after it', async () => {
    const sw = loadServiceWorker({ broken: 'list' });
    await sw.push({ title: 'x', body: '', tag: 'a', replaces: 'b' });
    expect(sw.notifications).toMatchObject([{ title: 'x', open: true }]);
  });

  it('leaves every other alert a notification', async () => {
    const sw = loadServiceWorker({ pages: [page('visible')] });
    await sw.push({ title: '🔔 BURLINGTON IS NEXT', body: '', tag: 'arrival' });
    expect(got).toEqual([]);
    expect(sw.notifications).toMatchObject([{ open: true }]);
  });
});
