import { type PlatformTold, endOnce, platformMessage, platformMoved, platformTold } from './platformRules';
import { formatClockParts, torontoParts, zonedToInstant } from './time';
import type { Departure, Journey, VehicleType } from './types';

/**
 * "Is my usual train all right this morning?"
 *
 * Everything that decides what a commute alert says and when, with no storage
 * and no network, so it can be tested and so the card on the home screen and
 * the notification on a locked phone cannot disagree.
 *
 * A commute is a time of day, not a trip. Trip numbers change with every
 * timetable, and times shift a little with them: the 7:10 from Burlington is
 * the 7:14 between Christmas and New Year. So the trip is looked up afresh
 * each day, a small shift is followed, and a day without it is said out loud.
 */

export interface CommutePlan {
  id: string;
  from: string;
  fromName: string;
  to: string;
  toName: string;
  /** Days it is taken on, 0 for Sunday, as the calendar reads in Toronto. */
  days: number[];
  /** When it leaves by the timetable, "07:10", Toronto time. */
  time: string;
  /** Minutes before that to speak up. */
  lead: number;
  /** The service on each leg ("LW", "12B"), to tell two at the same minute apart. */
  services: string[];
}

export const LEADS = [15, 30, 45, 60] as const;
/** There and back, and a second pattern for the odd day. */
export const MAX_COMMUTES = 4;

const MINUTE = 60_000;
/** The same train a few minutes either way is a new timetable, not a new train. */
export const MOVED_MINUTES = 10;
/** Under this a delay is not worth calling one. */
export const LATE_MINUTES = 3;
/** Once told, how far the time must move before saying so again. */
const CHANGED_MINUTES = 5;
/** Never more than this about one trip, whatever GO's feed does. */
const MAX_MESSAGES = 4;
/** How long after its time a trip may still be the one being waited for. */
const STILL_COMING_MS = 90 * MINUTE;

// ---- which day ------------------------------------------------------------

export interface Occurrence {
  /** YYYYMMDD in Toronto. */
  date: string;
  /** The saved time on that date. */
  departs: number;
}

type When = Pick<CommutePlan, 'days' | 'time'>;

const secondsOf = (time: string) => Number(time.slice(0, 2)) * 3600 + Number(time.slice(3, 5)) * 60;

/** The dates around now this commute falls on, soonest first. */
function* upcoming(plan: When, now: number): Generator<Occurrence> {
  const today = torontoParts(new Date(now));
  for (let ahead = -1; ahead <= 8; ahead++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead));
    if (!plan.days.includes(day.getUTCDay())) continue;
    const date = day.toISOString().slice(0, 10).replace(/-/g, '');
    yield { date, departs: zonedToInstant(date, secondsOf(plan.time)).getTime() };
  }
}

/** The next time it is taken, counting one that may still be running late. */
export function nextOccurrence(plan: When, now: number, stillComing = STILL_COMING_MS): Occurrence | null {
  for (const one of upcoming(plan, now)) if (one.departs + stillComing > now) return one;
  return null;
}

/** The trip there is something to say about right now, if there is one. */
export function dueOccurrence(plan: When & Pick<CommutePlan, 'lead'>, now: number): Occurrence | null {
  const next = nextOccurrence(plan, now);
  return next && now >= next.departs - plan.lead * MINUTE ? next : null;
}

// ---- which trip -----------------------------------------------------------

const servicesOf = (journey: Journey) => journey.legs.map((l) => l.serviceCode ?? l.routeCode ?? '');
const leaves = (journey: Journey) => Date.parse(journey.departureTime);

export const servicesFor = servicesOf;

/**
 * The saved trip among a day's journeys.
 *
 * The same services at the same minute first, then anything at that minute,
 * then the same services within a few minutes. Null when none is near enough
 * to be called the same trip.
 */
export function findUsual(
  plan: Pick<CommutePlan, 'services'>,
  departs: number,
  journeys: Journey[],
): Journey | null {
  const same = (j: Journey) => servicesOf(j).join('>') === plan.services.join('>');
  const off = (j: Journey) => Math.abs(leaves(j) - departs);
  const sooner = (a: Journey, b: Journey) => Date.parse(a.arrivalTime) - Date.parse(b.arrivalTime);

  const exact = journeys.filter((j) => off(j) < MINUTE).sort(sooner);
  const near = journeys
    .filter((j) => same(j) && off(j) <= MOVED_MINUTES * MINUTE)
    .sort((a, b) => off(a) - off(b) || sooner(a, b));
  return exact.find(same) ?? exact[0] ?? near[0] ?? null;
}

// ---- how it is doing ------------------------------------------------------

export type CommuteState =
  /** GO is reporting it, and it is on time. */
  | 'ontime'
  /** GO's feed is up and has nothing against it, but is not tracking it either. */
  | 'clear'
  | 'late'
  | 'cancelled'
  /** Not in that day's timetable: a holiday, or a change of schedule. */
  | 'absent'
  /** In the timetable, with no live data to check it against. */
  | 'unchecked'
  /** The timetable itself could not be read. */
  | 'unknown';

export interface CommuteCheck {
  state: CommuteState;
  /** When it leaves by that day's timetable. */
  departs: string;
  /** When it is now expected to leave. */
  expected: string;
  arrives?: string;
  delayMinutes: number;
  /** That day's timetable has it at a different minute than the one saved. */
  moved?: boolean;
  platform?: string;
  tripId?: string;
  service?: string;
  routeColor?: string | null;
  vehicleType?: VehicleType;
  /** Where the cancelled leg starts, when it is not the first one. */
  cancelledFrom?: string;
  /** Where a change will probably be missed. */
  missedAt?: string;
  /** What to take instead, when it is not running. */
  next?: { departs: string; arrives: string };
}

/** What the live boards say about one leg. Undefined when they do not list it. */
export type LegView = (leg: Departure) => Pick<Departure, 'cancelled' | 'delaySeconds' | 'platform' | 'realtime'> | undefined;

const delayOf = (leg: Departure, view: LegView) => Math.max(0, view(leg)?.delaySeconds ?? 0) * 1000;

/** Put one day's trip together with what is being reported about it. */
export function assess(
  plan: Pick<CommutePlan, 'services'>,
  departs: number,
  journeys: Journey[],
  view: LegView,
  liveOk: boolean,
): CommuteCheck {
  const runs = (j: Journey) => !j.legs.some((l) => view(l)?.cancelled);
  const after = (then: number) => {
    const j = journeys.find((other) => leaves(other) > then && runs(other));
    return j && { departs: j.departureTime, arrives: j.arrivalTime };
  };

  const usual = findUsual(plan, departs, journeys);
  if (!usual) {
    const iso = new Date(departs).toISOString();
    return { state: 'absent', departs: iso, expected: iso, delayMinutes: 0, next: after(departs - 1) };
  }

  const [first] = usual.legs;
  const seen = view(first);
  const delay = delayOf(first, view);
  const delayMinutes = Math.floor(delay / MINUTE);
  const base = {
    departs: usual.departureTime,
    expected: new Date(leaves(usual) + delay).toISOString(),
    arrives: new Date(Date.parse(usual.arrivalTime) + delayOf(usual.legs.at(-1)!, view)).toISOString(),
    delayMinutes,
    moved: Math.abs(leaves(usual) - departs) >= MINUTE || undefined,
    platform: seen?.platform,
    tripId: first.tripId,
    service: first.serviceCode ?? first.routeCode,
    routeColor: first.routeColor,
    vehicleType: first.vehicleType,
  };

  const cancelled = usual.legs.findIndex((l) => view(l)?.cancelled);
  if (cancelled >= 0) {
    return {
      ...base,
      state: 'cancelled',
      cancelledFrom: cancelled > 0 ? usual.legs[cancelled].stopName : undefined,
      next: after(leaves(usual)),
    };
  }

  // Arriving after the next one has gone. A tight change is the planner's to
  // warn about; this is only for one that has stopped being possible.
  const missed = usual.legs.findIndex((leg, i) => {
    const onward = usual.legs[i + 1];
    if (!onward) return false;
    const arrives = Date.parse(leg.arrivalTime ?? leg.scheduledTime) + delayOf(leg, view);
    return arrives > Date.parse(onward.scheduledTime) + delayOf(onward, view);
  });
  const missedAt = missed >= 0 ? usual.legs[missed + 1].stopName : undefined;

  const state: CommuteState =
    delayMinutes >= LATE_MINUTES
      ? 'late'
      : seen?.realtime && seen.delaySeconds != null
        ? 'ontime'
        : liveOk
          ? 'clear'
          : 'unchecked';
  return { ...base, state, missedAt };
}

// ---- whether to say so ----------------------------------------------------

/** What this phone was last told, and about which day. */
export interface CommuteTold {
  date: string;
  state: CommuteState;
  /** Minutes past the timetable it was said to be leaving. */
  delayMinutes: number;
  missed: boolean;
  count: number;
  /** The platform it was said to leave from, if there was one to say. */
  platform?: PlatformTold;
}

const running = (state: CommuteState) =>
  state === 'ontime' || state === 'clear' || state === 'late' || state === 'unchecked';

/**
 * One message before leaving the house, and another only if it stops being true.
 *
 * "On time" followed by a cancellation nobody mentions is worse than no
 * message at all. So is "15 late" when it has made the time back: that rider
 * walks up to an empty platform.
 */
export function decideCommute(
  plan: Pick<CommutePlan, 'lead'>,
  due: Occurrence,
  check: CommuteCheck,
  told: CommuteTold | undefined,
  now: number,
): 'wait' | 'send' | 'correct' {
  // Gone, or as good as. Nothing said now could be acted on.
  if (now >= Date.parse(check.expected)) return 'wait';

  if (told?.date !== due.date) {
    // With nothing to check against, give GO's feed half the time to come back
    // before settling for the timetable.
    const blind = check.state === 'unknown' || check.state === 'unchecked';
    return blind && now < due.departs - (plan.lead * MINUTE) / 2 ? 'wait' : 'send';
  }

  // Ahead of the limit: somebody is standing on the wrong platform.
  if (told.count < MAX_MESSAGES * 2 && commutePlatformMoved(check, told, now)) return 'correct';

  if (told.count >= MAX_MESSAGES || check.state === 'unknown') return 'wait';
  // Losing the feed is not news about the train.
  if (check.state === 'unchecked') return 'wait';
  if (told.state === 'unknown') {
    return check.state === 'clear' || check.state === 'ontime' ? 'wait' : 'correct';
  }
  if (running(told.state) !== running(check.state)) return 'correct';
  if (!running(check.state)) return 'wait';
  if (Math.abs(check.delayMinutes - told.delayMinutes) >= CHANGED_MINUTES) return 'correct';
  return check.missedAt && !told.missed ? 'correct' : 'wait';
}

/** The platform the rider was given, when it is no longer the one to go to. */
export function commutePlatformMoved(
  check: CommuteCheck,
  told: CommuteTold | undefined,
  now: number,
): string | undefined {
  return told?.platform && running(check.state) && platformMoved(told.platform, check.platform, now)
    ? told.platform.platform
    : undefined;
}

export function nowTold(
  due: Occurrence,
  check: CommuteCheck,
  told: CommuteTold | undefined,
  now = Date.now(),
): CommuteTold {
  const known = told?.date === due.date ? told.platform : undefined;
  const said = running(check.state) ? check.platform : undefined;
  return {
    platform: said && (!known || platformMoved(known, said, now)) ? platformTold(said, known, now) : known,
    date: due.date,
    state: check.state,
    delayMinutes: check.delayMinutes,
    missed: Boolean(check.missedAt),
    count: told?.date === due.date ? told.count + 1 : 1,
  };
}

// ---- how it reads ---------------------------------------------------------

export const shortName = (name: string) => name.replace(/\s+(GO(\s+Bus)?|Bus Terminal)$/i, '');

/** "7:10", as a rider says it. */
const clock = (iso: string) => formatClockParts(iso).time;
const clockFull = (iso: string) => {
  const { time, suffix } = formatClockParts(iso);
  return `${time} ${suffix}`;
};

/**
 * The notification. The title has to be enough on its own: it is read on a
 * lock screen, half awake, with a shoe in the other hand.
 */
export function commuteMessage(
  plan: Pick<CommutePlan, 'id' | 'fromName' | 'toName'>,
  check: CommuteCheck,
  /** The platform given earlier, when it has been changed since. */
  movedFrom?: string,
) {
  const from = shortName(plan.fromName);
  const trip = `${clock(check.departs)} TO ${shortName(plan.toName).toUpperCase()}`;
  const next = check.next
    ? `Next: ${clockFull(check.next.departs)}, arriving ${clockFull(check.next.arrives)}`
    : 'Nothing else is listed soon after it.';
  const platform = check.platform ? ` ${check.platform}.` : '';
  const missed = check.missedAt ? ` You will probably miss the change at ${shortName(check.missedAt)}.` : '';
  const moved = check.moved ? ' That is a different time from usual.' : '';
  const slightly = check.delayMinutes > 0 ? `, ${check.delayMinutes} min after its time` : '';

  const words = {
    ontime: {
      title: `✅ ${trip} IS ON TIME`,
      body: `Leaves ${from} at ${clockFull(check.expected)}${slightly}.${platform}`,
    },
    clear: {
      title: `✅ ${trip}: NO DELAYS REPORTED`,
      body: `Leaves ${from} at ${clockFull(check.expected)}${slightly}.${platform}`,
    },
    late: {
      title: `🟠 ${trip} IS ${check.delayMinutes} MIN LATE`,
      body: `Now leaving ${from} at ${clockFull(check.expected)}.${platform}`,
    },
    cancelled: check.cancelledFrom
      ? {
          title: `❌ ${trip}: CONNECTION CANCELLED`,
          body: `The part from ${shortName(check.cancelledFrom)} is not running. ${next}`,
        }
      : { title: `❌ ${trip} IS CANCELLED`, body: next },
    absent: {
      title: `❌ NO ${trip} TODAY`,
      body: `It is not in today's timetable. ${next}`,
    },
    unchecked: {
      title: `🕑 ${trip}: COULD NOT CHECK`,
      body: `GO's live data is not answering. By the timetable it leaves ${from} at ${clockFull(check.departs)}.`,
    },
    unknown: {
      title: `🕑 ${trip}: COULD NOT CHECK`,
      body: `Look at the board before you leave for ${from}.`,
    },
  }[check.state];

  const url = running(check.state) && check.tripId ? `/trips/${encodeURIComponent(check.tripId)}` : '/commute';
  const news =
    movedFrom && check.platform
      ? ({ say: 'changed', platform: check.platform, from: movedFrom } as const)
      : null;
  const late = check.delayMinutes >= LATE_MINUTES ? `, ${check.delayMinutes} min late` : '';

  const service = `${clock(check.departs)} to ${shortName(plan.toName)}`;
  const tag = `commute-${plan.id}`;

  return {
    ...(news
      ? platformMessage(news, {
          where: from,
          service,
          detail: `🚉 The ${service} leaves ${from} at ${clockFull(check.expected)}${late}.${missed}`,
        })
      : { title: words.title, body: endOnce(`${words.body}${running(check.state) ? `${missed}${moved}` : ''}`) }),
    url,
    loud: Boolean(news),
    popup: news
      ? { ...news, where: from, service, url, tag: `${tag}-platform`, tripId: check.tripId }
      : undefined,
    // One per commute, so a correction replaces what it corrects. A changed
    // platform goes up as a new one, to be sure of being heard, and each clears
    // the other away.
    tag: news ? `${tag}-platform` : tag,
    replaces: news ? tag : `${tag}-platform`,
  };
}

/** "07:10" in Toronto, whatever the phone's own clock is set to. */
export function wallClock(iso: string): string {
  const { hour, minute } = torontoParts(new Date(iso));
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Mon to Fri", "every day", "Mon, Wed, Fri". */
export function describeDays(days: number[]): string {
  const set = [...new Set(days)].sort((a, b) => a - b);
  const key = set.join('');
  if (key === '0123456') return 'every day';
  if (key === '12345') return 'Mon to Fri';
  if (key === '06') return 'Sat and Sun';
  // The week as it is lived, which does not start on a Sunday.
  return [...set.filter((d) => d > 0), ...set.filter((d) => d === 0)].map((d) => DAY_NAMES[d]).join(', ');
}
