import { distanceKm } from './geo';
import { serviceName } from './platformRules';
import type { TripDetail, TripStopTime } from './types';

/**
 * When to speak about a stop, and what to say.
 *
 * Twice for each stop: about five minutes out, to pack up, and again when it is
 * the next one, to get off. Once was not enough. A single "Burlington is next"
 * is read, agreed with and forgotten by the time the doors open.
 *
 * Pure, and shared by the server's minute-by-minute check and the open app, so
 * the pop-up and the notification always say the same thing.
 */

const MINUTE = 60_000;

/**
 * The first word. Half a minute over, because the check runs once a minute:
 * this way it lands between four and a half and five and a half, not four and five.
 */
export const SOON_MS = 5.5 * MINUTE;
/** The last word, and only once no other stop comes first. */
export const LAST_MS = 3 * MINUTE;
/** Close enough to count as arriving, whatever the clock believes. */
const APPROACH_KM = 1.5;
/**
 * How far past a stop an alert is still worth sending. The check runs every
 * minute, so a stop caught as `departed` is normally a minute or two old.
 */
const STALE_MS = 5 * MINUTE;
/**
 * After losing sight of a vehicle, how long to wait before trusting the clock
 * and the delay it was last known to have. This was ten minutes, so a bus that
 * went quiet just short of a stop was announced well after it.
 */
const LOST_MS = 2 * MINUTE;
/** With nothing live to go on, let a watch go this long after its time. */
const GRACE_MS = 10 * MINUTE;
/** Nothing GO runs is later than this and still coming. */
const GIVE_UP_MS = 4 * 60 * MINUTE;

/** Why a rider wants to know: they get off here, they change here, or they marked it. */
export type StopRole = 'alight' | 'change' | 'mark';

export interface StopAsk {
  stopId: string;
  departsAt: string;
  role?: StopRole;
  /** Where they get on. Nothing about getting off is said before it has gone from there. */
  boardStopId?: string;
  /** On a change, what they are changing to: "4:39 p.m. 18 bus". */
  then?: string;
  /** Already told it is five minutes away. */
  told?: 'soon';
}

/** next: it is the next stop. here: standing at it. passed: just left it. */
export type StopStep = 'soon' | 'next' | 'here' | 'passed';

export type StopDecision =
  | { do: 'wait' }
  | { do: 'expire' }
  | {
      do: 'send';
      step: StopStep;
      /** False when GO is not saying where it is, and this is the timetable talking. */
      live: boolean;
      /** Whole minutes to go, when there is at least one. */
      minutes?: number;
    };

/** When this vehicle should reach the stop, with its delay on top. */
function dueAt(stop: TripStopTime, delaySeconds = 0): number {
  const arrival = Date.parse(stop.scheduledArrival ?? '');
  if (Number.isFinite(arrival)) return arrival + delaySeconds * 1000;
  return Date.parse(stop.estimatedDeparture ?? stop.scheduledDeparture ?? '');
}

export interface LastSeen {
  at: number;
  delaySeconds?: number;
}

/** True when the trip's stops are laid out from a live position, not the clock. */
export const isPlaced = (trip: TripDetail | null | undefined) =>
  Boolean(trip?.vehicle && trip.stops.some((s) => s.status === 'next' || s.status === 'current'));

/** The stop asked about: the first call there after the one they board at. */
function locate(ask: StopAsk, trip: TripDetail) {
  const board = ask.boardStopId ? trip.stops.findIndex((s) => s.stopId === ask.boardStopId) : -1;
  const index = trip.stops.findIndex((s, i) => i > board && s.stopId === ask.stopId);
  return { index, stop: trip.stops[index], board: trip.stops[board] };
}

export function decideStop(
  ask: StopAsk,
  trip: TripDetail | null | undefined,
  now: number,
  /** When this trip last had a live position, for riding out a gap in the feed. */
  seen?: LastSeen,
): StopDecision {
  const asked = Date.parse(ask.departsAt);
  if (Number.isFinite(asked) && now - asked > GIVE_UP_MS) return { do: 'expire' };

  const { stop, board } = trip ? locate(ask, trip) : {};
  if (!trip || !stop) {
    return Number.isFinite(asked) && now - asked > GRACE_MS ? { do: 'expire' } : { do: 'wait' };
  }

  const placed = isPlaced(trip);
  const due = dueAt(stop, trip.delaySeconds ?? (placed ? undefined : seen?.delaySeconds));
  const left = due - now;
  const minutes = Math.round(left / MINUTE);
  const send = (step: StopStep): StopDecision => ({
    do: 'send',
    step,
    live: placed,
    minutes: minutes >= 1 && (step === 'soon' || step === 'next') ? minutes : undefined,
  });
  // On a short hop the stop can be five minutes off while the bus has still to
  // reach the rider, who does not need telling to get off it.
  const waitingToBoard = board != null && board.status !== 'departed' && stop.status !== 'departed';

  if (placed) {
    if (stop.status === 'departed') return -left > STALE_MS ? { do: 'expire' } : send('passed');
    if (waitingToBoard) return { do: 'wait' };
    if (stop.status === 'current') return send('here');

    // Still ahead, so it is waited for however late it is running.
    const { vehicle } = trip;
    const close =
      vehicle && stop.lat != null && stop.lon != null
        ? distanceKm(vehicle.latitude, vehicle.longitude, stop.lat, stop.lon) <= APPROACH_KM
        : false;
    // "Next" is not a time: from Niagara Falls, Burlington is the next stop for
    // the best part of an hour. And three minutes is not "next": said with
    // another stop in between, it gets somebody off at the wrong one.
    if (stop.status === 'next' && (close || left <= LAST_MS)) return send('next');
    return ask.told !== 'soon' && left <= SOON_MS ? send('soon') : { do: 'wait' };
  }

  // No position. A gap of a minute or two is GO's feed catching its breath.
  if (seen && now - seen.at < LOST_MS) return { do: 'wait' };
  if (!Number.isFinite(due)) return { do: 'wait' };
  if (-left > GRACE_MS) return { do: 'expire' };
  if (waitingToBoard) return { do: 'wait' };
  if (left <= LAST_MS) return send('next');
  return ask.told !== 'soon' && left <= SOON_MS ? send('soon') : { do: 'wait' };
}

/** Everything either the notification or the pop-up needs to say it. */
export interface StopPopupData {
  kind: 'stop';
  step: StopStep;
  live: boolean;
  role: StopRole;
  minutes?: number;
  /** When it is due there, so an open pop-up can go on counting. */
  dueAt?: string;
  stop: string;
  stopId: string;
  tripId: string;
  /** The last few stops before this one that are still to come. */
  before: string[];
  /** How many there are altogether. */
  between: number;
  /** "18E bus", "LW 1639". */
  service: string;
  vehicle: 'bus' | 'train';
  then?: string;
  url: string;
  tag: string;
}

const tidy = (name: string) => name.replace(/\s+GO(\s+Bus)?$/i, '');

/** One per stop and step. See replacesTag for why the two do not share one. */
export const stopTag = (tripId: string, stopId: string, step: StopStep) =>
  `stop-${tripId}-${stopId}-${step === 'soon' ? 'soon' : 'last'}`;

export function stopNews(
  ask: StopAsk & { stopName: string },
  trip: TripDetail,
  action: Extract<StopDecision, { do: 'send' }>,
  seen?: LastSeen,
): StopPopupData {
  const { index, stop } = locate(ask, trip);
  const role = ask.role ?? 'mark';
  const next = trip.stops.findIndex((s) => s.status === 'next');
  // Known only from a position. The clock's idea of which stops are left is a guess.
  const ahead = action.live && next >= 0 ? trip.stops.slice(next, index) : [];
  const due = stop ? dueAt(stop, trip.delaySeconds ?? seen?.delaySeconds) : Number.NaN;
  return {
    kind: 'stop',
    step: action.step,
    live: action.live,
    role,
    minutes: action.minutes,
    dueAt: Number.isFinite(due) ? new Date(due).toISOString() : undefined,
    stop: tidy(ask.stopName),
    stopId: ask.stopId,
    tripId: trip.id,
    before: ahead.slice(-2).map((s) => tidy(s.stopName)),
    between: ahead.length,
    service: serviceName(trip.serviceCode ?? trip.routeCode, trip.vehicleType, trip.tripNumber ?? ''),
    vehicle: trip.vehicleType === 'bus' ? 'bus' : 'train',
    then: ask.then,
    url: role === 'mark' ? `/trips/${encodeURIComponent(trip.id)}` : '/my-trip',
    tag: stopTag(trip.id, ask.stopId, action.step),
  };
}

const away = (minutes?: number) => (minutes ? `about ${minutes} min away` : 'less than a minute away');

/**
 * The words, for a lock screen.
 *
 * iOS gives a web app's notification no colour, no picture and no fonts, only
 * text beside the app's own icon. So the colour is in the emoji: yellow to get
 * ready, red to get off. The title says what to do and where, because the title
 * is all that is read from a phone pulled halfway out of a pocket.
 */
export function stopMessage(n: StopPopupData): { title: string; body: string } {
  const at = n.stop.toUpperCase();
  const ride = `${n.vehicle === 'bus' ? '🚌' : '🚆'} ${n.service}`;
  const blind = `GO is not showing where the ${n.vehicle} is, so this goes by the timetable.`;
  const change = n.then ? `Get off here for the ${n.then}.` : 'Get off here for your connection.';

  if (n.step === 'soon') {
    const first = {
      alight: '🎒 Your stop is coming up. Get your things ready.',
      change: `🔁 You change here${n.then ? ` for the ${n.then}` : ''}. Get your things ready.`,
      mark: '🔔 The stop you marked is coming up.',
    }[n.role];
    const where =
      n.between === 0 ? 'this is the next stop' : `${n.between} stop${n.between === 1 ? '' : 's'} before it`;
    return {
      title: `🟡 ${n.minutes ?? 5} MIN TO ${at}`,
      body: `${first}\n${n.live ? `${ride} · ${where}` : blind}`,
    };
  }

  if (n.step === 'passed') {
    return n.role === 'mark'
      ? { title: `🔴 JUST LEFT ${at}`, body: `🔔 ${n.service} has just been at the stop you marked.` }
      : {
          title: `⚠️ ${at} WAS YOUR STOP`,
          body: `The ${n.vehicle} has just left it. If you are still on board, get off at the next stop.`,
        };
  }

  const here = n.step === 'here';
  if (!n.live) {
    const what = { alight: '🚪 Your stop is', change: '🔁 Your change is', mark: '🔔 The stop you marked is' }[n.role];
    return { title: `🔴 ${at} IS DUE NOW`, body: `${what} about now. ${blind}` };
  }
  switch (n.role) {
    case 'alight':
      return here
        ? { title: `🔴 GET OFF NOW: ${at}`, body: `🚪 The ${n.vehicle} is at your stop.` }
        : { title: `🔴 GET OFF NEXT: ${at}`, body: `🚪 This is your stop, ${away(n.minutes)}.\n${ride}` };
    case 'change':
      return here
        ? { title: `🔴 CHANGE HERE: ${at}`, body: `🔁 ${change}` }
        : { title: `🔴 CHANGE NEXT: ${at}`, body: `🔁 ${change}\n${ride} · ${away(n.minutes)}` };
    default:
      return here
        ? { title: `🔴 NOW AT ${at}`, body: `🔔 ${n.service} is at the stop you marked.` }
        : { title: `🔴 NEXT STOP: ${at}`, body: `🔔 The stop you marked, ${away(n.minutes)}.\n${ride}` };
  }
}

/**
 * The notification this one takes the place of.
 *
 * The usual way is to give both the same tag, and then whether the second one
 * makes a sound is up to the phone. This is the one that must. So it arrives as
 * a new notification, and the old one is cleared from under it.
 */
export const replacesTag = (n: StopPopupData) =>
  n.step === 'soon' ? undefined : stopTag(n.tripId, n.stopId, 'soon');
