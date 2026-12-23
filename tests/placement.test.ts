import { describe, expect, it } from 'vitest';
import { forwardOnly, steadyTrip } from '@/lib/client/forwardOnly';
import { newestFixes } from '@/lib/transit/newest';
import { legInView, legSpan, stopsToGo } from '@/lib/client/tripProgress';
import { pathForTrip } from '@/lib/transit/geo';
import { placeOnTrip, type PlacementInput } from '@/lib/transit/placement';
import type { TripDetail, TripStopTime } from '@/lib/transit/types';

/** Roughly Niagara Falls → St Catharines → Stoney Creek → Burlington. */
const STOPS = [
  { lat: 43.109, lon: -79.063 },
  { lat: 43.158, lon: -79.244 },
  { lat: 43.221, lon: -79.67 },
  { lat: 43.341, lon: -79.809 },
];
const T0 = Date.parse('2026-12-22T17:00:00Z');
const min = (n: number) => T0 + n * 60_000;
const TIMES = [
  { arrive: min(0), depart: min(0) },
  { arrive: min(20), depart: min(22) },
  { arrive: min(50), depart: min(50) },
  { arrive: min(70), depart: min(70) },
];
/** A point part way from stop i to stop i + 1. */
const between = (i: number, f: number) => ({
  lat: STOPS[i].lat + (STOPS[i + 1].lat - STOPS[i].lat) * f,
  lon: STOPS[i].lon + (STOPS[i + 1].lon - STOPS[i].lon) * f,
});
const place = (over: Partial<PlacementInput>) =>
  placeOnTrip({ stops: STOPS, times: TIMES, now: T0, lat: 0, lon: 0, isMoving: true, ...over });

describe('placeOnTrip', () => {
  it('heads for the following stop the moment it pulls out of one', () => {
    // The reported bug: at the stop and moving, both legs are 0 km away.
    expect(place({ ...STOPS[1], now: min(22) })?.nextIndex).toBe(2);
    expect(place({ ...between(1, 0.003), now: min(22) })?.nextIndex).toBe(2);
  });

  it('is still arriving while it approaches that same stop', () => {
    const memory = { leg: 0, ...between(0, 0.9) };
    expect(place({ ...between(0, 0.995), now: min(19), memory })?.nextIndex).toBe(1);
  });

  it('is not past a stop it is still rolling into, however late it is', () => {
    // Seen live on Lakeshore West: announced as heading for Oakville, then as
    // standing at Clarkson. Late, so the clock says it should have left.
    const memory = { leg: 0, ...between(0, 0.95) };
    expect(place({ ...between(0, 0.99), now: min(30), memory })?.nextIndex).toBe(1);
    // Closer than last time but on the far side: it ran through.
    expect(place({ ...between(1, 0.006), now: min(23), memory })?.nextIndex).toBe(2);
  });

  it('never goes back a stop over a whole run', () => {
    let memory: PlacementInput['memory'];
    let last = 0;
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      for (let step = 0; step <= 40; step++) {
        const at = between(i, step / 40);
        const wobble = step % 2 ? 0.0006 : -0.0006;
        const now = TIMES[i].depart + ((TIMES[i + 1].arrive - TIMES[i].depart) * step) / 40;
        const placed = place({ lat: at.lat + wobble, lon: at.lon, now, memory, isMoving: step > 0 });
        expect(placed).not.toBeNull();
        memory = { leg: placed!.leg, lat: at.lat + wobble, lon: at.lon };
        const next = placed!.nextIndex ?? STOPS.length;
        expect(next).toBeGreaterThanOrEqual(last);
        last = next;
        seen.push(next);
      }
    }
    expect(new Set(seen)).toEqual(new Set([1, 2, 3]));
  });

  it('is at a stop only when it is stationary there', () => {
    expect(place({ ...STOPS[1], isMoving: false, now: min(21) })).toEqual({ atIndex: 1, nextIndex: 2, leg: 1 });
    expect(place({ ...between(1, 0.5), isMoving: false, now: min(35) })).toEqual({ nextIndex: 2, leg: 1 });
  });

  it('has nowhere further to go at the last stop', () => {
    expect(place({ ...STOPS[3], isMoving: false, now: min(70) })).toEqual({ atIndex: 3, leg: 2 });
  });

  it('tells two calls at one terminal apart', () => {
    const loop = [STOPS[0], STOPS[1], STOPS[2], STOPS[1]];
    const at = { stops: loop, ...STOPS[1], isMoving: false };
    expect(place({ ...at, now: min(21) })?.atIndex).toBe(1);
    expect(place({ ...at, now: min(70) })?.atIndex).toBe(3);
  });

  it('uses direction of travel on a road it drives both ways', () => {
    const outAndBack = [STOPS[0], STOPS[1], STOPS[0]];
    const back = { stops: outAndBack, times: undefined, memory: { leg: 0, ...between(0, 0.8) } };
    expect(place({ ...back, ...between(0, 0.5) })?.nextIndex).toBe(2);
    const out = { stops: outAndBack, times: undefined, memory: { leg: 0, ...between(0, 0.2) } };
    expect(place({ ...out, ...between(0, 0.5) })?.nextIndex).toBe(1);
  });

  it('honours the stop the feed says is behind it', () => {
    expect(place({ ...between(1, 0.001), floor: 1, times: undefined })?.nextIndex).toBe(2);
  });

  it('drops a memory that the position plainly contradicts', () => {
    const memory = { leg: 2, ...between(2, 0.5) };
    expect(place({ ...between(0, 0.5), now: min(10), memory })?.nextIndex).toBe(1);
  });

  it('says nothing for a fix far off the line, or no fix at all', () => {
    expect(place({ lat: 45, lon: -75 })).toBeNull();
    expect(place({ lat: Number.NaN, lon: -79 })).toBeNull();
  });
});

describe('forwardOnly', () => {
  it('holds through jitter, lets a real correction by, and restarts on a new leg', () => {
    expect(forwardOnly({ leg: 'a', value: 0.5 }, 'a', 0.46)).toBe(0.5);
    expect(forwardOnly({ leg: 'a', value: 0.5 }, 'a', 0.2)).toBe(0.2);
    expect(forwardOnly({ leg: 'a', value: 0.99 }, 'b', 0.01)).toBe(0.01);
    expect(forwardOnly(null, 'a', 0.3)).toBe(0.3);
  });
});

describe('steadyTrip', () => {
  const at = (next: number, id = 't') =>
    ({
      id,
      stops: ['A', 'B', 'C', 'D'].map((s, i) => ({
        stopId: s,
        stopName: s,
        status: i < next ? 'departed' : i === next ? 'next' : 'upcoming',
      })),
    }) as unknown as TripDetail;
  const nextOf = (t: TripDetail) => t.stops.findIndex((s) => s.status === 'next');

  it('ignores one answer that steps back, and believes a second opinion that lasts', () => {
    const a = steadyTrip(null, at(2), 0);
    const b = steadyTrip(a, at(1), 15_000);
    expect(nextOf(b.trip)).toBe(2);
    expect(nextOf(steadyTrip(b, at(2), 30_000).trip)).toBe(2);
    expect(nextOf(steadyTrip(b, at(1), 60_000).trip)).toBe(1);
  });
  it('moves on at once, and never carries over to another trip', () => {
    const a = steadyTrip(null, at(2), 0);
    expect(nextOf(steadyTrip(a, at(3), 15_000).trip)).toBe(3);
    expect(nextOf(steadyTrip(a, at(1, 'other'), 15_000).trip)).toBe(1);
  });
});

describe('counting stops', () => {
  const trip = (statuses: TripStopTime['status'][], ids = 'ABCDE'): TripStopTime[] =>
    statuses.map((status, i) => ({ stopId: ids[i], stopName: ids[i], status }));

  it('does not count the stop the vehicle is standing at', () => {
    expect(stopsToGo(trip(['departed', 'current', 'next', 'upcoming']), 3)).toBe(2);
    expect(stopsToGo(trip(['departed', 'departed', 'next', 'upcoming']), 3)).toBe(2);
  });
  it('reaches zero at the stop and stays there', () => {
    expect(stopsToGo(trip(['departed', 'departed', 'current']), 2)).toBe(0);
    expect(stopsToGo(trip(['departed', 'departed', 'departed', 'next']), 2)).toBe(0);
  });
  it('is unknown without a position', () => {
    expect(stopsToGo(trip(['upcoming', 'upcoming']), 1)).toBeNull();
    expect(stopsToGo([], -1)).toBeNull();
  });
  it('gets off at the call after boarding, not the first by that name', () => {
    const stops = trip(['departed', 'departed', 'next', 'upcoming'], 'BABC');
    expect(legSpan(stops, { boardStopId: 'A', alightStopId: 'B' })).toEqual({ board: 1, alight: 2 });
  });
});

describe('pathForTrip', () => {
  const path: Array<[number, number]> = [[-80, 43], [-79.8, 43.1], [-79.6, 43.1], [-79.4, 43.2]];
  it('keeps only the stretch the trip runs, in either direction', () => {
    expect(pathForTrip(path, [[-79.8, 43.1], [-79.6, 43.1]])).toEqual(path.slice(1, 3));
    expect(pathForTrip(path, [[-79.6, 43.1], [-79.8, 43.1]])).toEqual(path.slice(1, 3));
  });
  it('refuses a path that misses one of its stops', () => {
    expect(pathForTrip(path, [[-80, 43], [-79.7, 43.4], [-79.4, 43.2]])).toBeNull();
  });
});

describe('the leg drawn on the board', () => {
  const run = (...statuses: string[]) =>
    statuses.map((status, i) => ({ stopId: String(i), stopName: String(i), status })) as never;

  it('finishes the leg on arrival and opens the next one on leaving', () => {
    expect(legInView(run('departed', 'next', 'upcoming'))).toEqual({ from: 0, to: 1, arrived: false });
    // Same leg, so the same track: the icon runs to its end and stays there.
    expect(legInView(run('departed', 'current', 'next'))).toEqual({ from: 0, to: 1, arrived: true });
    expect(legInView(run('departed', 'departed', 'next'))).toEqual({ from: 1, to: 2, arrived: false });
  });

  it('starts at the first stop and ends at the last', () => {
    expect(legInView(run('current', 'next', 'upcoming'))).toEqual({ from: 0, to: 1, arrived: false });
    expect(legInView(run('departed', 'departed', 'current'))).toEqual({ from: 1, to: 2, arrived: true });
    expect(legInView(run('upcoming', 'upcoming'))).toBeNull();
  });
});

describe('answers that arrive out of order', () => {
  const at = (iso: string, longitude: number) =>
    ({ id: 'trip-1635', updatedAt: iso, longitude, latitude: 43.4 }) as never;

  it('keeps a newer position over an older one from another server', () => {
    const newest = new Map();
    const now = Date.parse('2026-12-23T03:34:00Z');
    newestFixes(newest, [at('2026-12-23T03:33:20Z', -79.7)], now);
    const [vehicle] = newestFixes(newest, [at('2026-12-23T03:33:05Z', -79.6)], now);
    expect(vehicle.longitude).toBe(-79.7);
    expect(newestFixes(newest, [at('2026-12-23T03:33:50Z', -79.8)], now)[0].longitude).toBe(-79.8);
    // A vehicle that has stopped being listed is not brought back.
    expect(newestFixes(newest, [], now)).toEqual([]);
  });

  it('does the same for a trip', () => {
    const trip = (iso: string) => ({ id: 't', stops: [], vehicle: at(iso, -79.7) }) as never;
    const first = steadyTrip(null, trip('2026-12-23T03:33:20Z'), 0);
    expect(steadyTrip(first, trip('2026-12-23T03:33:05Z'), 1)).toBe(first);
  });
});

describe('a trip moved on before it has arrived', () => {
  // Stops every 0.05 of longitude; the vehicle runs west to east.
  const trip = (minute: number, longitude: number, ...statuses: string[]) =>
    ({
      id: 't',
      stops: statuses.map((status, i) => ({ stopId: String(i), status, lat: 43.4, lon: -79.7 + i * 0.05 })),
      vehicle: { updatedAt: new Date(minute * 60_000).toISOString(), latitude: 43.4, longitude },
    }) as never;
  const next = (t: { trip: { stops: Array<{ status: string }> } }) =>
    t.trip.stops.findIndex((s) => s.status === 'next' || s.status === 'current');

  const rolling = steadyTrip(null, trip(1, -79.655, 'departed', 'next', 'upcoming'), 0);

  it('waits for the stop while it is still closing on it', () => {
    expect(next(steadyTrip(rolling, trip(2, -79.652, 'departed', 'departed', 'next'), 1))).toBe(1);
    // The same report, read differently by another server.
    expect(next(steadyTrip(rolling, trip(1, -79.655, 'departed', 'departed', 'next'), 1))).toBe(1);
  });

  it('moves on once it is past, or has jumped well beyond', () => {
    expect(next(steadyTrip(rolling, trip(2, -79.648, 'departed', 'departed', 'next'), 1))).toBe(2);
    expect(next(steadyTrip(rolling, trip(5, -79.62, 'departed', 'departed', 'next'), 1))).toBe(2);
    expect(next(steadyTrip(rolling, trip(2, -79.65, 'departed', 'current', 'next'), 1))).toBe(1);
  });
});
