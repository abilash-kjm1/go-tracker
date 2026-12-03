'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { JourneyLine } from './JourneyLine';
import { EmptyState, Skeleton } from '@/components/ui/primitives';
import { LiveIndicator } from '@/components/ui/LiveIndicator';
import { useActiveTrip, useWakeLock } from '@/lib/client/activeTrip';
import { fixAgeMs, isStaleFix } from '@/lib/transit/liveness';
import { formatAge } from '@/lib/transit/time';
import { useStopAlertWatcher, useStopAlerts } from '@/lib/client/stopAlerts';
import { useTicker, useTransit } from '@/lib/client/useTransit';
import { formatClock } from '@/lib/transit/time';
import type { TripDetail } from '@/lib/transit/types';

const tidy = (name: string) => name.replace(/\s+GO(\s+Bus)?$/i, '');

/**
 * The screen to keep open while travelling: how many stops until you get off,
 * when you arrive, and the alerts that will tell you. One active journey only.
 */
/** "14 min", "2 h" — a length of time, where formatAge gives "14 min ago". */
function sinceLabel(iso: string | undefined, now: number): string {
  return formatAge(iso, now).replace(/\s*ago$/, '');
}

/**
 * How long until the rider gets off.
 *
 * Minutes are the right unit on board and nowhere else: a journey started
 * the night before came out as "635 min", which is a number no one can read
 * as ten and a half hours. Past an hour and a half it changes gear.
 */
function untilLabel(minutes: number): string {
  if (minutes < 1) return 'now';
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'tomorrow' : `in ${days} days`;
}

export function MyTripScreen() {
  const { trip, ready, end } = useActiveTrip();
  const [awake, setAwake] = useState(true);
  const wakeSupported = useWakeLock(awake);
  const now = useTicker(15_000);

  /*
    The leg you are on.

    The comment here used to promise "the first whose alighting stop is still
    ahead" and the code was a plain useState(0) that nothing ever advanced.
    So a rider changing at Burlington watched the screen go on counting down
    to a stop their bus had already reached, and the only way forward was a
    "Show next leg" button they had no reason to think was required. The
    screen followed the journey right up to the moment it mattered.

    It advances itself now, and stops doing so the moment the rider steers:
    looking back at a leg you have finished is a thing people do, and being
    dragged forward again while you read is worse than not moving at all.
  */
  const legs = trip?.legs ?? [];
  const [legIndex, setLegIndex] = useState(0);
  const [steered, setSteered] = useState(false);
  const leg = legs[Math.min(legIndex, Math.max(0, legs.length - 1))];

  const { data: detail, meta, freshness, loading } = useTransit<TripDetail>(
    leg ? `/api/transit/trips/${encodeURIComponent(leg.tripId)}` : null,
    { intervalMs: 20_000, enabled: Boolean(leg) },
  );

  const stopAlerts = useStopAlerts(leg?.tripId);
  useStopAlertWatcher(detail ?? null, stopAlerts.alerts, stopAlerts.markFired);

  // Done with this leg once the vehicle has actually left the stop the rider
  // gets off at — `departed`, not `current`, so the screen does not move on
  // while they are still standing up.
  const alightStatus = detail?.stops.find((st) => st.stopId === leg?.alightStopId)?.status;
  useEffect(() => {
    if (steered || alightStatus !== 'departed') return;
    setLegIndex((i) => Math.min(i + 1, legs.length - 1));
  }, [steered, alightStatus, legs.length]);

  // A new journey starts at its first leg, however the last one ended.
  const tripId = trip?.id;
  useEffect(() => {
    setLegIndex(0);
    setSteered(false);
  }, [tripId]);

  if (ready && !trip) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 pt-safe">
        <header className="pt-6 pb-4">
          <h1 className="pr-dangle text-[28px] leading-tight font-semibold tracking-tight">My trip</h1>
        </header>
        <EmptyState
          title="No journey on the go"
          body="Plan a trip from the home screen and tap Start this trip. This page then follows you, counts down your stops and tells you when to get off."
        />
        <Link
          href="/"
          className="mt-3 flex min-h-12 items-center justify-center rounded-2xl bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-fg)]"
        >
          Plan a trip
        </Link>
      </div>
    );
  }

  if (!trip || !leg) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-3 px-4 pt-10">
        <Skeleton className="h-24 rounded-3xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    );
  }

  const stops = detail?.stops ?? [];
  const alightIndex = stops.findIndex((s) => s.stopId === leg.alightStopId);
  const nextIndex = stops.findIndex((s) => s.status === 'next' || s.status === 'current');
  const stopsLeft = alightIndex >= 0 && nextIndex >= 0 ? Math.max(0, alightIndex - nextIndex + 1) : null;
  const alight = alightIndex >= 0 ? stops[alightIndex] : undefined;
  const arriveAt = alight?.estimatedDeparture ?? alight?.scheduledArrival ?? alight?.scheduledDeparture;
  const minutes = arriveAt ? Math.max(0, Math.round((new Date(arriveAt).getTime() - now) / 60_000)) : null;
  const finalLeg = legIndex === legs.length - 1;
  const arrived = stopsLeft === 0 && alight?.status !== 'upcoming';

  /*
    How old the position behind all of this actually is.

    "3 stops left" and "12 min" are worked out from where the vehicle last
    reported, and the live dot above them was reading the age of the API
    response rather than the age of the fix. On a bus that had gone quiet for
    nine minutes the screen looked just as confident as one reporting every
    twenty seconds, which is the whole of "the data is not accurate": the
    numbers were not wrong so much as older than they appeared.
  */
  const positionAt = detail?.vehicle?.updatedAt;
  const positionStale = Boolean(positionAt) && isStaleFix(positionAt, now);
  const positionLost = Boolean(positionAt) && fixAgeMs(positionAt, now) > 10 * 60_000;

  /*
    Before the vehicle is running there is no "next" stop to count back from,
    and the screen put a question mark in the place a number goes. The length
    of the leg is known from the timetable whether anything is moving or not,
    so it says that instead and labels it for what it is.
  */
  const boardIndex = stops.findIndex((st) => st.stopId === leg.boardStopId);
  const legLength = boardIndex >= 0 && alightIndex > boardIndex ? alightIndex - boardIndex : null;
  const counting = stopsLeft != null;
  const count = stopsLeft ?? legLength;

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-safe pb-28">
      {/* The signal hangs in this corner on every screen, and this header had
          never been told: it ran End trip underneath the lamp, which left the
          one control for stopping a journey reading "End tri". */}
      <header className="pr-dangle clear-dangle flex items-center justify-between gap-3 pt-6 pb-3">
        <div className="min-w-0">
          <h1 className="truncate text-[26px] leading-tight font-semibold tracking-tight">My trip</h1>
          <p className="truncate text-small text-muted">
            {tidy(trip.originName)} → {tidy(trip.destinationName)}
          </p>
        </div>
        <button
          type="button"
          onClick={end}
          className="shrink-0 rounded-full bg-[var(--bg-sunken)] px-3.5 py-2 text-tiny font-semibold text-muted"
        >
          End trip
        </button>
      </header>

      {/* The one number that matters while you are on board. */}
      <section
        className="relative overflow-hidden rounded-3xl px-5 py-5 text-white"
        style={{ background: 'linear-gradient(150deg, #04351f 0%, #067a45 100%)' }}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="text-mini font-bold tracking-[0.18em] text-white/60 uppercase">
            {finalLeg ? 'Get off at' : 'Change at'}
          </p>
          {/* The age of the fix, not the age of the response. */}
          <LiveIndicator
            freshness={positionStale ? 'stale' : freshness}
            updatedAt={positionAt ?? meta?.updatedAt ?? null}
            compact
          />
        </div>
        <p className="mt-1 truncate text-[26px] leading-tight font-bold">{tidy(leg.alightStopName)}</p>

        <div className="mt-4 flex items-end gap-5">
          <div>
            <p className="tabular text-[46px] leading-none font-black">
              {loading && count == null ? '–' : (count ?? '–')}
            </p>
            <p className="mt-1 text-mini font-semibold tracking-wide text-white/60">
              {counting
                ? count === 1
                  ? 'stop to go'
                  : 'stops to go'
                : count === 1
                  ? 'stop on this leg'
                  : 'stops on this leg'}
            </p>
          </div>
          <span aria-hidden className="mb-6 h-10 w-px bg-white/20" />
          <div>
            <p className="tabular text-[24px] leading-none font-bold">
              {minutes != null ? untilLabel(minutes) : '—'}
            </p>
            <p className="mt-1 text-mini font-semibold tracking-wide text-white/60">
              {arriveAt ? formatClock(arriveAt) : 'no estimate yet'}
            </p>
          </div>
        </div>

        {arrived ? (
          <p className="mt-4 rounded-xl bg-white/15 px-3 py-2 text-small font-bold">
            {finalLeg ? 'This is your stop.' : 'Change here for your next leg.'}
          </p>
        ) : null}

        {positionStale ? (
          <p className="mt-4 flex items-start gap-2 rounded-xl bg-[#ffd078]/20 px-3 py-2 text-small font-semibold text-[#ffe8b8]">
            <span aria-hidden>!</span>
            <span>
              {positionLost
                ? `This ${detail?.vehicleType === 'bus' ? 'bus' : 'train'} has not reported its position in ${sinceLabel(positionAt, now)}. Treat the count beside it as a guess until it does.`
                : `Position last reported ${formatAge(positionAt, now)} — the countdown may be behind.`}
            </span>
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          {detail ? (
            <Link
              href={`/map?trip=${encodeURIComponent(detail.id)}`}
              className="rounded-full bg-white/15 px-3.5 py-2 text-tiny font-bold ring-1 ring-white/20"
            >
              Show on map
            </Link>
          ) : null}
          {legs.length > 1 ? (
            <button
              type="button"
              onClick={() => {
                setSteered(true);
                setLegIndex((i) => (i + 1) % legs.length);
              }}
              className="rounded-full bg-white/15 px-3.5 py-2 text-tiny font-bold ring-1 ring-white/20"
            >
              {finalLeg ? 'Back to first leg' : 'Look at next leg'}
            </button>
          ) : null}
          {wakeSupported ? (
            <button
              type="button"
              onClick={() => setAwake((v) => !v)}
              aria-pressed={awake}
              className="rounded-full px-3.5 py-2 text-tiny font-bold ring-1 ring-white/20"
              style={awake ? { background: '#7dfab8', color: '#04351f' } : { background: 'rgb(255 255 255 / 0.15)' }}
            >
              {awake ? 'Screen staying on' : 'Keep screen on'}
            </button>
          ) : null}
        </div>
      </section>

      {stopAlerts.permission === 'default' ? (
        <button
          type="button"
          onClick={() => void stopAlerts.request()}
          className="mt-3 flex min-h-12 w-full items-center justify-center rounded-2xl bg-[var(--accent)] px-4 text-small font-bold text-[var(--accent-fg)]"
        >
          Allow notifications for your stop alerts
        </button>
      ) : null}
      {stopAlerts.permission === 'granted' ? (
        <p className="mt-3 rounded-2xl border px-4 py-3 text-tiny text-muted hairline bg-[var(--bg-elevated)]">
          {stopAlerts.armedCount} alert{stopAlerts.armedCount === 1 ? '' : 's'} set on this leg. These
          reach you with the phone locked, so you can put it away.
        </p>
      ) : null}

      {detail ? (
        <JourneyLine
          trip={detail}
          now={now}
          armedStopIds={stopAlerts.armedStopIds}
          onToggleAlert={stopAlerts.toggle}
        />
      ) : (
        <Skeleton className="mt-3 h-64 rounded-2xl" />
      )}
    </div>
  );
}
