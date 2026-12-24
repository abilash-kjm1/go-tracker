'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  type PlatformPopupData,
  type PlatformTold,
  type PlatformView,
  decidePlatform,
  platformMessage,
  platformTags,
  platformTold,
} from '@/lib/transit/platformRules';
import { formatClock } from '@/lib/transit/time';
import { notify } from './notify';
import { ADDRESS_CHANGED, pushSupported, registerWatch, unregisterWatch } from './pushWatch';

/**
 * "Tell me my platform, and tell me if it changes."
 *
 * Kept in two places on purpose. The server has a copy because GO posts a
 * platform a few minutes before departure, which is when the phone is in a
 * pocket. This phone has one so that, with the app open, the news goes up on
 * the app itself, sooner than the server's next look and whether or not
 * notifications are allowed.
 */

const KEY = 'gotracker:platform-watches:v2';
const EVENT = 'gotracker:platform-watches-changed';
/** The list used to be bare trip numbers, which GO uses again every day. */
const OLD_KEY = 'gotracker:platform-watches:v1';
/** How long after it was due to leave that one is forgotten here. */
const KEEP_MS = 4 * 60 * 60_000;
/** GO's boards say nothing useful further out than this. */
const NEAR_MS = 3 * 60 * 60_000;
const EVERY_MS = 30_000;

export type WatchState = 'unsupported' | 'idle' | 'asking' | 'watching' | 'blocked' | 'failed';

export interface PlatformAlertTarget {
  stopId: string;
  stopName: string;
  tripId?: string;
  tripNumber: string;
  departsAt: string;
  /** "LW 1639", "21 bus". */
  service?: string;
  /** Already posted, and on the rider's screen. Only a change is news then. */
  platform?: string;
}

interface Watch extends PlatformAlertTarget {
  told?: PlatformTold;
  /** Set by starting a trip, so ending the trip ends it. */
  byTrip?: boolean;
}

/** One trip on one day at one stop. The trip id carries the date; the number does not. */
const idOf = (w: { tripId?: string; tripNumber?: string; stopId?: string }) =>
  `${w.tripId ?? w.tripNumber}:${w.stopId}`;

function read(): Watch[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Watch[];
    return Array.isArray(list) ? list.filter((w) => !(Date.now() - Date.parse(w.departsAt) > KEEP_MS)) : [];
  } catch {
    return [];
  }
}

function write(list: Watch[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-40)));
    localStorage.removeItem(OLD_KEY);
  } catch {
    // Storage unavailable; the server still holds the watch.
  }
  window.dispatchEvent(new Event(EVENT));
}

const forget = (ids: Set<string>) => write(read().filter((w) => !ids.has(idOf(w))));

function remember(target: PlatformAlertTarget, byTrip?: boolean) {
  const { platform, ...rest } = target;
  const told = platform ? { platform, at: Date.now() } : undefined;
  write([...read().filter((w) => idOf(w) !== idOf(target)), { ...rest, told, byTrip }]);
}

export function usePlatformAlert(target: PlatformAlertTarget | null) {
  const [state, setState] = useState<WatchState>('unsupported');
  const [durable, setDurable] = useState(true);

  const id = target ? idOf(target) : '';

  useEffect(() => {
    const sync = () => {
      if (!pushSupported()) setState('unsupported');
      else if (Notification.permission === 'denied') setState('blocked');
      else setState(id && read().some((w) => idOf(w) === id) ? 'watching' : 'idle');
    };
    sync();
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, [id]);

  const watch = useCallback(async () => {
    if (!target) return;
    setState('asking');
    const outcome = await registerWatch('platform', target);
    if (Notification.permission !== 'granted') {
      setState(Notification.permission === 'denied' ? 'blocked' : 'idle');
      return;
    }
    if (outcome === 'refused') {
      setState('failed');
      return;
    }
    setDurable(outcome === 'kept');
    remember(target);
  }, [target]);

  const stop = useCallback(async () => {
    if (!target) return;
    forget(new Set([idOf(target)]));
    await unregisterWatch('platform', target.tripNumber, target.stopId);
  }, [target]);

  return { state, durable, watch, stop };
}

/** Watch the platforms a trip leaves from. One the rider set themself is left as it is. */
export function armPlatforms(targets: PlatformAlertTarget[], subscribed: Promise<unknown>) {
  const known = new Set(read().map(idOf));
  const fresh = targets.filter((t) => !known.has(idOf(t)));
  for (const target of fresh) remember(target, true);
  // After the permission question, never as a second one of its own.
  void subscribed.then((subscription) => {
    if (subscription) for (const target of fresh) void registerWatch('platform', target);
  });
}

/** The trip is over, and with it the platforms it asked about. */
export function clearTripPlatforms(tripIds: string[]) {
  const done = read().filter((w) => w.byTrip && w.tripId && tripIds.includes(w.tripId));
  if (!done.length) return;
  forget(new Set(done.map(idOf)));
  for (const w of done) void unregisterWatch('platform', w.tripNumber, w.stopId);
}

const tidy = (name: string) => name.replace(/\s+GO(\s+Bus)?$/i, '');

/**
 * Calls back with platform news while the app is on screen.
 *
 * From the app's own look at the boards every half minute, and from the push
 * the server sends. Whichever is first is shown and the other is swallowed.
 */
export function watchPlatforms(show: (news: PlatformPopupData) => void): () => void {
  let stopped = false;
  let busy = false;

  const settle = (watch: Watch, news: PlatformPopupData) => {
    if (news.say === 'cancelled') return forget(new Set([idOf(watch)]));
    const told = platformTold(news.platform, watch.told, Date.now());
    write(read().map((w) => (idOf(w) === idOf(watch) ? { ...w, told } : w)));
  };

  const look = async () => {
    if (stopped || busy || document.visibilityState !== 'visible' || !navigator.onLine) return;
    const near = read()
      .filter((w) => Date.parse(w.departsAt) - Date.now() < NEAR_MS)
      .slice(0, 8);
    if (!near.length) return;
    busy = true;
    try {
      const query = new URLSearchParams(near.map((w) => ['for', `${w.stopId}~${w.tripNumber}~${w.tripId ?? ''}`]));
      const response = await fetch(`/api/transit/platforms?${query}`);
      if (!response.ok || stopped) return;
      // An answer the worker saved earlier is not what GO is showing now.
      if (response.headers.has('x-gt-cached-at')) return;
      const { data } = (await response.json()) as { data: Array<PlatformView | null> };
      for (const [i, asked] of near.entries()) {
        // Read again: it may have been turned off, or told by a push, meanwhile.
        const watch = read().find((w) => idOf(w) === idOf(asked));
        if (!watch) continue;
        const action = decidePlatform(watch, data[i] ?? undefined, Date.now());
        if (action.do === 'expire') forget(new Set([idOf(watch)]));
        if (action.do !== 'send') continue;
        const { do: _, ...said } = action;
        const tags = platformTags(said, watch.tripNumber, watch.stopId, watch.told);
        const news: PlatformPopupData = {
          ...said,
          where: tidy(watch.stopName),
          service: `${watch.service ?? `service ${watch.tripNumber}`} at ${formatClock(watch.departsAt)}`,
          url: watch.tripId ? `/trips/${encodeURIComponent(watch.tripId)}` : `/stations/${watch.stopId}`,
          tag: tags.tag,
          tripId: watch.tripId,
          tripNumber: watch.tripNumber,
          stopId: watch.stopId,
        };
        settle(watch, news);
        show(news);
        void notify({ ...platformMessage(news, news), ...tags, url: news.url });
      }
    } catch {
      // Offline or upstream trouble; there is another look in half a minute.
    } finally {
      busy = false;
    }
  };

  const onPush = (event: MessageEvent) => {
    if (event.data?.type !== 'gotracker:platform') return;
    const news = event.data.popup as PlatformPopupData;
    // A commute's push names the train and not the stop.
    const watch = read().find((w) => (news.stopId ? idOf(w) === idOf(news) : w.tripId === news.tripId));
    // Already up on this screen, or already seen on it.
    const known = news.say !== 'cancelled' && watch?.told?.platform === news.platform;
    if (!known) {
      if (watch) settle(watch, news);
      show(news);
    }
    event.ports[0]?.postMessage(known ? 'known' : 'shown');
  };

  // The server would go on writing to the address this phone used to have.
  const onNewAddress = () => {
    for (const { told, ...watch } of read()) {
      if (Date.parse(watch.departsAt) < Date.now()) continue;
      void registerWatch('platform', { ...watch, platform: told?.platform });
    }
  };

  const timer = setInterval(look, EVERY_MS);
  const soon = setTimeout(look, 1500);
  document.addEventListener('visibilitychange', look);
  window.addEventListener(ADDRESS_CHANGED, onNewAddress);
  navigator.serviceWorker?.addEventListener('message', onPush);
  navigator.serviceWorker?.startMessages?.();
  return () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(soon);
    document.removeEventListener('visibilitychange', look);
    window.removeEventListener(ADDRESS_CHANGED, onNewAddress);
    navigator.serviceWorker?.removeEventListener('message', onPush);
  };
}
