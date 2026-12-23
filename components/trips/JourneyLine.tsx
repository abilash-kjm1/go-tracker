'use client';

import clsx from 'clsx';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Roll } from '@/components/ui/Roll';
import { RouteBadge, VehicleGlyph, VehicleWord, vehicleWord } from '@/components/ui/primitives';
import { forwardOnly } from '@/lib/client/forwardOnly';
import { motionLabel } from '@/lib/client/motion';
import { legInView } from '@/lib/client/tripProgress';
import { distanceKm, progressAlongLeg } from '@/lib/transit/geo';
import { isStaleFix } from '@/lib/transit/liveness';
import { formatAge, formatClock } from '@/lib/transit/time';
import type { TripDetail, TripStopTime } from '@/lib/transit/types';

/**
 * The journey drawn like a transit-map line diagram: the line in its own colour,
 * stations as rings on it, and a train that travels along the line between them.
 * Above it, a "now" panel says which leg the train is on and when it arrives.
 */
export function JourneyLine({
  trip,
  now,
  armedStopIds,
  onToggleAlert,
  actions,
  plain = false,
}: {
  trip: TripDetail;
  now: number;
  /** Buttons that belong between the board and the stop list. */
  actions?: React.ReactNode;
  /** Draw the panel on the ordinary surface, under a board that leads the page. */
  plain?: boolean;
  /** Stops with an arrival alert armed. */
  armedStopIds?: Set<string>;
  onToggleAlert?: (
    stopId: string,
    stopName: string,
    service?: { tripNumber?: string; departsAt?: string },
  ) => void;
}) {
  // GO's line colours are pure primaries (#ff0d00 red); softened towards slate they
  // stay recognisable without glaring on a light or dark page.
  // Dark mode lifts it toward white instead, so the line still glows on a dark page.
  const color = `color-mix(in srgb, color-mix(in srgb, ${trip.routeColor ?? '#0b4fd6'} 86%, #0c1b2e) calc(100% - var(--lift)), white)`;
  const stops = trip.stops;
  const [showPassed, setShowPassed] = useState(false);

  const hereIdx = stops.findIndex((s) => s.status === 'current');
  const nextIdx = stops.findIndex((s) => s.status === 'next');
  const hasPosition = hereIdx >= 0 || nextIdx >= 0;

  // The list starts at the stop just left, or the one it is standing at.
  const fromIdx = hereIdx >= 0 ? hereIdx : nextIdx > 0 ? nextIdx - 1 : -1;
  // The board draws the leg that is under way, or the one just finished.
  const leg = legInView(stops);
  const from = leg ? stops[leg.from] : undefined;
  const to = leg ? stops[leg.to] : undefined;

  const vehicle = trip.vehicle;
  const reported =
    hereIdx < 0 &&
    from &&
    to &&
    vehicle &&
    Number.isFinite(vehicle.latitude) &&
    Number.isFinite(vehicle.longitude) &&
    from.lat != null &&
    from.lon != null &&
    to.lat != null &&
    to.lon != null
      ? progressAlongLeg(
          vehicle.latitude,
          vehicle.longitude,
          { lat: from.lat, lon: from.lon },
          { lat: to.lat, lon: to.lon },
        )
      : hereIdx >= 0
        ? leg?.arrived
          ? 1
          : 0
        : null;

  // One leg, one direction of travel. The leg is part of the key, so moving on
  // to the next one starts a new track instead of rewinding the old.
  const legKey = `${trip.id}:${leg?.from ?? -1}`;
  const held = useRef<{ leg: string; value: number } | null>(null);
  const progress = reported == null ? null : forwardOnly(held.current, legKey, reported);
  useEffect(() => {
    held.current = progress == null ? null : { leg: legKey, value: progress };
  }, [legKey, progress]);

  const ahead = hereIdx >= 0 ? stops[hereIdx + 1] : stops[nextIdx];
  const arriveAt = ahead?.estimatedDeparture ?? ahead?.scheduledArrival ?? ahead?.scheduledDeparture;
  const minutes = arriveAt ? Math.max(0, Math.round((new Date(arriveAt).getTime() - now) / 60_000)) : null;
  const stopsLeft = stops.filter((s) => s.status === 'next' || s.status === 'upcoming').length;

  // Passed stops are folded away by default: what matters is what is ahead.
  const firstShown = showPassed || fromIdx < 0 ? 0 : Math.max(0, fromIdx);
  const hiddenCount = firstShown;

  return (
    <section aria-label="Journey" className="mt-3 space-y-3">
      {hasPosition && from && to ? (
        <NowPanel
          key={legKey}
          plain={plain}
          trip={trip}
          now={now}
          color={color}
          from={from}
          to={to}
          progress={progress ?? 0}
          waiting={hereIdx === 0}
          arrived={leg?.arrived ?? false}
          ahead={ahead}
          minutes={minutes}
          arriveAt={arriveAt}
          stopsLeft={stopsLeft}
        />
      ) : null}

      {actions}

      <div className="overflow-hidden rounded-2xl border hairline bg-[var(--bg-elevated)]">
        <div className="flex items-center justify-between gap-3 border-b px-4 py-3 hairline">
          <div className="min-w-0">
            <h2 className="section-title">All stops</h2>
            <p className="truncate text-small text-muted">
              {tidy(stops[0]?.stopName ?? '')} <span className="text-faint">to</span>{' '}
              {tidy(stops.at(-1)?.stopName ?? '')}
            </p>
          </div>
          <span className="tabular shrink-0 text-ui font-semibold text-muted">
            {stops.length} stops
          </span>
        </div>
        <div className="px-4 pb-2">
          {hiddenCount > 0 ? (
            <button
              type="button"
              onClick={() => setShowPassed(true)}
              className="mt-2 flex w-full items-center gap-2 rounded-xl bg-[var(--bg-sunken)] px-3 py-2 text-tiny font-semibold text-muted"
            >
              <span aria-hidden>▾</span>
              {hiddenCount} stop{hiddenCount === 1 ? '' : 's'} already passed
              <span className="ml-auto font-normal text-faint">Show</span>
            </button>
          ) : null}

          <ol className="pt-1">
            {stops.slice(firstShown).map((stop, i) => {
              const index = i + firstShown;
              return (
                <StopRow
                  key={`${stop.stopId}-${index}`}
                  stop={stop}
                  index={index}
                  isFirst={index === 0}
                  isLast={index === stops.length - 1}
                  follower={stops[index + 1]}
                  color={color}
                  progress={index === fromIdx && hereIdx < 0 ? progress : null}
                  minutes={stop.status === 'next' ? minutes : null}
                  armed={armedStopIds?.has(stop.stopId) ?? false}
                  onToggleAlert={onToggleAlert}
                  tripNumber={trip.tripNumber}
                  vehicleType={trip.vehicleType}
                />
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}

function tidy(name: string) {
  return name.replace(/\s+GO(\s+Bus)?$/i, '');
}

// ---- the "now" panel -------------------------------------------------------

function Fact({ value, label }: { value: string; label: string }) {
  return (
    <div className="min-w-0 border-l border-[var(--board-rule)] px-3 first:border-l-0 first:pl-0 last:pr-0">
      <dt className="sr-only">{label}</dt>
      <dd className="tabular truncate text-[19px] leading-tight font-semibold">{value}</dd>
      <p aria-hidden className="truncate text-tiny text-[var(--board-muted)]">
        {label}
      </p>
    </div>
  );
}

const kmText = (km: number) => (km < 1 ? `${Math.max(50, Math.round(km * 10) * 100)} m` : `${km.toFixed(1)} km`);

function NowPanel({
  trip,
  now,
  color,
  from,
  to,
  progress,
  waiting,
  arrived,
  ahead,
  minutes,
  arriveAt,
  stopsLeft,
  plain,
}: {
  plain: boolean;
  trip: TripDetail;
  now: number;
  color: string;
  from: TripStopTime;
  to: TripStopTime;
  progress: number;
  /** Still at its first stop. */
  waiting: boolean;
  /** Standing at `to`, having finished the leg. */
  arrived: boolean;
  /** The stop after this moment: `to` while moving, the one beyond when arrived. */
  ahead?: TripStopTime;
  minutes: number | null;
  arriveAt?: string;
  stopsLeft: number;
}) {
  const stops = trip.stops;
  const vehicle = trip.vehicle;
  const pct = Math.round(progress * 100);
  const fromName = tidy(from.stopName);
  const toName = tidy(to.stopName);
  const final = stops.at(-1);
  const delayMin = trip.delaySeconds != null ? Math.trunc(trip.delaySeconds / 60) : 0;
  const late = delayMin >= 1;

  // Distances along the route's own legs (straight between stops).
  const legs = stops.slice(1).map((st, i) => {
    const a = stops[i];
    return a.lat != null && a.lon != null && st.lat != null && st.lon != null
      ? distanceKm(a.lat, a.lon, st.lat, st.lon)
      : 0;
  });
  const total = legs.reduce((x, y) => x + y, 0);
  const toIdx = stops.indexOf(to);
  const legKm = toIdx > 0 ? legs[toIdx - 1] : 0;
  const leftOfLegKm = (1 - progress) * legKm;
  const toNextKm = arrived ? (legs[toIdx] ?? 0) : leftOfLegKm;
  const toEndKm = leftOfLegKm + legs.slice(toIdx).reduce((x, y) => x + y, 0);
  const doneFrac = total > 0 ? Math.min(1, Math.max(0, (total - toEndKm) / total)) : 0;

  // Measured at the last fix; an old one makes the countdown a timetable, not a sighting.
  const stale = isStaleFix(vehicle?.updatedAt, now);
  // The line's own colour, lifted far enough to be seen on navy.
  const lineInk = `color-mix(in srgb, ${trip.routeColor ?? '#7db0ff'} ${plain ? 85 : 55}%, white)`;

  const leftClock = formatClock(from.estimatedDeparture ?? from.scheduledDeparture);
  const finalClock = final ? formatClock(final.estimatedDeparture ?? final.scheduledArrival ?? final.scheduledDeparture) : '';

  return (
    <div className={clsx(plain ? 'board-plain' : 'board', 'animate-rise overflow-hidden rounded-3xl')}>
      <div className="flex items-center gap-3 px-5 pt-4">
        <RouteBadge
          code={trip.serviceCode ?? trip.routeCode}
          color={trip.routeColor}
          type={trip.vehicleType}
          className="ring-1 ring-[var(--board-rule)]"
        />
        <p className="min-w-0 flex-1 truncate text-small text-[var(--board-muted)]">
          {VehicleWord(trip.vehicleType)} {trip.tripNumber} to {tidy(trip.destination ?? '')}
          {trip.express ? ', express' : ''}
        </p>
        <span
          className="shrink-0 text-small font-semibold"
          style={{ color: late ? 'var(--board-late)' : 'var(--board-live)' }}
        >
          {late ? `${delayMin} min late` : 'On time'}
        </span>
      </div>

      {/* One question, answered at the size it deserves: where next, and when. */}
      <div className="flex items-end justify-between gap-4 px-5 pt-4">
        <div className="min-w-0">
          <p className="text-small text-[var(--board-muted)]">{arrived ? 'Now at' : 'Next stop'}</p>
          {/* Some bus stops are named after both streets, the highway and the
              car park; those get a size that fits in two lines. */}
          <p
            className={clsx(
              'font-display leading-[1.08] font-semibold text-balance',
              toName.length > 24 ? 'text-[22px]' : 'text-[30px]',
            )}
          >
            {toName}
          </p>
          {arrived && ahead ? (
            <p className="mt-1.5 text-small text-[var(--board-muted)]">
              Then {tidy(ahead.stopName)}
              {arriveAt ? ` at ${formatClock(arriveAt)}` : ''}
            </p>
          ) : null}
        </div>
        <p className="tabular shrink-0 text-right text-[46px] leading-[0.85] font-semibold">
          {arrived ? (
            <span className="text-[34px]">Here</span>
          ) : minutes == null ? (
            '–'
          ) : minutes === 0 ? (
            <span className="text-[34px]">Due</span>
          ) : (
            <>
              <Roll value={String(minutes)} />
              <span className="ml-1 text-[18px] font-medium text-[var(--board-muted)]">min</span>
            </>
          )}
        </p>
      </div>

      <div className="px-5 pt-6">
        <div className="relative mx-4 h-8">
          <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--board-rule)]" />
          <div
            className="glide absolute top-1/2 left-0 h-1.5 -translate-y-1/2 rounded-full"
            style={{ width: `${pct}%`, background: lineInk }}
          />
          <span
            aria-hidden
            className="absolute top-1/2 left-0 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] bg-[var(--board-bg)]"
            style={{ borderColor: lineInk }}
          />
          <span
            aria-hidden
            className="absolute top-1/2 right-0 size-3.5 translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-[var(--board-muted)] bg-[var(--board-bg)]"
          />
          <span
            className={clsx(
              'glide absolute top-1/2 z-10 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-xl ring-4 ring-[var(--board-bg)]',
              plain ? 'text-white' : 'text-[#0c1b2e]',
              stale ? 'opacity-60' : 'live-dot',
            )}
            style={
              { left: `${pct}%`, background: lineInk, '--pulse': lineInk } as React.CSSProperties
            }
            role="img"
            aria-label={
              waiting || arrived
                ? `${VehicleWord(trip.vehicleType)} is at ${arrived ? toName : fromName}`
                : `${VehicleWord(trip.vehicleType)} is ${pct}% of the way to ${toName}`
            }
          >
            <VehicleGlyph type={trip.vehicleType} className="size-5" />
          </span>
        </div>
        <div className="mt-1.5 flex items-start justify-between gap-4 text-small">
          <p className="min-w-0">
            <span className="block truncate font-medium">{fromName}</span>
            <span className="tabular text-[var(--board-muted)]">
              {waiting ? `Leaves ${leftClock}` : `Left ${leftClock}`}
            </span>
          </p>
          <p className="min-w-0 text-right">
            <span className="block truncate font-medium">{toName}</span>
            <span className="tabular text-[var(--board-muted)]">
              {arrived
                ? ahead
                  ? `Leaves ${formatClock(to.estimatedDeparture ?? to.scheduledDeparture)}`
                  : 'Last stop'
                : arriveAt
                  ? `Arrives ${formatClock(arriveAt)}`
                  : ''}
            </span>
          </p>
        </div>
      </div>

      <dl className="mx-5 mt-4 grid grid-cols-3 border-t border-[var(--board-rule)] py-3.5">
        <Fact value={ahead ? kmText(toNextKm) : '–'} label="to next stop" />
        <Fact value={String(stopsLeft)} label={stopsLeft === 1 ? 'stop to go' : 'stops to go'} />
        <Fact value={finalClock} label={`at ${tidy(final?.stopName ?? '')}`} />
      </dl>

      <div className="border-t border-[var(--board-rule)] px-5 py-3">
        <div
          className="h-1 overflow-hidden rounded-full bg-[var(--board-rule)]"
          role="img"
          aria-label={`${Math.round(doneFrac * 100)}% of the whole journey done`}
        >
          <div
            className="glide h-full rounded-full bg-[var(--board-fg)]"
            style={{ width: `${Math.round(doneFrac * 100)}%` }}
          />
        </div>
        {vehicle ? (
          <p
            className="mt-2 text-tiny"
            style={{ color: stale ? 'var(--board-late)' : 'var(--board-muted)' }}
          >
            {stale
              ? `No position for ${formatAge(vehicle.updatedAt, now).replace(/ ago$/, '')}. Times are from the timetable and last known delay.`
              : `${motionLabel(vehicle, now)}, position from ${formatAge(vehicle.updatedAt, now)}`}
            {vehicle.delayReason ? `. ${vehicle.delayReason}` : ''}
          </p>
        ) : null}
      </div>
    </div>
  );
}

// ---- one station on the line ------------------------------------------------

function StopRow({
  stop,
  index,
  isFirst,
  isLast,
  follower,
  color,
  progress,
  minutes,
  armed,
  onToggleAlert,
  tripNumber,
  vehicleType,
}: {
  stop: TripStopTime;
  index: number;
  isFirst: boolean;
  isLast: boolean;
  follower?: TripStopTime;
  color: string;
  progress: number | null;
  minutes: number | null;
  armed: boolean;
  vehicleType?: TripDetail['vehicleType'];
  onToggleAlert?: (
    stopId: string,
    stopName: string,
    service?: { tripNumber?: string; departsAt?: string },
  ) => void;
  tripNumber?: string;
}) {
  const passed = stop.status === 'departed';
  const here = stop.status === 'current';
  const next = stop.status === 'next';
  const terminal = isFirst || isLast;
  const clock = formatClock(stop.estimatedDeparture ?? stop.scheduledDeparture);
  const shifted =
    stop.estimatedDeparture &&
    stop.scheduledDeparture &&
    formatClock(stop.estimatedDeparture) !== formatClock(stop.scheduledDeparture);

  // The stretch below this stop is behind the train when this stop is passed
  // and the next one is too; otherwise it is ahead (full colour).
  const legBehind = passed && follower?.status === 'departed';
  const legLive = progress != null;

  return (
    <li className="relative flex gap-3" data-index={index}>
      <div className="relative w-10 shrink-0" aria-hidden>
        {!isLast ? (
          <span
            className="absolute top-[30px] -bottom-[30px] left-1/2 w-1.5 -translate-x-1/2 rounded-full"
            style={{
              background: legBehind || legLive ? 'var(--border-strong)' : color,
            }}
          />
        ) : null}
        {!isLast && legLive ? (
          <Fragment key="live">
            <span
              className="glide absolute top-[30px] left-1/2 w-2 -translate-x-1/2 rounded-full"
              style={{
                background: color,
                height: `calc((100% + 0px) * ${Math.min(1, progress ?? 0)})`,
                bottom: 'auto',
              }}
            />
            <span
              className="glide live-dot absolute left-1/2 z-20 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-xl text-white shadow-md ring-4 ring-[var(--bg-elevated)]"
              style={{
                background: color,
                top: `calc(30px + (100% ) * ${Math.min(1, progress ?? 0)})`,
              }}
            >
              <VehicleGlyph type={vehicleType} className="size-5" />
            </span>
          </Fragment>
        ) : null}

        {here ? (
          <span
            className="live-dot absolute top-[30px] left-1/2 z-20 grid size-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-2xl text-white shadow-lg ring-4 ring-[var(--bg-elevated)]"
            style={{ background: color }}
          >
            <VehicleGlyph type={vehicleType} className="size-6" />
          </span>
        ) : (
          <span
            className={clsx(
              'absolute top-[30px] left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--bg-elevated)]',
              terminal ? 'size-7 border-[6px]' : next ? 'size-6 border-[5px]' : 'size-5 border-[4px]',
              next && 'shadow-[0_0_0_6px_color-mix(in_srgb,var(--halo)_25%,transparent)]',
            )}
            style={
              {
                borderColor: passed ? 'var(--border-strong)' : color,
                '--halo': color,
              } as React.CSSProperties
            }
          />
        )}
      </div>

      <div className="flex min-w-0 flex-1 items-start justify-between gap-3 py-[16px]">
        <div className="min-w-0">
          <p
            className={clsx(
              'truncate leading-tight',
              here || next || terminal ? 'text-[17px] font-bold' : 'text-body font-medium',
              passed && 'text-[var(--fg-muted)]',
            )}
          >
            {tidy(stop.stopName)}
          </p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {here ? (
              <span
                className="rounded-full px-2 py-0.5 text-mini font-semibold text-white"
                style={{ background: color }}
              >
                {VehicleWord(vehicleType)} is here
              </span>
            ) : null}
            {next ? (
              <span
                className="rounded-full border px-2 py-0.5 text-mini font-semibold"
                style={{ borderColor: color, color }}
              >
                Next stop{minutes != null ? ` · ${minutes} min` : ''}
              </span>
            ) : null}
            {isFirst && !here ? (
              <span className="rounded-full bg-[var(--bg-sunken)] px-2 py-0.5 text-mini font-semibold text-muted">
                Start
              </span>
            ) : null}
            {isLast ? (
              <span className="rounded-full bg-[var(--bg-sunken)] px-2 py-0.5 text-mini font-semibold text-muted">
                Final stop
              </span>
            ) : null}
            {stop.platform ? (
              <span
                className="rounded-full px-2 py-0.5 text-mini font-semibold"
                style={{ background: 'var(--platform-bg)', color: 'var(--platform-fg)' }}
              >
                {stop.platform}
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onToggleAlert && !passed && !here ? (
            <button
              type="button"
              onClick={() =>
                onToggleAlert(stop.stopId, stop.stopName, {
                  tripNumber,
                  departsAt:
                    stop.estimatedDeparture ?? stop.scheduledDeparture ?? stop.scheduledArrival,
                })
              }
              aria-pressed={armed}
              aria-label={
                armed
                  ? `Stop alerting me at ${tidy(stop.stopName)}`
                  : `Alert me when the ${vehicleWord(vehicleType)} reaches ${tidy(stop.stopName)}`
              }
              className={clsx(
                'grid size-9 shrink-0 place-items-center rounded-full border transition-colors',
                armed ? 'border-transparent text-white' : 'border-[var(--border)] text-[var(--fg-faint)]',
              )}
              style={armed ? { background: color } : undefined}
            >
              <BellIcon ringing={armed} />
            </button>
          ) : null}
        <div className="text-right">
          <p
            className={clsx(
              'tabular text-ui',
              passed ? 'text-[var(--fg-faint)]' : 'font-semibold',
              shifted && !passed && 'text-[var(--color-warn-500)]',
            )}
          >
            {clock}
          </p>
          {shifted && !passed ? (
            <p className="tabular text-mini text-faint line-through">
              {formatClock(stop.scheduledDeparture)}
            </p>
          ) : null}
        </div>
        </div>
      </div>
    </li>
  );
}

function BellIcon({ ringing }: { ringing: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" aria-hidden>
      <path
        d="M12 3a6 6 0 0 0-6 6v3.6L4.6 15.4A1 1 0 0 0 5.5 17h13a1 1 0 0 0 .9-1.6L18 12.6V9a6 6 0 0 0-6-6Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        fill={ringing ? 'currentColor' : 'none'}
        fillOpacity={ringing ? 0.22 : 0}
      />
      <path d="M10 20a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
