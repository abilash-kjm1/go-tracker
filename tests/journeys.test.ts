import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One line, one direct train in the morning and one in the afternoon: the
 * thinnest a direct service gets, and the case where the planner also runs its
 * deeper search and has to put the two answers together.
 */
const hour = (h: number) => h * 3600;
const trip = (n: string, departs: number) => ({
  i: `20261229-KI-${n}`,
  n,
  r: 'KI',
  h: 'Kitchener',
  d: 0 as const,
  s: [
    ['UN', null, hour(departs)],
    ['KI', hour(departs + 1.5), null],
  ],
});
const trips = [trip('3001', 8), trip('3009', 9), trip('3019', 17)];

vi.mock('@/lib/transit/gtfs', async (original) => ({
  ...(await original<object>()),
  getStop: async (id: string) => ({ id, name: id, modes: ['train'], routeIds: ['KI'] }),
  getRoute: async () => ({ id: 'KI', code: 'KI', name: 'Kitchener', type: 'train' }),
  getRelatedStops: async () => [],
  getSiteMap: async () => new Map(),
  getDaySchedule: async (key: string) => {
    if (key !== '20261229') throw new Error('outside the snapshot');
    return { dateKey: key, trips: new Map(trips.map((t) => [t.i, t])), tripsByNumber: new Map(), byStop: new Map() };
  },
}));
vi.mock('@/lib/transit/sources/goTrackerBoards', async (original) => ({
  ...(await original<object>()),
  getLiveBoard: async () => null,
}));

const { planJourneys } = await import('@/lib/transit/journeys');

const plan = async (at: string) => {
  vi.setSystemTime(new Date(at));
  return (await planJourneys({ fromStopId: 'UN', toStopId: 'KI' })).map((j) => j.legs[0].tripNumber);
};

describe('a trip with few direct trains', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));

  it('does not offer the morning trains in the afternoon', async () => {
    expect(await plan('2026-12-29T14:55:00-05:00')).toEqual(['3019']);
  });

  it('still offers every train that has not left', async () => {
    expect(await plan('2026-12-29T07:30:00-05:00')).toEqual(['3001', '3009']);
  });
});
