'use client';

import { useCallback, useEffect, useState } from 'react';
import { armAlerts, clearAlertsForTrips, type StopAlert } from './stopAlerts';
import { ensureSubscription } from './pushWatch';
import { armPlatforms, clearTripPlatforms } from './platformAlert';
import { serviceName } from '@/lib/transit/platformRules';
import { formatClock } from '@/lib/transit/time';
import { legSpan } from './tripProgress';
import type { Departure, Journey, TripDetail } from '@/lib/transit/types';

/**
 * The journey the rider is on right now. One at a time, kept on this device.
 *
 * Starting a trip arms its alerts automatically: every stop the rider gets off
 * at, to change or for good, said twice. The platform at each stop it boards at
 * is watched too.
 */

const KEY = 'gotracker:active-trip:v1';

export interface TripLeg {
  tripId: string;
  boardStopId: string;
  boardStopName: string;
  alightStopId: string;
  alightStopName: string;
  /** What they change to there, when they do: "4:39 p.m. 18 bus". */
  then?: string;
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
        then: next
          ? `${formatClock(next.scheduledTime)} ${serviceName(next.serviceCode ?? next.routeCode, next.vehicleType, next.tripNumber ?? '')}`.trim()
          : undefined,
      },
    ];
  });
}

/**
 * The stop to warn about on one leg: the one they get off at.
 *
 * It used to be that and the two before it, a notification each. Three stops
 * named one after another, all in the same words, left the rider to work out
 * which of them was theirs. The one stop is said twice now instead, and the
 * first time says how many come before it.
 */
export function autoAlertsForLeg(trip: TripDetail, leg: TripLeg, isFinalLeg: boolean): StopAlert[] {
  const stop = trip.stops[legSpan(trip.stops, leg).alight];
  if (!stop) return [];
  return [
    {
      tripId: leg.tripId,
      stopId: stop.stopId,
      stopName: stop.stopName,
      // Carried so the server can watch this stop while the phone is in a
      // pocket; an alert without them could only ever fire with the app open.
      tripNumber: trip.tripNumber,
      departsAt: stop.estimatedDeparture ?? stop.scheduledArrival ?? stop.scheduledDeparture,
      ...alightService(leg, isFinalLeg),
    },
  ];
}

/** What an alert on the stop a leg ends at should say about it. */
export const alightService = (leg: TripLeg, isFinalLeg: boolean) => ({
  role: isFinalLeg ? ('alight' as const) : ('change' as const),
  boardStopId: leg.boardStopId,
  then: isFinalLeg ? undefined : leg.then,
});

/**
 * The same alert from what the plan already says, with nothing to ask GO.
 *
 * Every leg's stop list used to be fetched first, one after another. Tap Start,
 * put the phone away, and iOS stopped the app part way through: the first stop
 * had an alert, and the next had none.
 */
export function plannedAlert(planned: Departure, leg: TripLeg, isFinalLeg: boolean): StopAlert | null {
  const { tripNumber, arrivalStopId, arrivalTime } = planned;
  if (!tripNumber || !arrivalTime || arrivalStopId !== leg.alightStopId) return null;
  return {
    tripId: leg.tripId,
    stopId: leg.alightStopId,
    stopName: leg.alightStopName,
    tripNumber,
    departsAt: arrivalTime,
    ...alightService(leg, isFinalLeg),
  };
}

/** Arms the default alert for every leg. */
async function armJourneyAlerts(journey: Journey, legs: TripLeg[]) {
  const ready: StopAlert[] = [];
  const unsure: Array<() => Promise<void>> = [];
  for (const [i, leg] of legs.entries()) {
    const isFinalLeg = i === legs.length - 1;
    const planned = journey.legs.find((l) => l.tripId === leg.tripId && l.stopId === leg.boardStopId);
    const alert = planned && plannedAlert(planned, leg, isFinalLeg);
    if (alert) {
      ready.push(alert);
      continue;
    }
    // The plan does not name the stop on this very trip, so its own list has to.
    unsure.push(async () => {
      try {
        const res = await fetch(`/api/transit/trips/${encodeURIComponent(leg.tripId)}`);
        if (!res.ok) return;
        const body = (await res.json()) as { data: TripDetail };
        armAlerts(autoAlertsForLeg(body.data, leg, isFinalLeg));
      } catch {
        // A leg we cannot read simply gets no automatic alert; the rider can
        // still set one by hand on the trip page.
      }
    });
  }
  if (ready.length) armAlerts(ready);
  await Promise.all(unsure.map((ask) => ask()));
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
      await armJourneyAlerts(journey, legs);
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
