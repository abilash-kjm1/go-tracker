import 'server-only';

import type { PlatformView } from './platformRules';
import { getProvider } from './provider';
import { type LiveBoard, getLiveBoard } from './sources/goTrackerBoards';
import type { Departure } from './types';

export interface StopBoards {
  board: LiveBoard;
  rows: Departure[];
}

/** Both boards for a stop, once, however many people are waiting on it. */
export async function loadStopBoards(stopId: string): Promise<StopBoards> {
  const provider = await getProvider();
  const [board, rows] = await Promise.all([
    getLiveBoard(stopId),
    provider.getDepartures(stopId, { limit: 120 }).catch(() => []),
  ]);
  return { board, rows };
}

/**
 * What a rider looking at this stop would see for this trip.
 *
 * Union's own board lists trains only, so a bus bay there comes from the
 * station page, and an alert that read just the board could never fire for
 * one. A train is taken from the board alone: elsewhere its platform can be
 * GO's plan rather than something it has posted.
 */
export function platformView(
  watch: { tripId?: string; tripNumber: string },
  { board, rows }: StopBoards,
): PlatformView | undefined {
  const posted = board.byTrip.get(watch.tripNumber);
  const row = rows.find((r) =>
    watch.tripId ? r.tripId === watch.tripId : r.tripNumber === watch.tripNumber,
  );
  if (!posted && !row) return undefined;
  return {
    platform: posted?.platform ?? (row?.vehicleType === 'bus' ? row.platform : undefined),
    cancelled: posted?.cancelled || row?.cancelled,
    leaves: posted?.expectedTime ?? row?.estimatedTime,
  };
}
