'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { notify } from './notify';
import { ADDRESS_CHANGED, registerWatch, unregisterWatch } from './pushWatch';
import {
  type LastSeen,
  type StopPopupData,
  type StopRole,
  decideStop,
  isPlaced,
  replacesTag,
  stopMessage,
  stopNews,
} from '@/lib/transit/stopRules';
import type { TripDetail } from '@/lib/transit/types';

/**
 * "Tell me when this train reaches that stop."
 *
 * Twice: about five minutes out, and again when it is the next stop. Kept in
 * two places, as platform alerts are. The server has a copy for the phone in a
 * pocket, where a web app does not run at all. This phone has one so that, with
 * the app open, it goes up on the app itself, whether or not notifications are
 * allowed.
 */

const KEY = 'gotracker:stop-alerts:v1';
const CHANGED = 'gotracker:stop-alerts-changed';

export interface StopAlert {
  tripId: string;
  stopId: string;
  stopName: string;
  /**
   * What the server needs to watch this stop while the phone is away. Without
   * both of these an alert can only ever fire with the app open, so they are
   * carried on the record rather than looked up again later.
   */
  tripNumber?: string;
  departsAt?: string;
  /** They get off here, change here, or only marked it. */
  role?: StopRole;
  /** Where they get on: nothing is said until it has left there. */
  boardStopId?: string;
  /** What they change to. */
  then?: string;
  /** Set once "five minutes" has been said. The last word is still to come. */
  soonAt?: number;
  /**
   * Whether the server accepted a watch for this stop, and will therefore fire
   * it with the app closed. 'page-only' means the alert exists in this browser
   * and nowhere else — true after a refusal, an outage, or a server with no
   * durable store. It is recorded rather than assumed, because telling someone
   * an alarm is set when it is not is worse than not offering one.
   */
  remote?: 'pending' | 'armed' | 'page-only';
  /** Set once the last word has been said, so it never repeats. */
  firedAt?: number;
}

/**
 * How long after a stop was due that an in-page alert is still worth showing.
 *
 * Reopening the app after a while away used to replay every alert the trip had
 * passed, all at once. A notification for a stop half an hour behind you is
 * noise, so it is marked delivered in silence instead.
 */
const STALE_MS = 10 * 60_000;

const alertKey = (tripId: string, stopId: string) => `${tripId}::${stopId}`;

/** Changes one alert in place, and tells whatever is showing the list. */
function amend(tripId: string, stopId: string, change: Partial<StopAlert>) {
  const key = alertKey(tripId, stopId);
  write(read().map((a) => (alertKey(a.tripId, a.stopId) === key ? { ...a, ...change } : a)));
  // The hook re-reads on this, so a page already showing the list updates.
  window.dispatchEvent(new Event(CHANGED));
}

/** Records how a stop's alert actually ended up. */
const markRemote = (tripId: string, stopId: string, remote: StopAlert['remote']) =>
  amend(tripId, stopId, { remote });

/** On their way to the server now. A second go would only race the first. */
const arming = new Set<string>();

/** Hands an alert to the server, and records honestly whether it took it. */
function armRemote(alert: StopAlert) {
  const { tripId, stopId, stopName, tripNumber, departsAt, role, boardStopId, then } = alert;
  const key = alertKey(tripId, stopId);
  // Without these there is nothing for the server to match on.
  if (!tripNumber || !departsAt) {
    markRemote(tripId, stopId, 'page-only');
    return;
  }
  arming.add(key);
  void registerWatch('arrival', {
    stopId,
    stopName,
    tripId,
    tripNumber,
    departsAt,
    role,
    boardStopId,
    then,
    soon: Boolean(alert.soonAt) || undefined,
  }).then((outcome) => {
    arming.delete(key);
    markRemote(tripId, stopId, outcome === 'kept' ? 'armed' : 'page-only');
  });
}

/**
 * Offers the server every alert it does not have yet.
 *
 * An alert set before notifications were allowed is turned down, and stayed
 * turned down: the rider then tapped Allow, was told their alerts would reach
 * a locked phone, and not one of them had been sent anywhere.
 *
 * Tried again for as long as the app is open as well: one bad moment on the
 * platform used to be the last try there was. `all` is for a new push address,
 * when even the ones the server took are waiting to be sent to the old one.
 */
function rearm(all = false) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  for (const alert of read()) {
    if (alert.firedAt || (alert.remote === 'armed' && !all)) continue;
    if (arming.has(alertKey(alert.tripId, alert.stopId))) continue;
    if (!alert.tripNumber || !alert.departsAt) continue;
    if (Date.now() - Date.parse(alert.departsAt) > STALE_MS) continue;
    armRemote(alert);
  }
}

function read(): StopAlert[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as StopAlert[]) : [];
  } catch {
    return [];
  }
}

function write(alerts: StopAlert[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(alerts));
  } catch {
    // Storage unavailable: alerts still work for this session.
  }
}

/** True once the app is running from the Home Screen rather than a browser tab. */
export function useIsInstalled(): boolean {
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      // iOS Safari's own flag, which predates display-mode.
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    setInstalled(Boolean(standalone));
  }, []);
  return installed;
}

/** What the alert needs besides the stop. */
export type StopService = Pick<StopAlert, 'tripNumber' | 'departsAt' | 'role' | 'boardStopId' | 'then'>;

export type PermissionState = 'unsupported' | 'default' | 'granted' | 'denied';

export function useStopAlerts(tripId: string | undefined) {
  const [alerts, setAlerts] = useState<StopAlert[]>([]);
  const [permission, setPermission] = useState<PermissionState>('unsupported');
  const installed = useIsInstalled();

  useEffect(() => {
    const sync = () => setAlerts(read());
    sync();
    if (typeof Notification === 'undefined') setPermission('unsupported');
    else {
      setPermission(Notification.permission as PermissionState);
      rearm();
    }
    window.addEventListener(CHANGED, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGED, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const forTrip = useMemo(
    () => (tripId ? alerts.filter((a) => a.tripId === tripId) : []),
    [alerts, tripId],
  );

  const armedStopIds = useMemo(
    () => new Set(forTrip.filter((a) => !a.firedAt).map((a) => a.stopId)),
    [forTrip],
  );

  const toggle = useCallback(
    (stopId: string, stopName: string, service?: StopService) => {
      if (!tripId) return;
      // Worked out from what is stored, not inside the state update: React may
      // run that later, and which way the switch went is needed now.
      const current = read();
      const key = alertKey(tripId, stopId);
      const armed = !current.some((a) => alertKey(a.tripId, a.stopId) === key);
      const alert: StopAlert = { tripId, stopId, stopName, ...service, remote: 'pending' };
      const next = armed
        ? [...current, alert]
        : current.filter((a) => alertKey(a.tripId, a.stopId) !== key);
      write(next);
      setAlerts(next);

      // The page watches while it is open; the server watches when it is not.
      // Without a trip number there is nothing the server could match on, so
      // the alert simply stays in-page.
      if (armed) armRemote(alert);
      else if (service?.tripNumber) void unregisterWatch('arrival', service.tripNumber, stopId);
    },
    [tripId],
  );

  const clearTrip = useCallback(() => {
    if (!tripId) return;
    // The server has to forget them as well, or "Clear" clears only the list.
    clearAlertsForTrips([tripId]);
    setAlerts(read());
  }, [tripId]);

  const request = useCallback(async () => {
    if (typeof Notification === 'undefined') return;
    try {
      const result = await Notification.requestPermission();
      setPermission(result as PermissionState);
      if (result === 'granted') rearm();
    } catch {
      // Safari rejects outside a user gesture; the button is the gesture.
    }
  }, []);

  // How many of this trip's live alerts exist only in this browser.
  const pageOnlyCount = useMemo(
    () => forTrip.filter((a) => !a.firedAt && a.remote === 'page-only').length,
    [forTrip],
  );

  return {
    alerts: forTrip,
    armedStopIds,
    armedCount: armedStopIds.size,
    pageOnlyCount,
    toggle,
    clearTrip,
    permission,
    request,
    installed,
  };
}

const announce = (news: StopPopupData) =>
  notify({
    ...stopMessage(news),
    tag: news.tag,
    replaces: replacesTag(news),
    icon: news.step === 'soon' ? '/icons/stop-soon.png' : '/icons/stop-now.png',
    url: news.url,
    // Coming back to the app is not a reason to hear it a second time.
    once: true,
  });

const EVERY_MS = 20_000;
/** Only what could be due soon is worth asking GO about. */
const NEAR_MS = 20 * 60_000;

/**
 * Calls back with stop alerts while the app is on screen, from any page of it.
 *
 * From the app's own look at the trip every twenty seconds, and from the push
 * the server sends. Whichever is first is shown and the other is swallowed. It
 * used to be done by the trip's own page alone, and only once the train was
 * standing at the stop.
 */
export function watchStops(show: (news: StopPopupData) => void): () => void {
  let stopped = false;
  let busy = false;
  const seen = new Map<string, LastSeen>();

  const settle = (news: StopPopupData) =>
    amend(news.tripId, news.stopId, news.step === 'soon' ? { soonAt: Date.now() } : { firedAt: Date.now() });

  const look = async () => {
    if (stopped || busy || document.visibilityState !== 'visible' || !navigator.onLine) return;
    const near = read().filter(
      (a) => !a.firedAt && a.departsAt && Date.parse(a.departsAt) - Date.now() < NEAR_MS,
    );
    if (!near.length) return;
    busy = true;
    try {
      for (const tripId of new Set(near.map((a) => a.tripId))) {
        const response = await fetch(`/api/transit/trips/${encodeURIComponent(tripId)}`);
        if (stopped) return;
        // An answer the worker saved earlier is not where the train is now.
        if (!response.ok || response.headers.has('x-gt-cached-at')) continue;
        const { data: trip } = (await response.json()) as { data: TripDetail };
        const now = Date.now();
        if (isPlaced(trip)) seen.set(tripId, { at: now, delaySeconds: trip.delaySeconds });
        // Read again: one may have been turned off, or told by a push, meanwhile.
        for (const alert of read()) {
          if (alert.tripId !== tripId || alert.firedAt || !alert.departsAt) continue;
          const ask = {
            ...alert,
            departsAt: alert.departsAt,
            told: alert.soonAt ? ('soon' as const) : undefined,
          };
          const action = decideStop(ask, trip, now, seen.get(tripId));
          // Long gone. Done with quietly, so that opening the app after a while
          // away does not replay the whole journey.
          if (action.do === 'expire') amend(tripId, alert.stopId, { firedAt: now });
          if (action.do !== 'send') continue;
          const news = stopNews(ask, trip, action, seen.get(tripId));
          settle(news);
          show(news);
          void announce(news);
        }
      }
    } catch {
      // Offline or upstream trouble; there is another look in twenty seconds.
    } finally {
      busy = false;
    }
  };

  const onPush = (event: MessageEvent) => {
    if (event.data?.type !== 'gotracker:stop') return;
    const news = event.data.popup as StopPopupData;
    const alert = read().find((a) => a.tripId === news.tripId && a.stopId === news.stopId);
    const known = Boolean(alert?.firedAt || (news.step === 'soon' && alert?.soonAt));
    if (!known) {
      settle(news);
      show(news);
    }
    event.ports[0]?.postMessage(known ? 'known' : 'shown');
  };

  const check = () => {
    if (document.visibilityState === 'visible') rearm();
    void look();
  };
  const onNewAddress = () => rearm(true);

  rearm();
  const timer = setInterval(check, EVERY_MS);
  const soon = setTimeout(look, 2000);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', check);
  window.addEventListener(ADDRESS_CHANGED, onNewAddress);
  navigator.serviceWorker?.addEventListener('message', onPush);
  navigator.serviceWorker?.startMessages?.();
  return () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(soon);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('online', check);
    window.removeEventListener(ADDRESS_CHANGED, onNewAddress);
    navigator.serviceWorker?.removeEventListener('message', onPush);
  };
}

/**
 * Adds alerts from outside React (starting a trip arms its own), and registers
 * each one with the server so it fires with the app closed. The page watch is
 * only a fallback for the minutes the rider is actually looking at the screen.
 */
export function armAlerts(newAlerts: StopAlert[]) {
  const existing = read();
  const seen = new Set(existing.map((a) => alertKey(a.tripId, a.stopId)));
  const added = newAlerts.filter((a) => !seen.has(alertKey(a.tripId, a.stopId)));
  const merged = [...existing, ...added];
  write(merged);

  for (const alert of added) armRemote(alert);

  return merged;
}

/** Drops every alert belonging to these trips — used when a journey ends. */
export function clearAlertsForTrips(tripIds: string[]) {
  const ids = new Set(tripIds);
  const all = read();
  write(all.filter((a) => !ids.has(a.tripId)));
  // The server drops these ten minutes after the service was due anyway, but a
  // rider who ends a trip early has said they are done being told about it.
  for (const alert of all) {
    if (ids.has(alert.tripId) && alert.tripNumber) {
      void unregisterWatch('arrival', alert.tripNumber, alert.stopId);
    }
  }
}
