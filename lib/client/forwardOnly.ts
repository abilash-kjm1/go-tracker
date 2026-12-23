import { isOlder } from '@/lib/transit/newest';
import { stillArriving } from '@/lib/transit/placement';
import type { TripDetail } from '@/lib/transit/types';

/**
 * Holds a vehicle's drawn progress along one leg so it never slides back.
 *
 * GPS wanders by a few tens of metres, and a bus creeping through a terminal
 * can project slightly behind its last fix. Neither is a bus reversing, and
 * drawing it as one is the single most distrustful thing a tracker can do. A
 * drop bigger than noise is a genuine correction and is let through.
 */
export const JITTER = 0.12;

export function forwardOnly(
  previous: { leg: string; value: number } | null,
  leg: string,
  value: number,
): number {
  if (!previous || previous.leg !== leg) return value;
  const drop = previous.value - value;
  return drop > 0 && drop <= JITTER ? previous.value : value;
}

export interface SteadyTrip {
  trip: TripDetail;
  /** When answers started saying the vehicle had gone back, if they have. */
  doubtedAt: number | null;
}

/** A step back has to be repeated for this long before it is believed. */
const DOUBT_MS = 40_000;

const reached = (trip: TripDetail) =>
  trip.stops.findIndex((s) => s.status === 'next' || s.status === 'current');

/**
 * Smooths over one answer that puts the vehicle a stop further back.
 *
 * Polls are answered by whichever server instance is free, and one that has
 * only just started has no memory of the trip, so right at a stop it can
 * disagree with the answer before it. One dissent is outvoted; if it keeps
 * being said it was the correction, and it is let through.
 */
export function steadyTrip(previous: SteadyTrip | null, trip: TripDetail, now: number): SteadyTrip {
  if (!previous || previous.trip.id !== trip.id) return { trip, doubtedAt: null };
  if (isOlder(trip.vehicle, previous.trip.vehicle)) return previous;
  const before = reached(previous.trip);
  const after = reached(trip);
  if (after > before && before > 0 && tooSoon(previous.trip, trip, before)) {
    return { trip: withStatuses(trip, previous.trip), doubtedAt: null };
  }
  if (after < 0 || before < 0 || after >= before) return { trip, doubtedAt: null };
  const doubtedAt = previous.doubtedAt ?? now;
  if (now - doubtedAt >= DOUBT_MS) return { trip, doubtedAt: null };
  return { trip: withStatuses(trip, previous.trip), doubtedAt };
}

const withStatuses = (trip: TripDetail, from: TripDetail): TripDetail => ({
  ...trip,
  stops: trip.stops.map((s, i) => ({ ...s, status: from.stops[i]?.status ?? s.status })),
});

/**
 * Whether a trip has been moved past a stop it is still rolling in to.
 *
 * The same blind spot from the other side: with no memory, a late train 300 m
 * short of the platform looks as if it has already left. This device watched it
 * come, so it knows better.
 */
function tooSoon(previous: TripDetail, trip: TripDetail, arriving: number): boolean {
  if (previous.stops[arriving]?.status !== 'next') return false;
  const was = previous.vehicle;
  const is = trip.vehicle;
  if (!was || !is) return false;
  // The very same report cannot have moved it on.
  if (was.updatedAt === is.updatedAt) return true;
  const stops = trip.stops.map((s) =>
    s.lat != null && s.lon != null ? { lat: s.lat, lon: s.lon } : null,
  );
  return stillArriving(
    { stops, lat: is.latitude, lon: is.longitude },
    { leg: arriving - 1, lat: was.latitude, lon: was.longitude },
  );
}
