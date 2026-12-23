import { createHash } from 'node:crypto';
import { distanceKm } from './geo';
import type { TripDetail, TripStopTime } from './types';

/**
 * When a waiting alert should fire, keep waiting, or be let go.
 *
 * Pure, and apart from the sending, because every mistake here is silent. An
 * alert that never comes looks exactly like an alert that has not come yet.
 */

export type WatchKind = 'platform' | 'arrival';

/**
 * One record per phone, kind, trip and stop.
 *
 * Hashed, not cut short. This used to be the first 96 characters of the whole
 * thing in base64, and a push address alone is longer than that: every alert a
 * phone set was filed under the same name and replaced the one before it.
 * Starting a trip arms three. Watched on production, three went in and only
 * the last ever arrived.
 */
export function watchKey(
  endpoint: string,
  tripNumber: string,
  stopId: string,
  kind: WatchKind,
): string {
  return createHash('sha256')
    .update([endpoint, kind, tripNumber, stopId].join('|'))
    .digest('base64url');
}

const MINUTE = 60_000;

/** How long before a stop to say so: time to pack up, not time to forget. */
export const APPROACH_MS = 4 * MINUTE;
/** Close enough to count as approaching, whatever the clock believes. */
const APPROACH_KM = 1.5;
/**
 * How far past a stop an arrival alert is still worth sending. The check runs
 * every minute, so a stop caught as `departed` is normally a minute or two old.
 */
const STALE_MS = 5 * MINUTE;
/** After losing sight of a vehicle, how long to wait before trusting the clock. */
const LOST_MS = 10 * MINUTE;
/** With nothing live to go on, let a watch go this long after its time. */
const GRACE_MS = 10 * MINUTE;
/** Nothing GO runs is later than this and still coming. */
const GIVE_UP_MS = 4 * 60 * MINUTE;

export type ArrivalDecision =
  | { do: 'wait' }
  | { do: 'expire' }
  | {
      do: 'send';
      /**
       * near: a few minutes out. here: standing at it. passed: just left it.
       * due: the timetable says about now, and GO is not saying where it is.
       */
      say: 'near' | 'here' | 'passed' | 'due';
      minutes?: number;
    };

/** When this vehicle should reach the stop, with its delay on top. */
function dueAt(stop: TripStopTime, delaySeconds = 0): number {
  const arrival = Date.parse(stop.scheduledArrival ?? '');
  if (Number.isFinite(arrival)) return arrival + delaySeconds * 1000;
  return Date.parse(stop.estimatedDeparture ?? stop.scheduledDeparture ?? '');
}

export interface LastSeen {
  at: number;
  delaySeconds?: number;
}

/** True when the trip's stops are laid out from a live position, not the clock. */
export const isPlaced = (trip: TripDetail | null | undefined) =>
  Boolean(trip?.vehicle && trip.stops.some((s) => s.status === 'next' || s.status === 'current'));

export function decideArrival(
  watch: { stopId: string; departsAt: string },
  trip: TripDetail | null | undefined,
  now: number,
  /** When this trip last had a live position, for riding out a gap in the feed. */
  seen?: LastSeen,
): ArrivalDecision {
  const asked = Date.parse(watch.departsAt);
  if (Number.isFinite(asked) && now - asked > GIVE_UP_MS) return { do: 'expire' };

  const stop = trip?.stops.find((s) => s.stopId === watch.stopId);
  if (!trip || !stop) {
    return Number.isFinite(asked) && now - asked > GRACE_MS ? { do: 'expire' } : { do: 'wait' };
  }

  if (isPlaced(trip)) {
    const due = dueAt(stop, trip.delaySeconds);
    if (stop.status === 'current') return { do: 'send', say: 'here' };
    if (stop.status === 'departed') {
      return now - due > STALE_MS ? { do: 'expire' } : { do: 'send', say: 'passed' };
    }
    // Still ahead, so it is waited for however late it is running. A watch
    // used to be thrown away ten minutes after its scheduled time, which is
    // to say that a train eleven minutes late was the one you never heard about.
    if (stop.status !== 'next') return { do: 'wait' };

    // "Next" alone is no reason to speak: from Niagara Falls, Burlington is
    // the next stop for the best part of an hour.
    const { vehicle } = trip;
    const near =
      vehicle && stop.lat != null && stop.lon != null
        ? distanceKm(vehicle.latitude, vehicle.longitude, stop.lat, stop.lon) <= APPROACH_KM
        : false;
    if (!near && due - now > APPROACH_MS) return { do: 'wait' };
    const minutes = Math.round((due - now) / MINUTE);
    return { do: 'send', say: 'near', minutes: minutes >= 1 ? minutes : undefined };
  }

  // No position. A gap of a few minutes is GO's feed catching its breath, and
  // the clock knows nothing of the delay the vehicle had when last seen.
  if (seen && now - seen.at < LOST_MS) return { do: 'wait' };
  const due = dueAt(stop, trip.delaySeconds ?? seen?.delaySeconds);
  if (!Number.isFinite(due)) return { do: 'wait' };
  if (now - due > GRACE_MS) return { do: 'expire' };
  return due - now <= APPROACH_MS / 2 ? { do: 'send', say: 'due' } : { do: 'wait' };
}

export type PlatformDecision =
  | { do: 'wait' }
  | { do: 'expire' }
  | { do: 'send'; say: 'posted'; platform: string }
  | { do: 'send'; say: 'cancelled' };

export interface PlatformView {
  platform?: string;
  cancelled?: boolean;
  /** When it is now expected to leave. */
  leaves?: string;
}

/**
 * @param view what GO is showing for this trip at this stop, or undefined when
 * it is not listed
 */
export function decidePlatform(
  watch: { departsAt: string },
  view: PlatformView | undefined,
  now: number,
): PlatformDecision {
  // A train that is not coming has no platform to wait for.
  if (view?.cancelled) return { do: 'send', say: 'cancelled' };
  if (view?.platform) return { do: 'send', say: 'posted', platform: view.platform };

  const asked = Date.parse(watch.departsAt);
  if (!Number.isFinite(asked)) return { do: 'wait' };
  if (now - asked > GIVE_UP_MS) return { do: 'expire' };
  // While the board still lists it, it has not gone, however late.
  const leaves = Math.max(asked, Date.parse(view?.leaves ?? '') || 0);
  return !view && now - leaves > GRACE_MS ? { do: 'expire' } : { do: 'wait' };
}
