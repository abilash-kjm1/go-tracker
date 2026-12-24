import 'server-only';

import webpush from 'web-push';
import { findTrip, getRoute, getStop } from './gtfs';
import { getProvider } from './provider';
import {
  type PlatformNews,
  type PlatformPopupData,
  type PlatformTold,
  TOO_EARLY_MS,
  decidePlatform,
  platformMessage,
  platformTags,
  platformTold,
} from './platformRules';
import { type StopBoards, loadStopBoards, platformView } from './platformView';
import type { TripDetail } from './types';
import {
  type LastSeen,
  type StopPopupData,
  type StopRole,
  decideStop,
  isPlaced,
  replacesTag,
  stopMessage,
  stopNews,
} from './stopRules';
import { type WatchKind, watchKey } from './watchRules';
import { durable, list, put, readOne, remove, writeOne } from '../server/store';
import { deviceId, dropDevice, getDevice, recordPush } from './pushDevice';
import { pushBody, stopTtl } from './pushMessage';
import {
  decideLine,
  lineMessage,
  listLineWatches,
  removeLineWatch,
  saveLineWatch,
} from './lineWatch';
import { runCommutes } from './commute';
import { dropTest, listTests, testExpired, testMessage } from './pushTest';

/**
 * Watches that outlive the page: the two things a rider wants to be told while
 * the phone is in a pocket.
 *
 * `platform` — GO holds a platform back until a few minutes before departure,
 * which is exactly when nobody is watching a screen. Having said it, the watch
 * stays until the train has gone, because a platform can be changed under
 * people already standing on it.
 *
 * `arrival` — a stop on a journey: the one the rider gets off at, or one they
 * marked. Said twice, five minutes out and again when it is the next stop.
 *
 * A watch records one phone's interest in one trip at one stop; a tick from an
 * outside scheduler does the checking. Nothing is ever guessed: each fires only
 * on something the live data actually reports.
 */

const SET = 'platform-watch';
/** One record, overwritten each tick, holding how the last few runs went. */
const STATUS_KEY = 'platform-watch-status';
/** How many runs to keep. Enough to tell a blip from something that is broken. */
const HISTORY = 20;
/**
 * A tick must finish well inside the scheduler's timeout, so past this it stops
 * starting new work and reports what it managed. A run that is cut short is far
 * better than one the scheduler records as a failure.
 */
const BUDGET_MS = 18_000;

export interface TickRun {
  at: number;
  ok: boolean;
  ms: number;
  checked: number;
  notified: number;
  /** Why it failed, when it did. */
  error?: string;
  /** True when the time budget stopped it early. */
  cutShort?: boolean;
}

export interface TickStatus {
  lastAt: number;
  lastOk: boolean;
  /** Consecutive failures ending with the most recent run. */
  failingStreak: number;
  recent: TickRun[];
}

export async function readTickStatus(): Promise<TickStatus | null> {
  return readOne<TickStatus>(STATUS_KEY).catch(() => null);
}

/** Appends one run to the record. One read and one write, whatever happened. */
export async function recordTick(run: TickRun): Promise<TickStatus | null> {
  const previous = await readTickStatus();
  const recent = [run, ...(previous?.recent ?? [])].slice(0, HISTORY);
  let failingStreak = 0;
  for (const entry of recent) {
    if (entry.ok) break;
    failingStreak += 1;
  }
  const status: TickStatus = { lastAt: run.at, lastOk: run.ok, failingStreak, recent };

  // Null means the record did not survive, which the caller must be able to
  // tell apart from a clean run: a streak counted from a history that was never
  // written would reset to one every single time, and a store outage would look
  // like an unbroken series of first failures.
  try {
    await writeOne(STATUS_KEY, status);
  } catch {
    return null;
  }
  return status;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PlatformWatch {
  kind?: WatchKind;
  subscription: PushSubscriptionRecord;
  stopId: string;
  stopName: string;
  tripId?: string;
  tripNumber: string;
  /** Scheduled time here, so a watch cleans itself up after the train has gone. */
  departsAt: string;
  /**
   * The platform this rider was last given, by us or by the screen they set
   * the alert from. From here on only a different one is news.
   */
  told?: PlatformTold;
  /** Arrival: why they want to know, where they board, and what they change to. */
  role?: StopRole;
  boardStopId?: string;
  then?: string;
  /** Arrival: the five-minute word has gone out, and the last one is still owed. */
  soonAt?: number;
  createdAt: number;
  /** Delivery attempts that failed for a reason worth retrying. */
  attempts?: number;
}

/** After this many failed sends, stop trying this one. */
const MAX_SEND_ATTEMPTS = 5;

export function pushConfigured(): boolean {
  return Boolean(process.env.VAPID_PRIVATE_KEY && process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY);
}

/** True when a watch set now will still exist when the platform is posted. */
export function watchesSurvive(): boolean {
  return durable;
}

function configureWebPush() {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:noreply@example.com',
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!,
  );
}

export async function addWatch(watch: PlatformWatch): Promise<void> {
  const kind = watch.kind ?? 'platform';
  await put(SET, watchKey(watch.subscription.endpoint, watch.tripNumber, watch.stopId, kind), {
    ...watch,
    kind,
  });
}

export async function dropWatch(
  endpoint: string,
  tripNumber: string,
  stopId: string,
  kind: WatchKind = 'platform',
): Promise<void> {
  await remove(SET, watchKey(endpoint, tripNumber, stopId, kind));
}

export async function listWatches(): Promise<Array<{ key: string; value: PlatformWatch }>> {
  return list<PlatformWatch>(SET);
}

/** When the outside scheduler last called the tick, or null if it never has. */
export async function lastTickAt(): Promise<number | null> {
  return (await readTickStatus())?.lastAt ?? null;
}

export interface TickResult {
  checked: number;
  notified: number;
  expired: number;
  stops: number;
  /** The push service said the phone is no longer there. */
  gone?: number;
  /** Left in place to try again on the next tick. */
  retrying?: number;
  /** Given up on after too many failures. */
  abandoned?: number;
  /** Followed lines checked, and how many raised a notification. */
  lines?: number;
  lineNotified?: number;
  /** Commutes with a trip coming up, and how many raised a notification. */
  commutes?: number;
  commuteNotified?: number;
  /** End-to-end tests a rider asked for, and how many were delivered. */
  tests?: number;
  testsSent?: number;
  /** Set when the time budget stopped the run before it finished. */
  cutShort?: boolean;
}

/**
 * Checks every watch and pushes the ones whose platform has appeared. Called by
 * an outside scheduler, because a serverless app cannot wake itself up.
 */
export async function runPlatformTick(now = Date.now()): Promise<TickResult> {
  const deadline = now + BUDGET_MS;
  const outOfTime = () => Date.now() > deadline;

  const watches = await listWatches();
  const result: TickResult = { checked: watches.length, notified: 0, expired: 0, stops: 0 };
  if (!watches.length) {
    await runStanding(result, now, outOfTime);
    return result;
  }

  const platformWatches = watches.filter((entry) => (entry.value.kind ?? 'platform') === 'platform');
  const arrivalWatches = watches.filter((entry) => entry.value.kind === 'arrival');

  // One board fetch per stop, however many phones are waiting on it.
  // Not for tomorrow's trains: nothing on tonight's board is about them.
  const near = platformWatches.filter((e) => !(Date.parse(e.value.departsAt) - now > TOO_EARLY_MS));
  const stopIds = [...new Set(near.map((entry) => entry.value.stopId))];
  result.stops = stopIds.length;
  const provider = await getProvider();
  const boards = new Map<string, StopBoards>();
  for (const stopId of stopIds) {
    if (outOfTime()) {
      result.cutShort = true;
      break;
    }
    try {
      boards.set(stopId, await loadStopBoards(stopId));
    } catch {
      // A board that will not answer is simply not ready yet.
    }
  }

  // One trip lookup per trip, however many stops are marked on it.
  const trips = new Map<string, TripDetail | null>();
  for (const tripId of new Set(arrivalWatches.map((e) => e.value.tripId))) {
    if (!tripId) continue;
    if (outOfTime()) {
      result.cutShort = true;
      break;
    }
    try {
      const trip = await provider.getTrip(tripId);
      trips.set(tripId, trip);
      if (isPlaced(trip)) lastSeen.set(tripId, { at: now, delaySeconds: trip?.delaySeconds });
    } catch {
      // Not looked at is not the same as not found: left out, it is tried again
      // next minute instead of being mistaken for a trip that has ended.
    }
  }
  for (const [tripId, seen] of lastSeen) {
    if (now - seen.at > 60 * 60_000) lastSeen.delete(tripId);
  }

  for (const entry of platformWatches) {
    const { value: watch } = entry;
    const seen = boards.get(watch.stopId);
    if (!seen) continue;
    const action = decidePlatform(watch, platformView(watch, seen), now);
    if (action.do === 'wait') continue;
    if (action.do === 'expire') {
      await remove(SET, entry.key);
      result.expired += 1;
      continue;
    }

    const where = await stopLabel(watch);
    const service = `${await serviceLabel(watch.tripNumber)} at ${clockAt(watch.departsAt)}`;
    const url = watch.tripId ? `/trips/${encodeURIComponent(watch.tripId)}` : `/stations/${watch.stopId}`;
    const { do: _, ...news } = action;
    const tags = platformTags(news, watch.tripNumber, watch.stopId, watch.told);
    const sent = await sendPush(watch.subscription, {
      ...platformMessage(news, { where, service }),
      url,
      ...tags,
      loud: true,
      popup: {
        ...news,
        where,
        service,
        url,
        tag: tags.tag,
        tripNumber: watch.tripNumber,
        tripId: watch.tripId,
        stopId: watch.stopId,
      },
    });

    if (sent === 'sent' && news.say !== 'cancelled') {
      result.notified += 1;
      await keepWatching(entry.key, watch, news, now);
    } else {
      await settleWatch(entry.key, watch, sent, result);
    }
  }

  for (const entry of arrivalWatches) {
    const { value: watch } = entry;
    if (!watch.tripId || !trips.has(watch.tripId)) {
      // Nothing to check it against. Let it go once it cannot matter.
      if (now - Date.parse(watch.departsAt) > 60 * 60_000) {
        await remove(SET, entry.key);
        result.expired += 1;
      }
      continue;
    }
    const trip = trips.get(watch.tripId);
    const seen = lastSeen.get(watch.tripId);
    const { told: _, ...rest } = watch;
    const ask = { ...rest, told: watch.soonAt ? ('soon' as const) : undefined };
    const action = decideStop(ask, trip, now, seen);
    if (action.do === 'wait') continue;
    if (action.do === 'expire') {
      await remove(SET, entry.key);
      result.expired += 1;
      continue;
    }

    const news = stopNews({ ...ask, stopName: await stopLabel(watch) }, trip!, action, seen);
    const sent = await sendPush(watch.subscription, {
      ...stopMessage(news),
      url: news.url,
      tag: news.tag,
      replaces: replacesTag(news),
      loud: true,
      icon: action.step === 'soon' ? '/icons/stop-soon.png' : '/icons/stop-now.png',
      popup: news,
    }, stopTtl(news.step, news.dueAt, now));

    if (sent === 'sent' && action.step === 'soon') {
      result.notified += 1;
      await awaitArrival(entry.key, watch, now);
      continue;
    }
    await settleWatch(entry.key, watch, sent, result);
  }

  await runStanding(result, now, outOfTime);

  return result;
}

/** Said once; now watch for it being changed. */
async function keepWatching(
  key: string,
  watch: PlatformWatch,
  news: Exclude<PlatformNews, { say: 'cancelled' }>,
  now: number,
): Promise<void> {
  // The rider may have turned it off while this pass was running. Writing it
  // back then would leave an alert nobody can see to stop.
  if (!(await readOne(`${SET}:${key}`))) return;
  await put(SET, key, { ...watch, attempts: 0, told: platformTold(news.platform, watch.told, now) });
}

/** The five-minute word is out; the watch stays for the one that says get off. */
async function awaitArrival(key: string, watch: PlatformWatch, now: number): Promise<void> {
  if (!(await readOne(`${SET}:${key}`))) return;
  await put(SET, key, { ...watch, attempts: 0, soonAt: now });
}

/** When each trip last had a live position. Lost with the instance, and only a help. */
const lastSeen = new Map<string, LastSeen>();

/**
 * The work that is not tied to any one trip: usual commutes, followed lines,
 * and tests a rider has asked the server to send them.
 */
async function runStanding(
  result: TickResult,
  now: number,
  outOfTime: () => boolean,
): Promise<void> {
  await deliverTests(result, now);
  // Ahead of the lines: a commute has a train to catch.
  try {
    Object.assign(result, await runCommutes(now, outOfTime, sendPush));
  } catch {
    // Nothing is lost: whatever was not said is still due next minute.
  }
  await runLineAlerts(result, now, outOfTime);
}

/**
 * Send the end-to-end tests that have been asked for.
 *
 * Deliberately sent from here rather than from the request that asked for it.
 * A notification that arrives while the rider is still looking at the button
 * proves very little; one that arrives a minute later, with the phone in a
 * pocket, proves the whole thing.
 */
async function deliverTests(result: TickResult, now: number): Promise<void> {
  const tests = await listTests();
  if (!tests.length) return;
  result.tests = tests.length;

  for (const { key, value } of tests) {
    if (testExpired(value, now)) {
      await dropTest(key);
      continue;
    }
    const sent = await sendPush(value.subscription, testMessage());
    if (sent === 'failed') continue; // Try again next minute.
    await dropTest(key);
    if (sent === 'gone') {
      await dropDevice(deviceId(value.subscription.endpoint)).catch(() => undefined);
      continue;
    }
    result.testsSent = (result.testsSent ?? 0) + 1;
  }
}

/**
 * Lines a rider follows, checked once for everybody.
 *
 * One alert fetch covers every follower of every line, so this costs the same
 * whether one phone is watching or a thousand. Nothing is pushed unless the
 * line is properly in trouble and this phone has not already been told about
 * that same trouble — the judgement lives in decideLine, where it can be
 * tested.
 */
async function runLineAlerts(
  result: TickResult,
  now: number,
  outOfTime: () => boolean,
): Promise<void> {
  const watches = await listLineWatches();
  if (!watches.length) return;
  result.lines = watches.length;

  let alerts: Awaited<ReturnType<Awaited<ReturnType<typeof getProvider>>['getAlerts']>>;
  try {
    alerts = await (await getProvider()).getAlerts();
  } catch {
    // No alert feed this minute says nothing about the lines; try again next.
    return;
  }

  for (const { key, value: watch } of watches) {
    if (outOfTime()) {
      result.cutShort = true;
      return;
    }

    const action = decideLine(watch, alerts, now);
    if (action.do === 'nothing') continue;
    if (action.do === 'save') {
      await saveLineWatch(key, action.next);
      continue;
    }

    const sent = await sendPush(watch.subscription, lineMessage(action.alert, watch.routeName));
    if (sent === 'gone') {
      await removeLineWatch(key);
      await dropDevice(deviceId(watch.subscription.endpoint)).catch(() => undefined);
      continue;
    }
    if (sent === 'failed') continue; // Try again next minute; nothing is lost.

    await saveLineWatch(key, action.next);
    result.lineNotified = (result.lineNotified ?? 0) + 1;
  }
}

/**
 * How a rider names the service: "LW 1639" for a train, "21 bus" for a bus,
 * whose trip number is on no sign and in no announcement.
 * Falls back to the number alone when the timetable cannot place the trip.
 */
async function serviceLabel(tripNumber: string): Promise<string> {
  try {
    const found = await findTrip(tripNumber);
    const route = found ? await getRoute(found.trip.r) : null;
    if (route?.code && route.type === 'bus') return `${route.code} bus`;
    if (route?.code) return `${route.code} ${tripNumber}`;
    // No code, but the timetable still knows what kind of thing it is.
    if (route?.type === 'bus') return `bus ${tripNumber}`;
    if (route?.type === 'train') return `train ${tripNumber}`;
  } catch {
    // The number on its own is still enough to identify the service.
  }
  // GO runs more buses than trains, and this used to tell every bus rider
  // their "train" was on its way in.
  return `service ${tripNumber}`;
}

/** Departure time as a rider reads it, in Toronto. */
function clockAt(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return 'its scheduled time';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(at));
}

/** The stop's own name where we have it, falling back to what was saved. */
async function stopLabel(watch: PlatformWatch): Promise<string> {
  const stop = await getStop(watch.stopId).catch(() => null);
  return (stop?.name ?? watch.stopName).replace(/\s+GO(\s+Bus)?$/i, '');
}

/**
 * What became of one notification.
 *
 * The difference matters more than it looks. This used to return a plain
 * boolean and the caller deleted the watch whichever way it went — so a
 * single bad minute at Google's push service, a 500 or a dropped connection,
 * silently cancelled a rider's platform alert for good. A platform is posted
 * once; there is no second chance to catch it. `failed` now means try again
 * on the next tick, sixty seconds later, and only `gone` means the phone is
 * really not there any more.
 */
export type SendOutcome = 'sent' | 'gone' | 'failed';

async function sendPush(
  subscription: PushSubscriptionRecord,
  payload: {
    title: string;
    body: string;
    url: string;
    tag: string;
    popup?: PlatformPopupData | StopPopupData;
    /** Sounds even with the app on screen: the phone may be on a lap, seen by nobody. */
    loud?: boolean;
    /** The tag of the notification this one makes out of date. */
    replaces?: string;
    icon?: string;
  },
  /** Seconds a push service may go on trying for. */
  ttl = 600,
): Promise<SendOutcome> {
  if (!pushConfigured()) return 'failed';
  const id = deviceId(subscription.endpoint);
  const record = (accepted: boolean, status?: number) =>
    recordPush(id, { at: Date.now(), title: payload.title, accepted, status });
  try {
    const device = await getDevice(id);
    // Here and nowhere else. It used to be done once a tick, on the path taken
    // when a platform or a stop was being waited for, so on a fresh instance
    // with nothing else pending a line alert was refused for want of a
    // signature, every minute, without a word.
    configureWebPush();
    const reply = await webpush.sendNotification(subscription, pushBody(payload, device?.app), {
      TTL: ttl,
      // Without this, a push service is free to hold the notification until
      // the phone next wakes on its own — which is how alerts end up arriving
      // in a batch the moment the app is opened, long after they mattered.
      // A platform number has a useful life of minutes, so it goes now.
      urgency: 'high',
    });
    // Whatever becomes of the note, it has gone, and must not go twice.
    await record(true, reply?.statusCode);
    return 'sent';
  } catch (err) {
    const status = (err as { statusCode?: number } | null)?.statusCode;
    // The caller forgets a phone that has gone, and this record with it.
    if (status === 404 || status === 410) return 'gone';
    await record(false, status);
    return 'failed';
  }
}

/**
 * Act on the outcome: finish with the watch, or leave it for the next tick.
 *
 * A phone the push service says is gone has its device record removed too, so
 * nothing else in the app keeps writing to an address that no longer exists.
 */
async function settleWatch(
  key: string,
  watch: PlatformWatch,
  outcome: SendOutcome,
  result: TickResult,
): Promise<void> {
  if (outcome === 'sent') {
    await remove(SET, key);
    result.notified += 1;
    return;
  }
  if (outcome === 'gone') {
    await remove(SET, key);
    result.gone = (result.gone ?? 0) + 1;
    await dropDevice(deviceId(watch.subscription.endpoint)).catch(() => undefined);
    return;
  }

  // Try again next minute, but not forever: a watch that has failed this many
  // times is failing for a reason a retry will not fix.
  const attempts = (watch.attempts ?? 0) + 1;
  if (attempts >= MAX_SEND_ATTEMPTS) {
    await remove(SET, key);
    result.abandoned = (result.abandoned ?? 0) + 1;
    return;
  }
  await put(SET, key, { ...watch, attempts });
  result.retrying = (result.retrying ?? 0) + 1;
}
