import { describe, expect, it } from 'vitest';
import { autoAlertsForLeg } from '@/lib/client/activeTrip';
import type { TripDetail } from '@/lib/transit/types';

/**
 * Which stops a journey arms by itself, and — the point of these — which it
 * must not. Every one of these is a notification a rider would otherwise get
 * without asking for it and without needing it.
 */

const stop = (id: string, name: string) => ({
  stopId: id,
  stopName: name,
  status: 'upcoming' as const,
  scheduledArrival: '2026-10-18T09:00:00.000Z',
  scheduledDeparture: '2026-10-18T09:01:00.000Z',
});

const trip = (ids: string[]): TripDetail =>
  ({
    id: 'trip-1',
    tripNumber: '1639',
    routeName: 'Lakeshore West',
    stops: ids.map((id) => stop(id, id)),
  }) as unknown as TripDetail;

const leg = (boardStopId: string, alightStopId: string) => ({
  tripId: 'trip-1',
  boardStopId,
  boardStopName: boardStopId,
  alightStopId,
  alightStopName: alightStopId,
});

describe('autoAlertsForLeg', () => {
  const line = ['UN', 'EX', 'MI', 'LO', 'PO', 'CL', 'OA', 'BO'];

  // It used to be three stops, a notification each, all worded alike.
  it('sets one alert, on the stop the rider gets off at', () => {
    expect(autoAlertsForLeg(trip(line), leg('UN', 'OA'), true)).toMatchObject([
      { stopId: 'OA', role: 'alight', boardStopId: 'UN' },
    ]);
  });

  it('knows a change from an arrival, and what it is a change to', () => {
    const [alert] = autoAlertsForLeg(trip(line), { ...leg('UN', 'OA'), then: '4:39 p.m. 18 bus' }, false);
    expect(alert).toMatchObject({ stopId: 'OA', role: 'change', then: '4:39 p.m. 18 bus' });
  });

  it('goes by the call after the one they board at', () => {
    const loop = trip(['UN', 'EX', 'UN', 'MI']);
    loop.stops[2].scheduledArrival = loop.stops[2].scheduledDeparture = '2026-10-18T10:00:00.000Z';
    expect(autoAlertsForLeg(loop, leg('EX', 'UN'), true)[0].departsAt).toBe('2026-10-18T10:00:00.000Z');
  });

  it('says nothing about a destination that is not on this trip', () => {
    expect(autoAlertsForLeg(trip(line), leg('UN', 'NOWHERE'), true)).toEqual([]);
  });

  it('carries what the server needs to watch the stop while the phone sleeps', () => {
    const [first] = autoAlertsForLeg(trip(line), leg('UN', 'OA'), true);
    expect(first.tripNumber).toBe('1639');
    expect(first.departsAt).toBeTruthy();
  });
});
