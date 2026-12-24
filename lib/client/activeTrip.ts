'use client';

import { useCallback, useEffect, useState } from 'react';
import { armAlerts, clearAlertsForTrips, type StopAlert } from './stopAlerts';
import { ensureSubscription } from './pushWatch';
import { armPlatforms, clearTripPlatforms } from './platformAlert';
import { serviceName } from '@/lib/transit/platformRules';
import type { Journey, TripDetail } from '@/lib/transit/types';

/**
 * The journey the rider is on right now. One at a time, kept on this device.
 *
 * Starting a trip arms its alerts automatically: two stops before where you get
 * off, the stop before, the stop itself, and — on a journey with a change — the
 * stop before the interchange, because missing a change costs more than missing
 * the end of the line. The platform at each stop it boards at is watched too.
 */

const KEY = 'gotracker:active-trip:v1';

export interface TripLeg {
  tripId: string;
  boardStopId: string;
  boardStopName: string;
  alightStopId: string;
  alightStopName: string;
}

export interface ActiveTrip {
  id: string;
  legs: TripLeg[];
  originName: string;
  destinationName: string;
  startedAt: number;
  /** Scheduled arrival, used to retire the trip once it is clearly over. */
  arrivalTime?: string;
}

/** Grace after the scheduled arrival before a journey is treated as over. */
const OVER_AFTER_MS = 90 * 60_000;

function read(): ActiveTrip | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const trip = JSON.parse(raw) as ActiveTrip;

    /*
      When a journey is finished with.

      arrivalTime was stored for exactly this — its own comment says "used to
      retire the trip once it is clearly over" — and then nothing read it. The
      only test was eighteen hours from the start, so a trip taken at nine in
      the morning was still "on" at eleven at night: you would plan Burlington
      to Niagara Falls in the afternoon and the bar would still be saying "On
      your way to Burlington" about the morning's journey. An hour and a half
      past the scheduled arrival is late enough for any delay and early enough
      to stop haunting the day.
    */
    const arrival = trip.arrivalTime ? Date.parse(trip.arrivalTime) : Number.NaN;
    if (Number.isFinite(arrival) && Date.now() - arrival > OVER_AFTER_MS) return null;

    // A journey with no arrival time still cannot outlast the day.
    if (Date.now() - trip.startedAt > 18 * 60 * 60 * 1000) return null;
    return trip;
  } catch {
    return null;
  }
}

function write(trip: ActiveTrip | null) {
  try {
    if (trip) localStorage.setItem(KEY, JSON.stringify(trip));
    else localStorage.removeItem(KEY);
    window.dispatchEvent(new Event('gotracker:active-trip'));
  } catch {
    // Storage unavailable: the trip still works for this session.
  }
}

/**
 * Turns a planned journey into legs. The stop you get off at is the next leg's
 * boarding stop, or the destination you asked for on the final leg.
 */
export function legsFromJourney(
  journey: Journey,
  destinationId: string,
  destinationName: string,
): TripLeg[] {
  return journey.legs.flatMap((leg, i) => {
    if (!leg.tripId) return [];
    const next = journey.legs[i + 1];
    // This leg's own arrival stop, which is the one on this trip. Falling
    // back to the next leg's boarding stop is only right when the change
    // happens at a single stop; across a site it names a place this vehicle
    // never calls at, and then nothing downstream can find it.
    const alightStopId = leg.arrivalStopId ?? (next ? next.stopId : destinationId);
    const alightStopName = leg.arrivalStopName ?? (next ? next.stopName : destinationName);
    return [
      {
        tripId: leg.tripId,
        boardStopId: leg.stopId,
        boardStopName: leg.stopName,
        alightStopId,
        alightStopName,
      },
    ];
  });
}

/**
 * Which stops to warn about on one leg: the alighting stop and the two before
 * it for the final leg, or the interchange and the one before it for a leg that
 * ends in a change.
 */
export function autoAlertsForLeg(trip: TripDetail, leg: TripLeg, isFinalLeg: boolean): StopAlert[] {
  const index = trip.stops.findIndex((s) => s.stopId === leg.alightStopId);
  if (index < 0) return [];
  const board = trip.stops.findIndex((s) => s.stopId === leg.boardStopId);
  const wanted = isFinalLeg ? [index - 2, index - 1, index] : [index - 1, index];
  return wanted
    // Two stops before the destination can be the stop the rider is standing
    // on, or one they passed before boarding. On a short leg that meant being
    // told "arriving at Union" while waiting at Union — a notification that
    // could only ever be noise.
    .filter((i) => i >= 0 && i < trip.stops.length && (board < 0 || i > board))
    .map((i) => {
      const stop = trip.stops[i];
      return {
        tripId: leg.tripId,
        stopId: stop.stopId,
        stopName: stop.stopName,
        // Carried so the server can watch this stop while the phone is in a
        // pocket; an alert without them could only ever fire with the app open.
        tripNumber: trip.tripNumber,
        departsAt: stop.estimatedDeparture ?? stop.scheduledArrival ?? stop.scheduledDeparture,
      };
    });
}

/** Arms the default alerts for every leg, fetching each leg's stop list. */
async function armJourneyAlerts(legs: TripLeg[]) {
  const alerts: StopAlert[] = [];
  for (const [i, leg] of legs.entries()) {
    try {
      const res = await fetch(`/api/transit/trips/${encodeURIComponent(leg.tripId)}`);
      if (!res.ok) continue;
      const body = (await res.json()) as { data: TripDetail };
      alerts.push(...autoAlertsForLeg(body.data, leg, i === legs.length - 1));
    } catch {
      // A leg we cannot read simply gets no automatic alerts; the rider can
      // still arm them by hand on the trip page.
    }
  }
  if (alerts.length) armAlerts(alerts);
}

export function useActiveTrip() {
  const [trip, setTrip] = useState<ActiveTrip | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const sync = () => setTrip(read());
    sync();
    setReady(true);
    window.addEventListener('gotracker:active-trip', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('gotracker:active-trip', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const start = useCallback(
    async (journey: Journey, destinationId: string, destinationName: string) => {
      const legs = legsFromJourney(journey, destinationId, destinationName);
      if (!legs.length) return;
      // Asked for first, while this is still the tap itself. Safari refuses a
      // permission request that comes after waiting on anything, and it used to
      // come after the stops had been fetched, so on an iPhone it never came.
      const subscribed = ensureSubscription();
      const next: ActiveTrip = {
        id: journey.id,
        legs,
        originName: legs[0].boardStopName,
        destinationName,
        startedAt: Date.now(),
        arrivalTime: journey.arrivalTime,
      };
      write(next);
      setTrip(next);
      // Kept on this phone at once, so the app can put a change up on screen
      // even for somebody who will not have notifications.
      armPlatforms(
        journey.legs.flatMap((leg) =>
          leg.tripId && leg.tripNumber
            ? {
                stopId: leg.stopId,
                stopName: leg.stopName,
                tripId: leg.tripId,
                tripNumber: leg.tripNumber,
                departsAt: leg.estimatedTime ?? leg.scheduledTime,
                service: serviceName(leg.serviceCode ?? leg.routeCode, leg.vehicleType, leg.tripNumber),
                platform: leg.platform,
              }
            : [],
        ),
        subscribed,
      );
      await subscribed;
      await armJourneyAlerts(legs);
    },
    [],
  );

  const end = useCallback(() => {
    const current = read();
    if (current) {
      const ids = current.legs.map((l) => l.tripId);
      clearAlertsForTrips(ids);
      clearTripPlatforms(ids);
    }
    write(null);
    setTrip(null);
  }, []);

  return { trip, ready, start, end };
}

/** Keeps the screen on while the rider is watching for their stop. */
export function useWakeLock(enabled: boolean) {
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    setSupported('wakeLock' in navigator);
  }, []);

  useEffect(() => {
    if (!enabled || !('wakeLock' in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;

    const acquire = async () => {
      try {
        sentinel = await navigator.wakeLock.request('screen');
      } catch {
        // Denied (low battery, or the tab is hidden); the page still works.
      }
    };
    // iOS drops the lock whenever the app leaves the screen, so take it again.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !cancelled) void acquire();
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => undefined);
    };
  }, [enabled]);

  return supported;
}
