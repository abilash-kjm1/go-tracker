'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiEnvelope, DataFreshness } from '@/lib/transit/types';

/** What the data is, or that the first answer has not arrived yet. */
export type Freshness = DataFreshness | 'checking';

export interface LiveState<T> {
  data: T | null;
  meta: ApiEnvelope<T>['meta'] | null;
  error: string | null;
  loading: boolean;
  /** Freshness after accounting for fetch failures and the browser being offline. */
  freshness: Freshness;
  refresh: () => void;
}

interface Options {
  /** Poll interval in ms. 0 disables polling. */
  intervalMs?: number;
  enabled?: boolean;
}

/**
 * The last answer to each URL, so going back to a board shows it at once and
 * refreshes underneath instead of starting again from grey boxes. Short-lived:
 * past this age an old board is worse than a moment's wait for a new one.
 */
const recent = new Map<string, { at: number; body: ApiEnvelope<unknown> }>();
const RECENT_MS = 90_000;

function recall<T>(url: string | null): ApiEnvelope<T> | null {
  const hit = url ? recent.get(url) : undefined;
  return hit && Date.now() - hit.at < RECENT_MS ? (hit.body as ApiEnvelope<T>) : null;
}

function keep(url: string, body: ApiEnvelope<unknown>) {
  recent.delete(url);
  recent.set(url, { at: Date.now(), body });
  if (recent.size > 40) recent.delete(recent.keys().next().value!);
}

/**
 * Polls one of our API routes. Pauses while the tab is hidden and while the
 * browser is offline, and keeps the last payload on screen (clearly labelled)
 * rather than blanking the UI when a refresh fails.
 */
export function useTransit<T>(url: string | null, { intervalMs = 0, enabled = true }: Options = {}) {
  // Kept with the URL it answers. Data used to outlive the question, so a new
  // journey was headed with its own two stations over the last one's trains
  // until the reply came in.
  const [answer, setAnswer] = useState<{ url: string; body: ApiEnvelope<T> } | null>(() => {
    const body = recall<T>(url);
    return url && body ? { url, body } : null;
  });
  const [failure, setFailure] = useState<{ url: string; message: string } | null>(null);
  const [loading, setLoading] = useState(Boolean(url && enabled));
  const abortRef = useRef<AbortController | null>(null);
  const urlRef = useRef(url);
  urlRef.current = url;

  const load = useCallback(async () => {
    const target = urlRef.current;
    if (!target) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      // No `cache: 'no-store'`: the API answers `max-age=0` so the browser always
      // revalidates, and forcing a bypass would also defeat the CDN in front of it.
      const res = await fetch(target, { signal: controller.signal });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
      keep(target, body);
      setAnswer({ url: target, body });
      setFailure(null);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setFailure({ url: target, message: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      // An aborted request has been replaced by another that is still loading.
      if (abortRef.current === controller) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!url || !enabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void load();

    if (!intervalMs) return;

    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      timer ??= setInterval(() => {
        if (document.visibilityState === 'visible' && navigator.onLine) void load();
      }, intervalMs);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void load();
        start();
      } else stop();
    };

    start();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      abortRef.current?.abort();
    };
  }, [url, enabled, intervalMs, load]);

  const online = useOnline();

  const body = answer && answer.url === url ? answer.body : recall<T>(url);
  const data = body?.data ?? null;
  const meta = body?.meta ?? null;
  const error = failure && failure.url === url ? failure.message : null;

  // Nothing back yet is not the same as nothing available. Every screen used to
  // open on a red "live data unavailable" until its first reply came in.
  let freshness: Freshness = meta?.freshness ?? 'checking';
  if (!online && data) freshness = 'stale';
  if (error && !data) freshness = 'unavailable';
  if (error && data) freshness = 'stale';

  return { data, meta, error, loading, freshness, refresh: load } satisfies LiveState<T>;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** Re-renders on a timer so countdowns stay honest between polls. */
export function useTicker(ms = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
