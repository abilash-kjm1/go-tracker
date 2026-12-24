import { describe, expect, it } from 'vitest';
import { type StopAsk, decideStop, replacesTag, stopMessage, stopNews } from '@/lib/transit/stopRules';
import type { TripDetail, TripStopTime } from '@/lib/transit/types';

const NOW = Date.parse('2026-12-23T18:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

/** Niagara Falls → Stanley → Burlington. `ahead` is how many calls come before Burlington. */
function trip(due: number, ahead = 0, extra: Partial<TripDetail> = {}) {
  const status = (i: number): TripStopTime['status'] =>
    i < 2 - ahead ? 'departed' : i === 2 - ahead ? 'next' : 'upcoming';
  return {
    id: 't',
    tripNumber: '12860',
    vehicleType: 'bus',
    serviceCode: '12B',
    cancelled: false,
    vehicle: { latitude: 43.1, longitude: -79.07 },
    stops: [
      { stopId: 'NI', stopName: 'Niagara Falls', status: status(0), scheduledArrival: at(due - 50) },
      { stopId: 'ST', stopName: 'Stanley GO Bus', status: status(1), scheduledArrival: at(due - 2) },
      { stopId: 'BU', stopName: 'Burlington GO', lat: 43.34, lon: -79.81, status: status(2), scheduledArrival: at(due) },
    ],
    updatedAt: at(0),
    ...extra,
  } as unknown as TripDetail;
}
const withStatus = (due: number, status: TripStopTime['status']) => {
  const t = trip(due);
  t.stops[2].status = status;
  if (status === 'departed') t.stops.push({ stopId: 'AL', stopName: 'Aldershot GO', status: 'next' });
  return t;
};
const ask = (minutes: number, extra: Partial<StopAsk> = {}): StopAsk => ({ stopId: 'BU', departsAt: at(minutes), ...extra });

describe('decideStop', () => {
  it('does not say Burlington is next while the bus is still in Niagara Falls', () => {
    expect(decideStop(ask(55), trip(55), NOW)).toEqual({ do: 'wait' });
  });

  it('speaks at five minutes, once, and again when it is time to get off', () => {
    expect(decideStop(ask(6), trip(6), NOW)).toEqual({ do: 'wait' });
    expect(decideStop(ask(5), trip(5), NOW)).toMatchObject({ do: 'send', step: 'soon', minutes: 5, live: true });
    expect(decideStop(ask(4, { told: 'soon' }), trip(4), NOW)).toEqual({ do: 'wait' });
    expect(decideStop(ask(3, { told: 'soon' }), trip(3), NOW)).toMatchObject({ step: 'next', minutes: 3 });
  });

  // Said three minutes out with Stanley still to come, "get off next" puts
  // somebody out at Stanley.
  it('never says get off while another stop comes first', () => {
    expect(decideStop(ask(3, { told: 'soon' }), trip(3, 1), NOW)).toEqual({ do: 'wait' });
    expect(decideStop(ask(2, { told: 'soon' }), trip(2, 0), NOW)).toMatchObject({ step: 'next' });
  });

  it('goes by the vehicle when it is early', () => {
    const early = trip(12, 0, { vehicle: { latitude: 43.345, longitude: -79.81 } as TripDetail['vehicle'] });
    expect(decideStop(ask(12), early, NOW)).toMatchObject({ step: 'next' });
  });

  it('counts the delay, and waits for a late vehicle however late it is', () => {
    const late = { delaySeconds: 40 * 60 };
    expect(decideStop(ask(-20), trip(-20, 0, late), NOW)).toEqual({ do: 'wait' });
    expect(decideStop(ask(-35), trip(-35, 0, late), NOW)).toMatchObject({ step: 'soon', minutes: 5 });
    expect(decideStop(ask(-37), trip(-37, 0, late), NOW)).toMatchObject({ step: 'next' });
  });

  it('says so at the stop, and just after it, but not long after', () => {
    expect(decideStop(ask(0), withStatus(0, 'current'), NOW)).toMatchObject({ step: 'here' });
    expect(decideStop(ask(-2), withStatus(-2, 'departed'), NOW)).toMatchObject({ step: 'passed' });
    expect(decideStop(ask(-9), withStatus(-9, 'departed'), NOW)).toEqual({ do: 'expire' });
  });

  it('says nothing about getting off to somebody still waiting to get on', () => {
    const short = { boardStopId: 'ST' };
    expect(decideStop(ask(4, short), trip(4, 1), NOW)).toEqual({ do: 'wait' });
    expect(decideStop(ask(4, short), trip(4, 0), NOW)).toMatchObject({ step: 'soon' });
  });

  describe('with no live position', () => {
    const dark = (due: number, extra: Partial<TripDetail> = {}) => {
      const t = trip(due, 0, { vehicle: null, ...extra } as Partial<TripDetail>);
      // Without a position a stop is only ever departed by the clock.
      for (const s of t.stops) s.status = Date.parse(s.scheduledArrival!) < NOW ? 'departed' : 'upcoming';
      return t;
    };

    it('falls back to the timetable, and never claims to have seen it', () => {
      expect(decideStop(ask(10), dark(10), NOW)).toEqual({ do: 'wait' });
      expect(decideStop(ask(5), dark(5), NOW)).toMatchObject({ step: 'soon', live: false });
      expect(decideStop(ask(1), dark(1), NOW)).toMatchObject({ step: 'next', live: false });
      expect(decideStop(ask(-1), dark(-1), NOW)).toMatchObject({ step: 'next', live: false });
      expect(decideStop(ask(-30), dark(-30), NOW)).toEqual({ do: 'expire' });
    });

    it('rides out a blip, then goes by how late it last was', () => {
      const blip = { at: NOW - 60_000, delaySeconds: 0 };
      expect(decideStop(ask(1), dark(1), NOW, blip)).toEqual({ do: 'wait' });
      // It used to say nothing for ten minutes, and the stop went by.
      const quiet = { at: NOW - 3 * 60_000, delaySeconds: 0 };
      expect(decideStop(ask(1), dark(1), NOW, quiet)).toMatchObject({ step: 'next', live: false });
      const late = { at: NOW - 3 * 60_000, delaySeconds: 1800 };
      expect(decideStop(ask(-1), dark(-1), NOW, late)).toEqual({ do: 'wait' });
      expect(decideStop(ask(-29), dark(-29), NOW, late)).toMatchObject({ step: 'next' });
    });
  });

  it('lets go of a trip that no longer exists', () => {
    expect(decideStop(ask(5), null, NOW)).toEqual({ do: 'wait' });
    expect(decideStop(ask(-11), null, NOW)).toEqual({ do: 'expire' });
  });
});

describe('what it says', () => {
  const say = (extra: Partial<StopAsk>, t: TripDetail) => {
    const asked = { ...ask(5), stopName: 'Burlington GO', ...extra };
    const action = decideStop(asked, t, NOW);
    if (action.do !== 'send') throw new Error(action.do);
    const news = stopNews(asked, t, action);
    return { news, ...stopMessage(news) };
  };

  it('names the stop, what to do there, and how many come first', () => {
    const soon = say({ role: 'alight' }, trip(5, 1));
    expect(soon.title).toBe('🟡 5 MIN TO BURLINGTON');
    expect(soon.body).toBe('🎒 Your stop is coming up. Get your things ready.\n🚌 12B bus · 1 stop before it');
    expect(soon.news).toMatchObject({ before: ['Stanley'], between: 1, url: '/my-trip' });

    const last = say({ role: 'alight', told: 'soon' }, trip(2));
    expect(last.title).toBe('🔴 GET OFF NEXT: BURLINGTON');
    expect(last.body).toBe('🚪 This is your stop, about 2 min away.\n🚌 12B bus');
    expect(replacesTag(last.news)).toBe(soon.news.tag);
  });

  it('says what they are changing to', () => {
    const change = { role: 'change' as const, then: '1:10 p.m. 18 bus' };
    expect(say(change, trip(5)).body).toContain('You change here for the 1:10 p.m. 18 bus.');
    expect(say(change, trip(2))).toMatchObject({
      title: '🔴 CHANGE NEXT: BURLINGTON',
      body: expect.stringContaining('Get off here for the 1:10 p.m. 18 bus.'),
    });
  });

  // Somebody on the platform may have tapped the bell to know when to look up.
  it('does not tell somebody who only marked a stop to get off at it', () => {
    for (const due of [5, 2]) {
      const said = say({}, trip(due));
      expect(`${said.title} ${said.body}`).not.toMatch(/get off/i);
      expect(said.body).toContain('stop you marked');
    }
  });

  it('owns up to going by the timetable', () => {
    const t = trip(2, 0, { vehicle: null } as Partial<TripDetail>);
    expect(say({ role: 'alight' }, t).body).toContain('GO is not showing where the bus is');
  });
});
