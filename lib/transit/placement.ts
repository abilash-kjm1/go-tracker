import { distanceKm, distanceToSegmentKm, progressAlongLeg } from './geo';

/**
 * Which leg of its trip a vehicle is on, from where it says it is.
 *
 * The old rule was "the nearest leg wins, first one on a tie", and it had one
 * very visible failure. The moment a bus pulls out of a stop it is exactly as
 * near to the leg it has finished as to the leg it is starting, so the tie went
 * to the finished one: the app announced the stop just left as the next stop,
 * drew the bus at the far end of that leg, and then on the following poll threw
 * it back to the start of the right one. Riders saw a bus arrive, reverse, and
 * set off again.
 *
 * Distance cannot settle that, because the distances really are equal. So
 * distance only shortlists here, and the shortlist is settled by evidence that
 * can tell the two apart, strongest first:
 *
 *   1. where this trip has already been placed — vehicles do not un-visit stops,
 *      and one still closing on a stop has not reached it
 *   2. which way the vehicle moved between its last two fixes
 *   3. what the timetable, shifted by the reported delay, says it is doing
 *
 * Everything is in stop *indexes*. A trip can call at the same stop twice, and
 * an id cannot say which of the two calls is meant.
 */

export interface PlacementStop {
  lat: number;
  lon: number;
}

/** What was concluded about this trip from its previous fix. */
export interface PlacementMemory {
  /** The leg it was on, by the index of the stop the leg starts from. */
  leg: number;
  lat: number;
  lon: number;
}

export interface PlacementInput {
  /** Every stop in order; null where the stop has no known position. */
  stops: Array<PlacementStop | null>;
  /** Expected arrival and departure at each stop in epoch ms, delay included. */
  times?: Array<{ arrive?: number; depart?: number }>;
  lat: number;
  lon: number;
  isMoving?: boolean;
  /** Index of a stop the feed says is already behind the vehicle. */
  floor?: number;
  memory?: PlacementMemory;
  now: number;
}

export interface Placement {
  /** Set only when standing at a stop. */
  atIndex?: number;
  /** Absent only when standing at the last stop. */
  nextIndex?: number;
  /** The leg it is on, or about to start, by its first stop. */
  leg: number;
}

/** A stationary vehicle this close to a stop is at it. */
export const AT_STOP_KM = 0.25;
/** Legs within this much of the nearest are too close to call on distance. */
const TIE_KM = 0.3;
/** Less movement than this between fixes is GPS noise, not a direction. */
const MOVED_KM = 0.04;
/** Off its line by more than this is a bad fix, unless the leg is a long one. */
const OFF_LINE_KM = 3;
/** A remembered leg is dropped once another fits better by this much. */
const FORGET_KM = 1;

export function placeOnTrip(input: PlacementInput): Placement | null {
  const { stops, lat, lon, isMoving, memory } = input;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || stops.length < 2) return null;

  const legs: Array<{ leg: number; km: number; allowed: number }> = [];
  for (let leg = Math.max(0, input.floor ?? 0); leg < stops.length - 1; leg++) {
    const a = stops[leg];
    const b = stops[leg + 1];
    if (!a || !b) continue;
    legs.push({
      leg,
      km: distanceToSegmentKm(lat, lon, a, b),
      // The straight line between two stops is not the road. Over a 60 km hop
      // round the end of the lake they are a good few kilometres apart, and a
      // flat limit declared a perfectly healthy bus lost for half its trip.
      allowed: Math.max(OFF_LINE_KM, 0.3 * distanceKm(a.lat, a.lon, b.lat, b.lon)),
    });
  }

  const nearest = (list: typeof legs) => list.reduce((best, l) => Math.min(best, l.km), Infinity);

  // Never go back — unless going back fits so much better that the memory must
  // have been the mistake.
  const ahead = memory ? legs.filter((l) => l.leg >= memory.leg) : legs;
  const usable = nearest(ahead) <= nearest(legs) + FORGET_KM ? ahead : legs;

  if (isMoving !== true) {
    const at = standingAt(input, usable === ahead ? memory?.leg : undefined);
    if (at != null) {
      return at === stops.length - 1
        ? { atIndex: at, leg: at - 1 }
        : { atIndex: at, nextIndex: at + 1, leg: at };
    }
  }

  const best = nearest(usable);
  const close = usable.filter((l) => l.km <= best + TIE_KM && l.km <= l.allowed);
  if (!close.length) return null;

  const leg = settle(close, input);
  return { nextIndex: leg + 1, leg };
}

/** The stop a stationary vehicle is standing at, if it is at one. */
function standingAt(input: PlacementInput, rememberedLeg?: number): number | null {
  const { stops, lat, lon, now, times } = input;
  const from = Math.max(input.floor ?? 0, rememberedLeg ?? 0, 0);
  const near: Array<{ index: number; km: number }> = [];
  for (let i = from; i < stops.length; i++) {
    const stop = stops[i];
    if (!stop) continue;
    const km = distanceKm(lat, lon, stop.lat, stop.lon);
    if (km <= AT_STOP_KM) near.push({ index: i, km });
  }
  if (!near.length) return null;

  const closest = Math.min(...near.map((n) => n.km));
  // Two calls at one place: the one due around now.
  return near
    .filter((n) => n.km <= closest + 0.02)
    .map((n) => {
      const due = times?.[n.index]?.depart ?? times?.[n.index]?.arrive;
      return { index: n.index, off: due == null ? 0 : Math.abs(now - due) };
    })
    .reduce((a, b) => (b.off < a.off ? b : a)).index;
}

/**
 * Whether it is still on its way in to the stop at the end of its leg.
 *
 * The mirror image of the pulling-away case. A train slowing into a station is
 * within a few hundred metres of both legs for a good half minute, and with
 * the clock casting the vote a late one was announced as heading for the
 * station after, then as standing at this one.
 */
export function stillArriving(
  { stops, lat, lon }: Pick<PlacementInput, 'stops' | 'lat' | 'lon'>,
  memory: PlacementMemory,
): boolean {
  const a = stops[memory.leg];
  const b = stops[memory.leg + 1];
  if (!a || !b) return false;
  const left = distanceKm(lat, lon, b.lat, b.lon);
  if (left > distanceKm(memory.lat, memory.lon, b.lat, b.lon) - MOVED_KM) return false;
  // Closer than before, but on the far side: it ran through without stopping.
  const scale = Math.cos((lat * Math.PI) / 180);
  const past = (lon - b.lon) * scale * (b.lon - a.lon) * scale + (lat - b.lat) * (b.lat - a.lat);
  return past < 0;
}

/** Picks between legs that distance alone cannot separate. */
function settle(close: Array<{ leg: number; km: number }>, input: PlacementInput): number {
  if (close.length === 1) return close[0].leg;
  const { stops, lat, lon, memory, now, times } = input;

  if (memory && close.some((l) => l.leg === memory.leg) && stillArriving(input, memory)) {
    return memory.leg;
  }

  let field = close;
  if (memory && distanceKm(memory.lat, memory.lon, lat, lon) >= MOVED_KM) {
    const scale = Math.cos((lat * Math.PI) / 180);
    const mx = (lon - memory.lon) * scale;
    const my = lat - memory.lat;
    const heading = field.map((l) => {
      const a = stops[l.leg]!;
      const b = stops[l.leg + 1]!;
      const lx = (b.lon - a.lon) * scale;
      const ly = b.lat - a.lat;
      const size = Math.hypot(mx, my) * Math.hypot(lx, ly);
      return { ...l, along: size === 0 ? 0 : (mx * lx + my * ly) / size };
    });
    // Only a clear disagreement rules a leg out. Two legs that carry straight
    // on through a stop point the same way, and motion says nothing there.
    const top = Math.max(...heading.map((h) => h.along));
    if (top > 0) field = heading.filter((h) => h.along > top - 0.5);
    if (field.length === 1) return field[0].leg;
  }

  // Carrying straight on: past the shared stop or short of it decides it.
  const clear = field.filter((l) => {
    const a = stops[l.leg]!;
    const b = stops[l.leg + 1]!;
    const done = progressAlongLeg(lat, lon, a, b);
    const len = distanceKm(a.lat, a.lon, b.lat, b.lon);
    return done * len > TIE_KM && (1 - done) * len > TIE_KM;
  });
  if (clear.length === 1) return clear[0].leg;

  if (times) {
    const scored = field.map((l) => {
      const start = times[l.leg]?.depart ?? times[l.leg]?.arrive;
      const end = times[l.leg + 1]?.arrive ?? times[l.leg + 1]?.depart;
      if (start == null || end == null) return { leg: l.leg, off: Infinity };
      return { leg: l.leg, off: Math.max(0, start - now, now - end) };
    });
    const least = Math.min(...scored.map((s) => s.off));
    if (Number.isFinite(least)) {
      // Level on the clock too: it has reached the stop and is moving, so it
      // is leaving. Saying "arriving" here is the bug this file exists for.
      return Math.max(...scored.filter((s) => s.off <= least).map((s) => s.leg));
    }
  }
  return Math.max(...field.map((l) => l.leg));
}
