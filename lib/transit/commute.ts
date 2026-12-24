import 'server-only';

import { cached } from './cache';
import {
  type CommuteCheck,
  type CommutePlan,
  type CommuteTold,
  type LegView,
  type Occurrence,
  assess,
  commuteMessage,
  commutePlatformMoved,
  decideCommute,
  dueOccurrence,
  findUsual,
  nextOccurrence,
  nowTold,
} from './commuteRules';
import { getDaySchedule, getMeta } from './gtfs';
import { planJourneys } from './journeys';
import type { PlatformPopupData } from './platformRules';
import { getProvider } from './provider';
import { type PushSubscriptionRecord, deviceId, dropDevice } from './pushDevice';
import { currentServiceDate, torontoParts, zonedToInstant } from './time';
import type { Departure, Journey } from './types';
import { keysIn, put, readOne, remove, writeOne } from '../server/store';

/**
 * Keeping people's usual trips, and looking at them when they are about to
 * happen. What to say about one is decided in commuteRules.
 */

const SET = 'commute';
const MINUTE = 60_000;
/** Further out than this GO's boards have nothing to say. */
const LIVE_FROM_MS = 4 * 60 * MINUTE;

interface CommuteRecord extends CommutePlan {
  subscription: PushSubscriptionRecord;
  createdAt: number;
  told?: CommuteTold;
}

// ---- storage --------------------------------------------------------------

/**
 * The days, time and lead are in the key, so the minute-by-minute check can
 * tell which commutes are due without opening any of them.
 */
const owner = (endpoint: string, id = '') => `${deviceId(endpoint)}~${id}`;
const commuteKey = (endpoint: string, plan: CommutePlan) =>
  `${owner(endpoint, plan.id)}~${[...plan.days].sort().join('')}~${plan.time.replace(':', '')}~${plan.lead}`;

export function whenFromKey(key: string): Pick<CommutePlan, 'days' | 'time' | 'lead'> | null {
  const parts = /^[^~]+~[^~]+~([0-6]{1,7})~(\d{2})(\d{2})~(\d{1,3})$/.exec(key);
  if (!parts) return null;
  return {
    days: [...parts[1]].map(Number),
    time: `${parts[2]}:${parts[3]}`,
    lead: Number(parts[4]),
  };
}

/** The commutes one phone holds, by id. */
export async function commuteIds(endpoint: string): Promise<string[]> {
  const prefix = owner(endpoint);
  return (await keysIn(SET)).filter((k) => k.startsWith(prefix)).map((k) => k.split('~')[1]);
}

export async function saveCommute(subscription: PushSubscriptionRecord, plan: CommutePlan): Promise<void> {
  const key = commuteKey(subscription.endpoint, plan);
  const prefix = `${owner(subscription.endpoint, plan.id)}~`;
  const held = (await keysIn(SET)).filter((k) => k.startsWith(prefix));

  // The app sends this again whenever it is opened, to mend anything lost.
  // What the phone was already told today has to survive that.
  const before = held.includes(key)
    ? await readOne<CommuteRecord>(`${SET}:${key}`).catch(() => null)
    : null;
  const same = before && before.from === plan.from && before.to === plan.to;

  await put(SET, key, {
    ...plan,
    subscription,
    createdAt: before?.createdAt ?? Date.now(),
    told: same ? before.told : undefined,
  } satisfies CommuteRecord);
  await Promise.all(held.filter((k) => k !== key).map((k) => remove(SET, k)));
}

/** Forget one commute, or everything this phone has saved. */
export async function dropCommutes(endpoint: string, id?: string): Promise<void> {
  const prefix = id ? `${owner(endpoint, id)}~` : owner(endpoint);
  const held = (await keysIn(SET)).filter((k) => k.startsWith(prefix));
  await Promise.all(held.map((k) => remove(SET, k)));
}

// ---- looking one up -------------------------------------------------------

type Route = Pick<CommutePlan, 'from' | 'to' | 'services'>;

/** How a commute's trip is doing on one particular day. */
export async function checkCommute(plan: Route, on: Occurrence, now: number): Promise<CommuteCheck> {
  const iso = new Date(on.departs).toISOString();
  const unknown: CommuteCheck = { state: 'unknown', departs: iso, expected: iso, delayMinutes: 0 };

  let journeys: Journey[];
  try {
    // Past the end of the loaded timetable nothing runs, as far as the planner
    // can tell. That is not the same as a trip having been taken off.
    const { dates } = await getMeta();
    if (!dates.includes(currentServiceDate(new Date(on.departs)).dateKey)) return unknown;
    journeys = (
      await cached(`commute:${plan.from}:${plan.to}:${on.departs}`, 600, () =>
        planJourneys({
          fromStopId: plan.from,
          toStopId: plan.to,
          limit: 12,
          // The planner starts five minutes early; this covers a trip that has moved.
          now: new Date(on.departs - 10 * MINUTE),
        }),
      )
    ).value;
  } catch {
    return unknown;
  }

  if (on.departs - now > LIVE_FROM_MS) return assess(plan, on.departs, journeys, () => undefined, true);

  const provider = await getProvider();
  const liveOk = await provider.getLiveVehicles().then(
    () => true,
    () => false,
  );

  // The usual trip and the few that could stand in for it.
  const usual = findUsual(plan, on.departs, journeys);
  const legs = [...(usual ? [usual] : []), ...journeys.filter((j) => Date.parse(j.departureTime) > on.departs).slice(0, 4)]
    .flatMap((j) => j.legs);
  const rows = new Map<string, Departure>();
  await Promise.all(
    [...new Set(legs.map((l) => l.stopId))].map(async (stopId) => {
      const board = await provider.getDepartures(stopId, { limit: 120 }).catch(() => []);
      for (const row of board) if (row.tripId) rows.set(`${row.tripId}@${row.stopId}`, row);
    }),
  );

  // A board drops a service a few minutes after its time, which is just when
  // somebody waiting for a late one is looking.
  const first = usual?.legs[0];
  if (first?.tripId && !rows.has(`${first.tripId}@${first.stopId}`)) {
    const trip = await provider.getTrip(first.tripId).catch(() => null);
    if (trip?.vehicle || trip?.cancelled) {
      rows.set(`${first.tripId}@${first.stopId}`, {
        ...first,
        cancelled: trip.cancelled,
        delaySeconds: trip.delaySeconds,
        realtime: true,
      });
    }
  }

  const view: LegView = (leg) => rows.get(`${leg.tripId}@${leg.stopId}`);
  return assess(plan, on.departs, journeys, view, liveOk);
}

/** The next trip on a commute and how it is doing, for the app to show. */
export async function commuteNow(
  plan: Route & Pick<CommutePlan, 'days' | 'time'>,
  now = Date.now(),
): Promise<(Occurrence & { check: CommuteCheck }) | null> {
  const next = nextOccurrence(plan, now);
  if (!next) return null;
  const check = await checkCommute(plan, next, now);
  // Its time has gone and so has it: what matters now is the one after.
  if (now > Math.max(next.departs, Date.parse(check.expected)) + MINUTE) {
    const after = nextOccurrence(plan, now, 0);
    return after && { ...after, check: await checkCommute(plan, after, now) };
  }
  return { ...next, check };
}

/** How many trips run on each loaded day, to tell a holiday from a weekday. */
const tripCounts = new Map<string, number>();

/**
 * What leaves around a time on an ordinary day.
 *
 * Not simply the next one: two days before Christmas, "the next Friday" has a
 * train every hour, and offering those as somebody's usual would save them a
 * commute that does not exist the other fifty-one weeks.
 */
export async function commuteOptions(
  from: string,
  to: string,
  days: number[],
  time: string,
): Promise<{ date: string; journeys: Journey[] } | null> {
  const today = torontoParts().dateKey;
  const { dates, generatedAt } = await getMeta();
  const counted: Array<{ date: string; trips: number }> = [];
  for (const date of dates) {
    const weekday = new Date(
      Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))),
    ).getUTCDay();
    if (date < today || !days.includes(weekday)) continue;
    const key = `${generatedAt}:${date}`;
    const trips = tripCounts.get(key) ?? (await getDaySchedule(date)).trips.size;
    tripCounts.set(key, trips);
    counted.push({ date, trips });
  }
  const most = Math.max(0, ...counted.map((d) => d.trips));
  const ordinary = counted.find((d) => d.trips >= most * 0.95);
  if (!ordinary) return null;

  const around = zonedToInstant(ordinary.date, Number(time.slice(0, 2)) * 3600 + Number(time.slice(3, 5)) * 60);
  const journeys = await planJourneys({
    fromStopId: from,
    toStopId: to,
    limit: 10,
    now: new Date(around.getTime() - 25 * MINUTE),
  });
  // The planner looks eight hours on. Around breakfast, that is lunch.
  const near = journeys.filter((j) => Date.parse(j.departureTime) <= around.getTime() + 100 * MINUTE);
  return { date: ordinary.date, journeys: near.length ? near : journeys.slice(0, 3) };
}

// ---- the minute-by-minute check -------------------------------------------

type Send = (
  subscription: PushSubscriptionRecord,
  payload: { title: string; body: string; url: string; tag: string; popup?: PlatformPopupData },
) => Promise<'sent' | 'gone' | 'failed'>;

/** Tell everybody whose usual trip is coming up how it is doing. */
export async function runCommutes(
  now: number,
  outOfTime: () => boolean,
  send: Send,
): Promise<{ commutes?: number; commuteNotified?: number; cutShort?: true }> {
  const due: Array<{ key: string; on: Occurrence }> = [];
  for (const key of await keysIn(SET)) {
    const when = whenFromKey(key);
    const on = when && dueOccurrence(when, now);
    if (on) due.push({ key, on });
  }
  if (!due.length) return {};

  // Soonest first, so that running out of time costs whoever has most of it.
  due.sort((a, b) => a.on.departs - b.on.departs);
  let commuteNotified = 0;
  // A train is looked up once, however many people are on it.
  const checks = new Map<string, Promise<CommuteCheck>>();

  for (const { key, on } of due) {
    if (outOfTime()) return { commutes: due.length, commuteNotified, cutShort: true };
    try {
      const record = await readOne<CommuteRecord>(`${SET}:${key}`);
      if (!record) {
        await remove(SET, key);
        continue;
      }
      const trip = [record.from, record.to, on.departs, ...record.services].join('|');
      if (!checks.has(trip)) checks.set(trip, checkCommute(record, on, now));
      const check = await checks.get(trip)!;

      if (decideCommute(record, on, check, record.told, now) === 'wait') continue;
      const told = record.told?.date === on.date ? record.told : undefined;
      const outcome = await send(
        record.subscription,
        commuteMessage(record, check, commutePlatformMoved(check, told, now)),
      );
      if (outcome === 'gone') {
        await dropCommutes(record.subscription.endpoint);
        await dropDevice(deviceId(record.subscription.endpoint));
        continue;
      }
      if (outcome === 'failed') continue; // Still due; tried again next minute.
      commuteNotified += 1;
      await writeOne(`${SET}:${key}`, { ...record, told: nowTold(on, check, record.told, now) });
    } catch {
      // One that cannot be checked must not cost the others theirs.
    }
  }
  return { commutes: due.length, commuteNotified };
}
