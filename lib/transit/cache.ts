import 'server-only';

/**
 * A TTL cache with in-flight request coalescing. One hundred people watching
 * Niagara Falls GO produce one upstream request, not one hundred — and if that
 * request fails we keep serving the last good value, clearly marked as stale.
 *
 * But only a recent one. "Last good" had no age limit, and a server instance
 * can sit idle for hours between visitors: the first feed hiccup after that put
 * a train back where it had been a quarter of an hour before, and a bus back in
 * the terminal it had left. Past the limit there is no value, and callers fall
 * back to the timetable, which is at least true.
 */

/** How many lifetimes a value may outlive its own by when a refresh fails. */
const STALE_LIFETIMES = 12;

/** With a recent value in hand, how long a slow feed may hold a rider up. */
const PATIENCE_MS = 2_500;

interface Entry<T> {
  value: T;
  storedAt: number;
  /** After this it is no longer served, whatever upstream is doing. */
  usableUntil: number;
  /** Set when the most recent refresh failed but we still hold an older value. */
  lastError?: string;
  lastErrorAt?: number;
}

export interface CachedResult<T> {
  value: T;
  /** When the value was actually fetched from upstream. */
  updatedAt: Date;
  ageSeconds: number;
  fromCache: boolean;
  /** Present when the newest refresh attempt failed. */
  error?: string;
}

const store = new Map<string, Entry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();

export interface CacheStats {
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  lastLatencyMs: number | null;
}

const stats: CacheStats = {
  lastSuccessAt: null,
  lastErrorAt: null,
  lastError: null,
  lastLatencyMs: null,
};

export const upstreamStats = (): CacheStats => ({ ...stats });

export function recordUpstream(ok: boolean, latencyMs: number, error?: string) {
  stats.lastLatencyMs = latencyMs;
  if (ok) {
    stats.lastSuccessAt = Date.now();
  } else {
    stats.lastErrorAt = Date.now();
    stats.lastError = error ?? 'unknown error';
  }
}

function usable<T>(key: string, now: number): Entry<T> | undefined {
  const hit = store.get(key) as Entry<T> | undefined;
  return hit && now < hit.usableUntil ? hit : undefined;
}

const asCached = <T>(entry: Entry<T>): CachedResult<T> => ({
  value: entry.value,
  updatedAt: new Date(entry.storedAt),
  ageSeconds: Math.round((Date.now() - entry.storedAt) / 1000),
  fromCache: true,
  error: entry.lastError,
});

export async function cached<T>(
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>,
): Promise<CachedResult<T>> {
  const now = Date.now();
  const hit = usable<T>(key, now);

  if (hit && now - hit.storedAt < ttlSeconds * 1000) {
    return asCached(hit);
  }

  let pending = inFlight.get(key) as Promise<T> | undefined;
  if (!pending) {
    pending = (async () => {
      const started = Date.now();
      try {
        const value = await loader();
        recordUpstream(true, Date.now() - started);
        const storedAt = Date.now();
        store.set(key, {
          value,
          storedAt,
          usableUntil: storedAt + ttlSeconds * 1000 * (1 + STALE_LIFETIMES),
        });
        return value;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        recordUpstream(false, Date.now() - started, message);
        const stale = usable<T>(key, Date.now());
        if (stale) {
          // Keep serving the last good value rather than blanking the app.
          stale.lastError = message;
          stale.lastErrorAt = Date.now();
          throw Object.assign(new Error(message), { staleEntry: stale });
        }
        throw err;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, pending);
  }

  if (hit) {
    // The refresh carries on and the next request gets it.
    pending.catch(() => undefined);
    const slow = await Promise.race([
      pending.then(
        () => false,
        () => false,
      ),
      new Promise<true>((resolve) => setTimeout(resolve, PATIENCE_MS, true)),
    ]);
    if (slow) return asCached(hit);
  }

  try {
    const value = await pending;
    const entry = store.get(key)!;
    return {
      value,
      updatedAt: new Date(entry.storedAt),
      ageSeconds: Math.round((Date.now() - entry.storedAt) / 1000),
      fromCache: false,
    };
  } catch (err) {
    const stale = (err as { staleEntry?: Entry<T> }).staleEntry;
    if (stale) {
      return asCached(stale);
    }
    throw err;
  }
}

/** Last known value for a key if it is recent enough, without a fetch. */
export function peek<T>(key: string): CachedResult<T> | null {
  const hit = usable<T>(key, Date.now());
  return hit ? asCached(hit) : null;
}

export function clearCache() {
  store.clear();
  inFlight.clear();
}
