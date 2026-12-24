/**
 * Runs the real public/sw.js in Node so its routing can be tested.
 *
 * The worker is plain script-global JavaScript, so it is compiled as a function
 * body whose parameters shadow the globals it reaches for. Nothing in sw.js is
 * rewritten or re-implemented here: the file under test is the file that ships.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SOURCE = readFileSync(
  fileURLToPath(new URL('../../public/sw.js', import.meta.url)),
  'utf8',
);

export const ORIGIN = 'https://go-tracker.test';

const href = (input: Request | string) =>
  typeof input === 'string' ? new URL(input, ORIGIN).href : input.url;

const withoutSearch = (url: string) => {
  const parsed = new URL(url);
  parsed.search = '';
  return parsed.href;
};

/** Just enough of the Cache API for the paths sw.js takes through it. */
class FakeCache {
  readonly entries = new Map<string, Response>();

  constructor(private readonly owner: FakeCacheStorage) {}

  async match(request: Request | string, options?: { ignoreSearch?: boolean }) {
    const wanted = href(request);
    const direct = this.entries.get(wanted);
    if (direct) return direct.clone();
    if (!options?.ignoreSearch) return undefined;
    const loose = withoutSearch(wanted);
    for (const [key, value] of this.entries) {
      if (withoutSearch(key) === loose) return value.clone();
    }
    return undefined;
  }

  async put(request: Request | string, response: Response) {
    this.entries.set(href(request), response);
  }

  /** Not used by sw.js, but it is part of the API and all-or-nothing. */
  async addAll(requests: (Request | string)[]) {
    const fetched = await Promise.all(
      requests.map(async (request) => {
        const response = await this.owner.fetch(request);
        if (!response.ok) throw new TypeError('Request failed');
        return [href(request), response] as const;
      }),
    );
    for (const [url, response] of fetched) this.entries.set(url, response);
  }

  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }

  async delete(request: Request | string) {
    return this.entries.delete(href(request));
  }

  /** The URLs held, for assertions. */
  urls() {
    return [...this.entries.keys()].map((url) => new URL(url).pathname + new URL(url).search);
  }
}

class FakeCacheStorage {
  readonly named = new Map<string, FakeCache>();

  /** Set by loadServiceWorker, for cache.addAll. */
  fetch: (request: Request | string) => Promise<Response> = (r) => fetch(r as Request);

  async open(name: string) {
    let cache = this.named.get(name);
    if (!cache) {
      cache = new FakeCache(this);
      this.named.set(name, cache);
    }
    return cache;
  }

  async keys() {
    return [...this.named.keys()];
  }

  async delete(name: string) {
    return this.named.delete(name);
  }

  async has(name: string) {
    return this.named.has(name);
  }
}

export type NetworkHandler = (
  url: string,
  request: Request,
) => Response | Promise<Response> | undefined;

export interface FetchResult {
  /** Whether sw.js called respondWith at all, or left it to the browser. */
  handled: boolean;
  response?: Response;
}

export interface Worker {
  caches: FakeCacheStorage;
  shellCacheName: string;
  install(): Promise<void>;
  activate(): Promise<void>;
  /** Dispatches a fetch event and resolves to what sw.js answered with. */
  request(
    url: string,
    init?: RequestInit & { mode?: string },
  ): Promise<FetchResult>;
  /** Everything fetch() was asked for, in order. */
  networkLog: string[];
  /** Delivers a push and resolves once sw.js has dealt with it. */
  push(data: unknown): Promise<void>;
  /**
   * Delivers a finished notification as iOS 18.4 does: the worker may put up
   * its own instead, and if it shows nothing or fails, what was sent goes up.
   */
  pushFinished(body: string): Promise<void>;
  /** Every notification shown, and whether it is still up. */
  notifications: Array<{ title: string; options: Record<string, unknown>; open: boolean }>;
  claimed: boolean;
  skippedWaiting: boolean;
}

/**
 * @param build the `?v=` the registration would have put on the script URL
 * @param network answers a request; return undefined, or throw, to be offline
 */
export function loadServiceWorker(options: {
  build?: string;
  network?: NetworkHandler;
  caches?: FakeCacheStorage;
  /** Windows the worker can see. */
  /** What the browser fails at: listing what is up, or that and showing more. */
  broken?: 'list' | 'all';
  pages?: Array<{ visibilityState: string; postMessage: (data: unknown, ports: MessagePort[]) => void }>;
} = {}): Worker {
  const build = options.build ?? 'unversioned';
  const cacheStorage = options.caches ?? new FakeCacheStorage();
  const networkLog: string[] = [];
  const listeners = new Map<string, (event: unknown) => void>();

  const worker = {
    caches: cacheStorage,
    shellCacheName: `gt-shell-${build}`,
    networkLog,
    notifications: [] as Worker['notifications'],
    claimed: false,
    skippedWaiting: false,
  } as Worker;

  const fetchStub = async (input: Request | string, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(href(input), init);
    networkLog.push(new URL(request.url).pathname + new URL(request.url).search);
    const answer = await options.network?.(request.url, request);
    if (!answer) throw new TypeError('Failed to fetch');
    return answer;
  };

  /*
   * A worker resolves a relative URL against its own script URL; Node's Request
   * has no base at all and throws on one. sw.js builds `new Request('/offline')`
   * and friends, so it is handed a constructor that knows the origin.
   */
  class ScopedRequest extends Request {
    constructor(input: Request | string, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, ORIGIN).href : input, init);
    }
  }

  const self = {
    location: new URL(`/sw.js?v=${encodeURIComponent(build)}`, ORIGIN),
    addEventListener(type: string, handler: (event: unknown) => void) {
      listeners.set(type, handler);
    },
    skipWaiting: async () => {
      worker.skippedWaiting = true;
    },
    clients: {
      claim: async () => {
        worker.claimed = true;
      },
      matchAll: async () => options.pages ?? [],
      openWindow: async () => null,
    },
    registration: {
      showNotification: async (title: string, shown: Record<string, unknown>) => {
        if (options.broken === 'all') throw new Error('no');
        // The real thing refuses this pair, and a push that shows nothing is
        // how a phone loses its subscription.
        if (shown.silent && shown.vibrate) throw new TypeError('silent and vibrate');
        worker.notifications.push({ title, options: shown, open: true });
      },
      getNotifications: async ({ tag }: { tag: string }) => {
        if (options.broken) throw new Error('no');
        return worker.notifications
          .filter((n) => n.open && n.options.tag === tag)
          .map((n) => ({ close: () => void (n.open = false) }));
      },
    },
  };

  const run = new Function(
    'self',
    'caches',
    'fetch',
    'Response',
    'Request',
    'Headers',
    'URL',
    SOURCE,
  );
  cacheStorage.fetch = fetchStub;
  run(self, cacheStorage, fetchStub, Response, ScopedRequest, Headers, URL);

  const lifecycle = async (type: 'install' | 'activate') => {
    const handler = listeners.get(type);
    if (!handler) throw new Error(`sw.js registered no ${type} listener`);
    const waits: Promise<unknown>[] = [];
    handler({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };

  worker.install = () => lifecycle('install');
  worker.activate = () => lifecycle('activate');

  worker.push = async (data) => {
    const waits: Promise<unknown>[] = [];
    listeners.get('push')!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };

  worker.pushFinished = async (body) => {
    const { title, ...shown } = JSON.parse(body).notification;
    const before = worker.notifications.length;
    const waits: Promise<unknown>[] = [];
    listeners.get('push')!({
      data: null,
      notification: { title, ...shown },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    await Promise.allSettled(waits);
    if (worker.notifications.length === before) worker.notifications.push({ title, options: shown, open: true });
  };

  worker.request = async (url, init = {}) => {
    const handler = listeners.get('fetch');
    if (!handler) throw new Error('sw.js registered no fetch listener');
    const { mode, ...rest } = init;
    const request = new Request(new URL(url, ORIGIN).href, rest);
    // `mode` is read-only on a real Request and cannot be set to 'navigate'
    // from script at all, which is exactly the value under test.
    Object.defineProperty(request, 'mode', { value: mode ?? 'cors' });

    let answered: Promise<Response> | undefined;
    handler({
      request,
      respondWith: (value: Response | Promise<Response>) => {
        answered = Promise.resolve(value);
      },
      waitUntil: () => undefined,
    });

    if (!answered) return { handled: false };
    return { handled: true, response: await answered };
  };

  return worker;
}

export const html = (body: string) =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

export const js = (body: string) =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/javascript' } });

export const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
