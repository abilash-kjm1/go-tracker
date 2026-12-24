import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CommuteCheck,
  type CommuteTold,
  assess,
  commuteMessage,
  decideCommute,
  describeDays,
  dueOccurrence,
  findUsual,
  nextOccurrence,
  nowTold,
  wallClock,
} from '@/lib/transit/commuteRules';
import type { Departure, Journey } from '@/lib/transit/types';

/** Toronto is UTC-5 in winter: 12:10Z is 7:10 in the morning. */
const utc = (s: string) => Date.parse(`2027-01-${s}:00Z`);
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;

const weekdays = { days: [1, 2, 3, 4, 5], time: '07:10', lead: 30, services: ['LW'] };
// Wednesday 6 January 2027.
const DEPARTS = utc('06T12:10');
const due = { date: '20270106', departs: DEPARTS };

const leg = (id: string, service: string, leaves: number, arrives: number, stop = 'Burlington GO') =>
  ({
    id,
    tripId: id,
    stopId: stop,
    stopName: stop,
    serviceCode: service,
    vehicleType: 'train',
    scheduledTime: iso(leaves),
    arrivalTime: iso(arrives),
    cancelled: false,
  }) as unknown as Departure;
const journey = (...legs: Departure[]): Journey => ({
  id: legs.map((l) => l.id).join('|'),
  legs,
  transfers: legs.length - 1,
  departureTime: legs[0].scheduledTime,
  arrivalTime: legs.at(-1)!.arrivalTime!,
  durationMinutes: 60,
  connectionMinutes: [],
  realtime: false,
});
const direct = (id: string, service: string, minutes: number) =>
  journey(leg(id, service, DEPARTS + minutes * MIN, DEPARTS + (minutes + 60) * MIN));

describe('which day', () => {
  it('is due from the lead time before, and not a minute sooner', () => {
    expect(dueOccurrence(weekdays, DEPARTS - 31 * MIN)).toBeNull();
    expect(dueOccurrence(weekdays, DEPARTS - 30 * MIN)).toEqual(due);
  });

  it('skips the days it is not taken', () => {
    // Friday evening: the next one is Monday.
    expect(nextOccurrence(weekdays, utc('08T23:00'))).toEqual({ date: '20270111', departs: utc('11T12:10') });
    // Saturday at the same hour is nobody's commute.
    expect(dueOccurrence(weekdays, utc('09T12:00'))).toBeNull();
  });

  it('is still today while a late one may be coming', () => {
    expect(nextOccurrence(weekdays, DEPARTS + 20 * MIN)?.date).toBe('20270106');
    expect(nextOccurrence(weekdays, DEPARTS + 20 * MIN, 0)?.date).toBe('20270107');
  });

  it('reaches back over midnight for one just after it', () => {
    // 12:10 a.m. on Thursday, asked about at 11:50 p.m. on Wednesday.
    const late = { days: [4], time: '00:10', lead: 30 };
    expect(dueOccurrence(late, utc('07T04:50'))).toEqual({ date: '20270107', departs: utc('07T05:10') });
  });

  it('keeps its time on the clock when the clocks change', () => {
    const at = (s: string) => nextOccurrence({ days: [1], time: '07:10' }, Date.parse(s))!.departs;
    expect(iso(at('2027-03-08T00:00:00Z'))).toBe('2027-03-08T12:10:00.000Z');
    expect(iso(at('2027-03-14T18:00:00Z'))).toBe('2027-03-15T11:10:00.000Z');
    expect(wallClock('2027-03-15T11:10:00.000Z')).toBe('07:10');
  });
});

describe('which trip', () => {
  it('is the same service when two leave together', () => {
    const list = [direct('bus', '18', 0), direct('train', 'LW', 0)];
    expect(findUsual(weekdays, DEPARTS, list)?.id).toBe('train');
  });

  it('follows it a few minutes, which is a new timetable', () => {
    expect(findUsual(weekdays, DEPARTS, [direct('a', 'LW', 4), direct('b', 'LW', 19)])?.id).toBe('a');
  });

  it('does not pass another train or another service off as it', () => {
    expect(findUsual(weekdays, DEPARTS, [direct('a', 'LW', 32)])).toBeNull();
    expect(findUsual(weekdays, DEPARTS, [direct('bus', '18', 4)])).toBeNull();
  });
});

describe('how it is doing', () => {
  const usual = direct('u', 'LW', 0);
  const list = [usual, direct('n', 'LW', 15), direct('m', 'LW', 30)];
  const live = (rows: Record<string, Partial<Departure>>) => (l: Departure) =>
    rows[l.tripId!] && ({ cancelled: false, realtime: true, ...rows[l.tripId!] } as Departure);
  const look = (rows: Record<string, Partial<Departure>>, ok = true) =>
    assess(weekdays, DEPARTS, list, live(rows), ok);

  it('only says on time when something is actually reporting it', () => {
    expect(look({ u: { delaySeconds: 30 } }).state).toBe('ontime');
    expect(look({ u: {} }).state).toBe('clear');
    expect(look({}).state).toBe('clear');
    expect(look({}, false).state).toBe('unchecked');
  });

  it('is late from three minutes, with the new time', () => {
    expect(look({ u: { delaySeconds: 170 } })).toMatchObject({ state: 'ontime', delayMinutes: 2 });
    expect(look({ u: { delaySeconds: 545 } })).toMatchObject({
      state: 'late',
      delayMinutes: 9,
      expected: iso(DEPARTS + 545_000),
    });
  });

  it('offers the next one that is itself running', () => {
    const check = look({ u: { cancelled: true }, n: { cancelled: true } });
    expect(check).toMatchObject({ state: 'cancelled', next: { departs: iso(DEPARTS + 30 * MIN) } });
  });

  it('says a holiday has no such train rather than that it was cancelled', () => {
    const check = assess(weekdays, DEPARTS, [direct('n', 'LW', 32)], () => undefined, true);
    expect(check).toMatchObject({ state: 'absent', next: { departs: iso(DEPARTS + 32 * MIN) } });
  });

  describe('with a change', () => {
    const plan = { services: ['LW', '12'] };
    const both = journey(
      leg('t', 'LW', DEPARTS, DEPARTS + 60 * MIN),
      leg('b', '12', DEPARTS + 70 * MIN, DEPARTS + 130 * MIN, 'Burlington GO Bus'),
    );
    const with_ = (rows: Record<string, Partial<Departure>>) => assess(plan, DEPARTS, [both], live(rows), true);

    it('notices the second half being cancelled', () => {
      expect(with_({ b: { cancelled: true } })).toMatchObject({
        state: 'cancelled',
        cancelledFrom: 'Burlington GO Bus',
      });
    });

    it('notices the change becoming impossible, and the bus waiting', () => {
      expect(with_({ t: { delaySeconds: 9 * 60 } }).missedAt).toBeUndefined();
      expect(with_({ t: { delaySeconds: 12 * 60 } }).missedAt).toBe('Burlington GO Bus');
      expect(with_({ t: { delaySeconds: 12 * 60 }, b: { delaySeconds: 300 } }).missedAt).toBeUndefined();
    });
  });
});

describe('whether to say so', () => {
  const check = (state: CommuteCheck['state'], delayMinutes = 0, extra: Partial<CommuteCheck> = {}): CommuteCheck => ({
    state,
    departs: iso(DEPARTS),
    expected: iso(DEPARTS + delayMinutes * MIN),
    delayMinutes,
    ...extra,
  });
  const told = (c: CommuteCheck): CommuteTold => nowTold(due, c, undefined);
  const at = DEPARTS - 20 * MIN;
  const decide = (c: CommuteCheck, before?: CommuteTold, now = at) => decideCommute(weekdays, due, c, before, now);

  it('says it once, and again the next day', () => {
    expect(decide(check('ontime'))).toBe('send');
    expect(decide(check('ontime'), told(check('ontime')))).toBe('wait');
    expect(decide(check('ontime'), { ...told(check('ontime')), date: '20270105' })).toBe('send');
  });

  it('puts itself right when it stops being true', () => {
    const fine = told(check('clear'));
    expect(decide(check('cancelled'), fine)).toBe('correct');
    expect(decide(check('late', 4), fine)).toBe('wait');
    expect(decide(check('late', 6), fine)).toBe('correct');
    // Made the time back: whoever sets off for the late one will miss it.
    expect(decide(check('ontime', 1), told(check('late', 15)))).toBe('correct');
    // Running after all.
    expect(decide(check('ontime'), told(check('cancelled')))).toBe('correct');
    expect(decide(check('late', 4, { missedAt: 'Burlington' }), told(check('late', 4)))).toBe('correct');
  });

  it('says when the platform it gave has been changed', () => {
    const on = (platform?: string, delay = 0) => check('ontime', delay, { platform });
    const three = nowTold(due, on('Platform 3'), undefined, at - 6 * MIN);
    expect(decide(on('Platform 3'), three)).toBe('wait');
    expect(decide(on(undefined), three)).toBe('wait');
    expect(decide(on('Platform 5'), three)).toBe('correct');
    // Given none, there is nothing to put right.
    expect(decide(on('Platform 5'), told(on()))).toBe('wait');

    const five = nowTold(due, on('Platform 5'), three, at);
    expect(decide(on('Platform 5'), five, at + MIN)).toBe('wait');
    expect(decide(on('Platform 3'), five, at + MIN)).toBe('wait');
    // A board that goes quiet about it does not make us forget what we said.
    expect(nowTold(due, on(undefined, 9), five, at + MIN).platform?.platform).toBe('Platform 5');
  });

  it('is quiet once it has gone', () => {
    expect(decide(check('cancelled'), told(check('ontime')), DEPARTS + MIN)).toBe('wait');
    expect(decide(check('late', 20), told(check('late', 5)), DEPARTS + 10 * MIN)).toBe('correct');
  });

  it('does not take a feed that has gone quiet for news', () => {
    expect(decide(check('unchecked'), told(check('late', 12)))).toBe('wait');
    // Nothing to go on: hold off for half the time, then own up.
    expect(decide(check('unchecked'))).toBe('wait');
    expect(decide(check('unchecked'), undefined, DEPARTS - 15 * MIN)).toBe('send');
  });

  it('cannot be made to nag', () => {
    let last: CommuteTold | undefined;
    let sent = 0;
    for (let i = 0; i < 20; i++) {
      const c = check(i % 2 ? 'cancelled' : 'ontime');
      if (decide(c, last) === 'wait') continue;
      sent += 1;
      last = nowTold(due, c, last);
    }
    expect(sent).toBe(4);
  });
});

describe('how it reads', () => {
  const plan = { id: 'x', fromName: 'Burlington GO', toName: 'Union Station GO' };
  const base = { departs: iso(DEPARTS), expected: iso(DEPARTS), delayMinutes: 0 };
  const next = { departs: iso(DEPARTS + 15 * MIN), arrives: iso(DEPARTS + 75 * MIN) };

  it('says the whole thing in the title', () => {
    const title = (c: Partial<CommuteCheck> & Pick<CommuteCheck, 'state'>) =>
      commuteMessage(plan, { ...base, ...c }).title;
    expect(title({ state: 'ontime' })).toBe('✅ 7:10 TO UNION STATION IS ON TIME');
    expect(title({ state: 'clear' })).toBe('✅ 7:10 TO UNION STATION: NO DELAYS REPORTED');
    expect(title({ state: 'late', delayMinutes: 9 })).toBe('🟠 7:10 TO UNION STATION IS 9 MIN LATE');
    expect(title({ state: 'cancelled' })).toBe('❌ 7:10 TO UNION STATION IS CANCELLED');
    expect(title({ state: 'absent' })).toBe('❌ NO 7:10 TO UNION STATION TODAY');
  });

  it('says what to do about it underneath', () => {
    expect(commuteMessage(plan, { ...base, state: 'cancelled', next }).body).toBe(
      'Next: 7:25 a.m., arriving 8:25 a.m.',
    );
    expect(
      commuteMessage(plan, { ...base, state: 'ontime', delayMinutes: 2, expected: iso(DEPARTS + 2 * MIN), platform: 'Platform 2' }).body,
    ).toBe('Leaves Burlington at 7:12 a.m., 2 min after its time. Platform 2.');
  });

  it('leads with the new platform', () => {
    const message = commuteMessage(plan, { ...base, state: 'ontime', platform: 'Platform 5' }, 'Platform 3');
    expect(message.title).toBe('⚠️ PLATFORM CHANGED: NOW 5');
    expect(message.body).toBe(
      '👉 Go to Platform 5, not Platform 3.\n🚉 The 7:10 to Union Station leaves Burlington at 7:10 a.m.',
    );
    expect(message).toMatchObject({ loud: true, replaces: commuteMessage(plan, { ...base, state: 'ontime' }).tag });
    expect(message.popup).toMatchObject({ say: 'changed', platform: 'Platform 5', from: 'Platform 3' });
    expect(commuteMessage(plan, { ...base, state: 'ontime', platform: 'Platform 5' }).popup).toBeUndefined();
  });

  it('never ends a sentence twice', () => {
    for (const state of ['ontime', 'clear', 'late', 'cancelled', 'absent', 'unchecked', 'unknown'] as const) {
      expect(commuteMessage(plan, { ...base, state, next, moved: true }).body).not.toMatch(/\.\./);
    }
    expect(commuteMessage(plan, { ...base, state: 'clear' }).body).toBe('Leaves Burlington at 7:10 a.m.');
  });

  it('names the days', () => {
    expect(describeDays([5, 1, 2, 3, 4])).toBe('Mon to Fri');
    expect(describeDays([0, 6])).toBe('Sat and Sun');
    expect(describeDays([0, 3, 1])).toBe('Mon, Wed, Sun');
  });
});

/** The whole pass, with only GO's data stood in for. */
describe('the check', () => {
  const subscription = {
    endpoint: `https://web.push.apple.com/${'Q'.repeat(180)}`,
    keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
  };
  const plan = {
    ...weekdays,
    id: 'morning',
    from: 'BU',
    fromName: 'Burlington GO',
    to: 'UN',
    toName: 'Union Station GO',
  };
  let row: Partial<Departure> | null;
  let plans = 0;
  let outcome: 'sent' | 'gone' | 'failed';
  const sent: string[] = [];
  const send = async (_: unknown, message: { title: string }) => {
    if (outcome === 'sent') sent.push(message.title);
    return outcome;
  };
  const load = () => import('@/lib/transit/commute');
  const tick = async (now: number) => {
    vi.setSystemTime(now);
    return (await load()).runCommutes(now, () => false, send);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: DEPARTS - 60 * MIN });
    vi.resetModules();
    for (const name of ['UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL', 'REDIS_REST_URL']) vi.stubEnv(name, '');
    sent.length = 0;
    plans = 0;
    outcome = 'sent';
    row = { cancelled: false, realtime: true, delaySeconds: 0 };
    vi.doMock('@/lib/transit/gtfs', () => ({ getMeta: async () => ({ dates: ['20270106', '20270107'] }) }));
    vi.doMock('@/lib/transit/journeys', () => ({
      planJourneys: async () => {
        plans += 1;
        return [direct('u', 'LW', 0), direct('n', 'LW', 15)];
      },
    }));
    vi.doMock('@/lib/transit/provider', () => ({
      getProvider: async () => ({
        getLiveVehicles: async () => [],
        getTrip: async () => null,
        getDepartures: async (stopId: string) => (row ? [{ tripId: 'u', stopId, ...row }] : []),
      }),
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('stays out of the way until it is time, then says it once', async () => {
    await (await load()).saveCommute(subscription, plan);
    expect(await tick(DEPARTS - 45 * MIN)).toEqual({});
    expect(plans).toBe(0);
    await tick(DEPARTS - 30 * MIN);
    await tick(DEPARTS - 29 * MIN);
    expect(sent).toEqual(['✅ 7:10 TO UNION STATION IS ON TIME']);
  });

  it('follows up a cancellation, and starts afresh the next day', async () => {
    await (await load()).saveCommute(subscription, plan);
    await tick(DEPARTS - 30 * MIN);
    row = { cancelled: true, realtime: true };
    await tick(DEPARTS - 12 * MIN);
    await tick(DEPARTS - 11 * MIN);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe('❌ 7:10 TO UNION STATION IS CANCELLED');
  });

  it('tries again when the push service does not take it', async () => {
    await (await load()).saveCommute(subscription, plan);
    outcome = 'failed';
    await tick(DEPARTS - 30 * MIN);
    outcome = 'sent';
    await tick(DEPARTS - 29 * MIN);
    expect(sent).toHaveLength(1);
  });

  it('lets go of a phone that is no longer there', async () => {
    const { commuteIds, saveCommute } = await load();
    await saveCommute(subscription, plan);
    await saveCommute(subscription, { ...plan, id: 'evening', time: '17:00' });
    outcome = 'gone';
    await tick(DEPARTS - 30 * MIN);
    expect(await commuteIds(subscription.endpoint)).toEqual([]);
  });

  it('keeps one copy through edits, and does not repeat itself when re-sent', async () => {
    const { commuteIds, dropCommutes, saveCommute } = await load();
    await saveCommute(subscription, plan);
    await tick(DEPARTS - 30 * MIN);
    // The app sends it again whenever it is opened.
    await saveCommute(subscription, plan);
    await tick(DEPARTS - 28 * MIN);
    expect(sent).toHaveLength(1);

    await saveCommute(subscription, { ...plan, lead: 60 });
    expect(await commuteIds(subscription.endpoint)).toEqual(['morning']);
    await dropCommutes(subscription.endpoint, 'morning');
    expect(await commuteIds(subscription.endpoint)).toEqual([]);
  });

  it('does not call a day beyond the timetable cancelled', async () => {
    const { checkCommute } = await load();
    const beyond = { date: '20270111', departs: utc('11T12:10') };
    expect((await checkCommute(plan, beyond, beyond.departs - 10 * MIN)).state).toBe('unknown');
  });
});
