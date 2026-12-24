import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decidePlatform } from '@/lib/transit/platformRules';
import { decideArrival, watchKey } from '@/lib/transit/watchRules';
import type { TripDetail, TripStopTime } from '@/lib/transit/types';

const NOW = Date.parse('2026-12-23T18:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

/** Niagara Falls → Stanley → Burlington, with Burlington due in `due` minutes. */
function trip(status: TripStopTime['status'], due: number, extra: Partial<TripDetail> = {}) {
  return {
    id: 't',
    tripNumber: '12860',
    cancelled: false,
    vehicle: { latitude: 43.1, longitude: -79.07 },
    stops: [
      { stopId: 'NI', stopName: 'Niagara Falls', status: status === 'next' ? 'departed' : 'next' },
      { stopId: 'BU', stopName: 'Burlington', lat: 43.34, lon: -79.81, status, scheduledArrival: at(due) },
    ],
    updatedAt: at(0),
    ...extra,
  } as unknown as TripDetail;
}
const watch = (minutes: number) => ({ stopId: 'BU', departsAt: at(minutes) });

describe('watchKey', () => {
  const phone = `https://wns2-bl2p.notify.windows.com/w/?token=${'x'.repeat(390)}`;

  // Seen on production: three alerts set, only the last one ever arrived.
  it('keeps every alert on one phone apart', () => {
    const keys = [
      watchKey(phone, '6317', 'DW', 'arrival'),
      watchKey(phone, '1715', 'WR', 'arrival'),
      watchKey(phone, '1715', 'BU', 'arrival'),
      watchKey(phone, '1715', 'BU', 'platform'),
      watchKey(`${phone}y`, '1715', 'BU', 'platform'),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('is the same alert when it is set twice', () => {
    expect(watchKey(phone, '1', 'BU', 'arrival')).toBe(watchKey(phone, '1', 'BU', 'arrival'));
  });
});

describe('decideArrival', () => {
  it('does not say Burlington is next while the bus is still in Niagara Falls', () => {
    expect(decideArrival(watch(55), trip('next', 55), NOW)).toEqual({ do: 'wait' });
  });

  it('speaks up a few minutes out', () => {
    expect(decideArrival(watch(3), trip('next', 3), NOW)).toEqual({ do: 'send', say: 'near', minutes: 3 });
  });

  it('goes by the vehicle when it is early', () => {
    const early = trip('next', 12, {
      vehicle: { latitude: 43.345, longitude: -79.81 } as unknown as TripDetail['vehicle'],
    });
    expect(decideArrival(watch(12), early, NOW)).toMatchObject({ do: 'send', say: 'near' });
  });

  it('counts the delay, and waits for a late vehicle however late it is', () => {
    const late = { delaySeconds: 40 * 60 };
    expect(decideArrival(watch(-20), trip('next', -20, late), NOW)).toEqual({ do: 'wait' });
    expect(decideArrival(watch(-20), trip('upcoming', -20, late), NOW)).toEqual({ do: 'wait' });
    expect(decideArrival(watch(-37), trip('next', -37, late), NOW)).toMatchObject({ say: 'near' });
  });

  it('says so at the stop, and just after it, but not long after', () => {
    expect(decideArrival(watch(0), trip('current', 0), NOW)).toEqual({ do: 'send', say: 'here' });
    expect(decideArrival(watch(-2), trip('departed', -2), NOW)).toEqual({ do: 'send', say: 'passed' });
    expect(decideArrival(watch(-9), trip('departed', -9), NOW)).toEqual({ do: 'expire' });
  });

  describe('with no live position', () => {
    // Without a position the page can only mark a stop departed by the clock.
    const dark = (due: number) =>
      trip(due < 0 ? 'departed' : 'upcoming', due, {
        vehicle: null,
        stops: trip(due < 0 ? 'departed' : 'upcoming', due).stops.slice(1),
      });

    it('falls back to the timetable, and never claims to have seen it', () => {
      expect(decideArrival(watch(10), dark(10), NOW)).toEqual({ do: 'wait' });
      expect(decideArrival(watch(1), dark(1), NOW)).toEqual({ do: 'send', say: 'due' });
      expect(decideArrival(watch(-1), dark(-1), NOW)).toEqual({ do: 'send', say: 'due' });
      expect(decideArrival(watch(-30), dark(-30), NOW)).toEqual({ do: 'expire' });
    });

    it('rides out a short gap in the feed, then remembers how late it was', () => {
      const blip = { at: NOW - 2 * 60_000, delaySeconds: 1800 };
      expect(decideArrival(watch(-1), dark(-1), NOW, blip)).toEqual({ do: 'wait' });
      const gone = { at: NOW - 11 * 60_000, delaySeconds: 1800 };
      expect(decideArrival(watch(-1), dark(-1), NOW, gone)).toEqual({ do: 'wait' });
      expect(decideArrival(watch(-29), dark(-29), NOW, gone)).toEqual({ do: 'send', say: 'due' });
    });
  });

  it('lets go of a trip that no longer exists', () => {
    expect(decideArrival(watch(5), null, NOW)).toEqual({ do: 'wait' });
    expect(decideArrival(watch(-11), null, NOW)).toEqual({ do: 'expire' });
  });
});

describe('decidePlatform', () => {
  it('sends the platform once it is posted', () => {
    expect(decidePlatform(watch(20), {}, NOW)).toEqual({ do: 'wait' });
    expect(decidePlatform(watch(8), { platform: 'Platform 12' }, NOW)).toEqual({
      do: 'send',
      say: 'posted',
      platform: 'Platform 12',
    });
  });

  it('says a cancelled train is cancelled rather than going quiet', () => {
    const view = { cancelled: true, platform: 'Platform 12' };
    expect(decidePlatform(watch(20), view, NOW)).toEqual({ do: 'send', say: 'cancelled' });
  });

  it('keeps waiting while a late train is still on the board', () => {
    expect(decidePlatform(watch(-25), {}, NOW)).toEqual({ do: 'wait' });
    expect(decidePlatform(watch(-25), undefined, NOW)).toEqual({ do: 'expire' });
    expect(decidePlatform(watch(-300), {}, NOW)).toEqual({ do: 'expire' });
  });
});

/** The whole pass, with only GO and the push service stood in for. */
describe('the tick', () => {
  const sent: string[] = [];
  const popups: unknown[] = [];
  let signed = false;
  let platform = 'Platform 2';
  beforeEach(() => {
    signed = false;
    platform = 'Platform 2';
    popups.length = 0;
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    sent.length = 0;
    vi.resetModules();
    vi.stubEnv('VAPID_PRIVATE_KEY', 'x');
    vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'y');
    for (const name of ['UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL', 'REDIS_REST_URL']) vi.stubEnv(name, '');
    vi.doMock('web-push', () => ({
      default: {
        setVapidDetails: () => void (signed = true),
        sendNotification: async (_: unknown, body: string) => {
          if (!signed) throw Object.assign(new Error('unsigned'), { statusCode: 401 });
          sent.push(JSON.parse(body).title);
          popups.push(JSON.parse(body).popup);
        },
      },
    }));
    vi.doMock('@/lib/transit/gtfs', () => ({
      getStop: async () => null,
      getRoute: async () => null,
      findTrip: async () => null,
    }));
    vi.doMock('@/lib/transit/sources/goTrackerBoards', () => ({
      getLiveBoard: async () => ({ byTrip: new Map([['1619', { cancelled: false }]]) }),
    }));
    vi.doMock('@/lib/transit/provider', () => ({
      getProvider: async () => ({
        getTrip: async () => trip('next', 3),
        getAlerts: async () => [],
        getDepartures: async () => [
          { tripNumber: '16421', vehicleType: 'bus', platform },
          // GO's plan for a train it has not called yet: not to be sent.
          { tripNumber: '1619', vehicleType: 'train', platform: 'Platform 7' },
        ],
      }),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('can send when nothing but a test is waiting', async () => {
    const { runPlatformTick } = await import('@/lib/transit/platformWatch');
    const { queueTest } = await import('@/lib/transit/pushTest');
    await queueTest({
      endpoint: `https://web.push.apple.com/${'Q'.repeat(180)}`,
      keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    });
    await runPlatformTick(NOW);
    expect(sent).toHaveLength(1);
  });

  it('delivers every alert a phone set, once each', async () => {
    const { addWatch, listWatches, runPlatformTick } = await import('@/lib/transit/platformWatch');
    const subscription = {
      endpoint: `https://web.push.apple.com/${'Q'.repeat(180)}`,
      keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    };
    const base = { subscription, departsAt: at(3), createdAt: NOW };
    const arrival = { ...base, kind: 'arrival' as const, stopId: 'BU', stopName: 'Burlington GO' };
    await addWatch({ ...arrival, tripId: 'a', tripNumber: '1' });
    await addWatch({ ...arrival, tripId: 'b', tripNumber: '2' });
    const union = { ...base, kind: 'platform' as const, stopId: 'UN', stopName: 'Union Station GO' };
    await addWatch({ ...union, tripNumber: '16421' });
    await addWatch({ ...union, tripNumber: '1619' });

    await runPlatformTick(NOW);
    expect(sent.sort()).toEqual(['🔔 BURLINGTON IS NEXT', '🔔 BURLINGTON IS NEXT', '🟢 PLATFORM 2']);

    vi.setSystemTime(NOW + 60_000);
    await runPlatformTick(NOW + 60_000);
    expect(sent).toHaveLength(3);
    // The bus has its platform and stays watched: it may yet be moved.
    expect((await listWatches()).map((w) => w.value.tripNumber).sort()).toEqual(['1619', '16421']);
  });

  it('says so when a platform is changed, and only then', async () => {
    const { addWatch, dropWatch, listWatches, runPlatformTick } = await import('@/lib/transit/platformWatch');
    const subscription = {
      endpoint: `https://web.push.apple.com/${'Q'.repeat(180)}`,
      keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    };
    const bus = { subscription, kind: 'platform' as const, stopId: 'UN', stopName: 'Union Station GO', tripNumber: '16421', departsAt: at(20), createdAt: NOW };
    const minute = async (n: number) => {
      vi.setSystemTime(NOW + n * 60_000);
      await runPlatformTick(NOW + n * 60_000);
    };

    // Set from a board that already says 2, so 2 is not news.
    await addWatch({ ...bus, told: { platform: 'Platform 2', at: NOW } });
    await minute(1);
    expect(sent).toEqual([]);
    platform = 'Platform 14';
    await minute(2);
    await minute(3);
    expect(sent).toEqual(['⚠️ NOW PLATFORM 14, NOT 2']);
    expect(popups).toEqual([expect.objectContaining({ say: 'changed', platform: 'Platform 14', from: 'Platform 2', stopId: 'UN' })]);

    // Turned off is off, whatever happens to the platform.
    await dropWatch(subscription.endpoint, '16421', 'UN');
    platform = 'Platform 3';
    await minute(4);
    expect(sent).toHaveLength(1);
    expect(await listWatches()).toEqual([]);
  });
});
