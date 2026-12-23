import type { TripStopTime } from '@/lib/transit/types';

/**
 * Where a rider's own leg sits inside the vehicle's trip.
 *
 * The alighting stop is looked for *after* the boarding one: a trip that calls
 * at the same terminal twice would otherwise be counted to the wrong call.
 */
export function legSpan(
  stops: TripStopTime[],
  leg: { boardStopId: string; alightStopId: string },
): { board: number; alight: number } {
  const board = stops.findIndex((s) => s.stopId === leg.boardStopId);
  const alight = stops.findIndex((s, i) => i > board && s.stopId === leg.alightStopId);
  return { board, alight };
}

/**
 * How many stops are left, counting the one the rider gets off at.
 *
 * Counted from the stop ahead, never from the one the vehicle is standing in.
 * Both are marked while it waits at a platform, and counting from the first of
 * them said "3 stops to go" at a stop from which there were two.
 *
 * Null when nothing says where the vehicle is.
 */
export function stopsToGo(stops: TripStopTime[], alight: number): number | null {
  const target = stops[alight];
  if (!target) return null;
  if (target.status === 'departed' || target.status === 'current') return 0;
  const next = stops.findIndex((s) => s.status === 'next');
  return next < 0 ? null : Math.max(0, alight - next + 1);
}

/**
 * The leg to draw, as stop indexes, or null when nothing places the vehicle.
 *
 * Standing at a stop belongs to the leg that got it there. Drawn as the start
 * of the next one, the icon crossed the line, reached 85%, and at the moment it
 * arrived was thrown back to the far left: correct about the stop, and exactly
 * what a bus going backwards looks like. So it finishes the line and waits at
 * the end of it, and the next leg opens when it pulls out.
 */
export function legInView(
  stops: TripStopTime[],
): { from: number; to: number; arrived: boolean } | null {
  const here = stops.findIndex((s) => s.status === 'current');
  if (here > 0) return { from: here - 1, to: here, arrived: true };
  if (here === 0) return stops.length > 1 ? { from: 0, to: 1, arrived: false } : null;
  const next = stops.findIndex((s) => s.status === 'next');
  return next > 0 ? { from: next - 1, to: next, arrived: false } : null;
}
