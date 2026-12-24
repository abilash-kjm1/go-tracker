'use client';

import clsx from 'clsx';
import { PlatformAlertButton } from './PlatformAlertButton';
import Link from 'next/link';
import { ModeIcon, badgeColors } from '@/components/ui/primitives';
import { Roll } from '@/components/ui/Roll';
import { dayLabel, formatClockParts, formatCountdown } from '@/lib/transit/time';
import { useTicker } from '@/lib/client/useTransit';
import { directionColors, type Compass, type DirectionTone } from './directions';
import { serviceName } from '@/lib/transit/platformRules';
import type { Departure } from '@/lib/transit/types';

/**
 * A departure as a boarding pass.
 *
 * The line is a solid tile, the way it is on the front of the train; the
 * direction is an arrow in the direction's own colour, matching the heading of
 * the group it sits in. Nothing else on the card is coloured except a status
 * that needs attention and the platform, which is a sign.
 *
 * The platform is torn off into a stub behind a perforation with real punched
 * notches, which is what makes it read as a ticket rather than a dashed border.
 */
export function DepartureCard({
  departure,
  compact = false,
  tone,
  heading,
}: {
  departure: Departure;
  compact?: boolean;
  /** Which way it is heading; colours the spine, wash and platform stub. */
  tone?: DirectionTone;
  /** Compass heading, drawn as an arrow so colour is never the only signal. */
  heading?: Compass;
}) {
  const now = useTicker(15_000);
  const {
    scheduledTime,
    estimatedTime,
    arrivalTime,
    arrivalEstimated,
    arrivalStopName,
    delaySeconds,
    cancelled,
    vehicleType,
    platform,
    expectedPlatform,
    platformEta,
    platformNote,
    routeCode,
    serviceCode,
    routeColor,
    destination,
    routeName,
    realtime,
    express,
  } = departure;

  // Whole minutes, because the clocks beside it drop their seconds too.
  // Rounded, a train 40 seconds down read "1 min late" next to its own time.
  const delayMinutes = delaySeconds != null ? Math.trunc(delaySeconds / 60) : null;
  const late = !cancelled && delayMinutes != null && delayMinutes >= 1;
  const early = !cancelled && delayMinutes != null && delayMinutes <= -2;
  const effective = cancelled ? scheduledTime : (estimatedTime ?? scheduledTime);
  const departed = !cancelled && new Date(effective ?? 0).getTime() < now;

  const depart = formatClockParts(scheduledTime);
  const actual = formatClockParts(estimatedTime);
  const arrive = formatClockParts(late ? (arrivalEstimated ?? arrivalTime) : arrivalTime);
  const countdown = formatCountdown(effective, now);

  const isBus = vehicleType === 'bus';
  // Only the compass tones own the spine. Groups without a compass word (buses,
  // a terminus split by line) keep the service's own colour.
  const directional = !cancelled && (tone === 'a' || tone === 'b');
  const dir = tone && !cancelled ? directionColors(tone) : null;

  const statusColor = cancelled
    ? 'var(--status-disruption-fg)'
    : late || early
      ? 'var(--status-delayed-fg)'
      : realtime
        ? 'var(--status-live-fg)'
        : 'var(--fg-muted)';

  const statusLabel = cancelled
    ? 'Cancelled'
    : late
      ? `${delayMinutes} min late`
      : early
        ? `${Math.abs(delayMinutes ?? 0)} min early`
        : realtime
          ? 'On time'
          : 'Scheduled';

  const platformValue = platform?.replace(/^platforms?\s*/i, '');
  const hasPlatform = Boolean(platformValue);

  // Before it is posted, to be told what it is. After, to be told if it changes.
  const bell =
    !cancelled && !departed && departure.tripNumber ? (
      <PlatformAlertButton
        posted={hasPlatform}
        target={{
          stopId: departure.stopId,
          stopName: departure.stopName,
          tripId: departure.tripId,
          tripNumber: departure.tripNumber,
          departsAt: departure.estimatedTime ?? departure.scheduledTime,
          service: serviceName(serviceCode ?? routeCode, vehicleType, departure.tripNumber),
          platform,
        }}
      />
    ) : null;

  const body = (
    <>
      {/*
        Body: three lines, not four. The departure time and the line's identity
        share the top line — the time stays the biggest thing on the card and
        still sits at a fixed left edge, so a column of them scans straight
        down, while the badge rides the right of the same line instead of
        costing a line of its own. The route's full name moves to the status
        line, where it is context rather than a heading: the badge already says
        which line this is.

        The destination keeps the full width of the body. Pulling the time out
        into its own column would have aligned it more strictly and taken
        seventy pixels off names like "Durham College Oshawa GO", which is a
        bad trade on a 375px phone.
      */}
      <span className="min-w-0 flex-1 px-4 py-3 @max-[340px]:px-3">
        <span className="flex items-baseline gap-2">
          <span
            className={clsx(
              'tabular text-[28px] leading-none font-semibold @max-[340px]:text-[23px]',
              cancelled && 'text-[var(--fg-faint)] line-through',
            )}
          >
            {depart.time}
          </span>
          <span className="text-tiny font-medium text-faint">
            {depart.suffix.replace(/\./g, '')} {dayLabel(scheduledTime, now)}
          </span>
          {late && actual.time !== depart.time ? (
            <span className="tabular text-body leading-none font-semibold text-warn-500">
              {actual.time}
            </span>
          ) : null}

          <span className="ml-auto flex shrink-0 items-center gap-1.5 self-center">
            {heading && directional ? (
              <span style={{ color: dir?.fg }}>
                <Arrow heading={heading} />
              </span>
            ) : null}
            <ModeIcon type={vehicleType} className="size-4 shrink-0 text-[var(--fg-faint)]" />
            {express ? (
              <span
                className="shrink-0 rounded-md px-1.5 py-0.5 text-mini font-semibold"
                style={{ background: 'var(--express-surface)', color: 'var(--express)' }}
              >
                Express
              </span>
            ) : null}
            <span
              className="tabular inline-flex h-6 min-w-8 shrink-0 items-center justify-center rounded-md px-1.5 text-ui leading-none font-bold whitespace-nowrap"
              style={badgeColors(cancelled ? '#64748a' : (routeColor ?? '#4a5a6e'))}
            >
              {serviceCode ?? routeCode}
            </span>
          </span>
        </span>

        <span className="mt-1.5 block truncate text-[16px] leading-tight font-semibold @max-[340px]:text-ui">
          {arrivalStopName ?? destination ?? routeName}
        </span>

        <span className="mt-1 flex items-center gap-1.5 text-small text-muted">
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full"
            style={{ background: statusColor }}
          />
          <span className="shrink-0 font-medium whitespace-nowrap" style={{ color: statusColor }}>
            {statusLabel}
          </span>
          <span className="min-w-0 truncate text-faint">
            {arrivalTime && !cancelled ? `arrives ${arrive.time}` : routeName}
          </span>
        </span>
      </span>

      {/* Stub: the platform, torn off.

          It carries its own ground now. A platform number is the single piece
          of a departure a rider reads off a board and then walks on, and it
          was being drawn in the direction's colour — which for a bus is the
          neutral grey, so it came out the same ink as the destination beside
          it. The tag is cool and sign-like in both themes and is the only
          thing in the app wearing that blue, so the eye finds it without
          reading. The direction still speaks through the spine and the wash. */}
      <span
        className="flex w-[80px] shrink-0 flex-col items-center justify-between rounded-r-[15px] px-1.5 py-3 @max-[340px]:w-[68px]"
        style={hasPlatform ? { background: 'var(--platform-bg)' } : undefined}
      >
        <span
          className="text-mini font-medium"
          style={{ color: hasPlatform ? 'var(--platform-label)' : 'var(--fg-faint)' }}
        >
          {expectedPlatform && !platformValue ? 'Expected' : 'Platform'}
        </span>

        <span className="flex flex-1 flex-col items-center justify-center gap-0.5">
        {platformValue ? (
          <span
            style={{ color: 'var(--platform-fg)' }}
            className={clsx(
              'tabular leading-none font-bold',
              platformValue.length > 2
                ? 'text-body @max-[340px]:text-small'
                : 'text-[34px] @max-[340px]:text-[27px]',
            )}
          >
            {platformValue}
          </span>
        ) : (
          <>
            {expectedPlatform ? (
              <>
                {/* Dashed and unfilled: a provisional number, deliberately
                    unlike the solid one GO has actually committed to. */}
                <span
                  className="tabular rounded-md border-[1.5px] border-dashed px-1.5 py-0.5 text-body leading-none font-semibold @max-[340px]:text-small"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-muted)' }}
                >
                  {expectedPlatform.replace(/^platforms?\s*/i, '')}
                </span>
                <span className="text-center text-micro leading-tight text-faint">
                  not yet
                </span>
              </>
            ) : (
              <>
                {/* How long until GO calls it, worked out from how far ahead
                    this station is posting right now. The board itself is the
                    only evidence, so when it offers none this says nothing —
                    and it takes the number's place rather than hanging under a
                    dash, because it is the answer, not a footnote to one. */}
                {platformEta ? (
                  <>
                    <span className="tabular text-body leading-none font-bold text-[var(--fg-muted)] @max-[340px]:text-small">
                      ~{Math.max(1, Math.round((Date.parse(platformEta) - now) / 60_000))} min
                    </span>
                    <span className="text-center text-micro leading-tight text-faint">
                      until posted
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-[20px] leading-none font-bold text-faint">&mdash;</span>
                    {platformNote ? (
                      <span className="text-center text-micro leading-tight text-faint">soon</span>
                    ) : null}
                  </>
                )}
              </>
            )}
            {/* No platform yet is exactly when a rider wants telling. */}
            {bell}
          </>
        )}
        </span>

        <span className="flex items-center gap-1">
        {!cancelled && countdown ? (
          /* On a posted platform the countdown wears the tag's own ink: the
             status is already said twice on the left, and a green number on
             the blue tag made the tag look like two things at once. */
          <span
            className="tabular text-small leading-none font-semibold whitespace-nowrap"
            style={{
              color: departed
                ? 'var(--fg-faint)'
                : hasPlatform
                  ? 'var(--platform-label)'
                  : statusColor,
            }}
          >
            {/* The number a rider is actually watching, so it is the one
                that rolls rather than blinking to a new value. */}
            <Roll value={countdown} />
          </span>
        ) : null}
        {hasPlatform ? bell : null}
        </span>
      </span>
    </>
  );

  const className = clsx(
    '@container relative flex w-full items-stretch rounded-2xl border text-left hairline',
    'bg-[var(--bg-elevated)] shadow-[var(--shadow-card)]',
    'transition-[transform,box-shadow] duration-150',
    'hover:-translate-y-px hover:shadow-lg active:translate-y-0 active:scale-[0.997]',
    compact && 'text-small',
    cancelled && 'opacity-90',
    departed && 'opacity-55',
  );

  const label = `${depart.time} ${depart.suffix} ${dayLabel(scheduledTime, now)} ${serviceCode ?? routeCode ?? ''} ${
    heading ? `${heading}bound ` : ''
  }to ${arrivalStopName ?? destination ?? ''}, ${statusLabel}${
    platform
      ? `, ${platform}`
      : expectedPlatform
        ? `, ${expectedPlatform} expected, not yet confirmed`
        : platformEta
          ? `, platform expected to be posted in about ${Math.max(
              1,
              Math.round((Date.parse(platformEta) - now) / 60_000),
            )} minutes`
          : ''
  }`;

  if (!departure.tripId) {
    return (
      <div className={className} aria-label={label}>
        {body}
      </div>
    );
  }

  return (
    <Link
      href={`/trips/${encodeURIComponent(departure.tripId)}`}
      className={className}
      aria-label={label}
    >
      {body}
    </Link>
  );
}

/** A crisp SVG arrow — the glyph arrows render thin and uneven across fonts. */
function Arrow({ heading }: { heading: Compass }) {
  const rotate: Record<Compass, number> = { east: 0, south: 90, west: 180, north: 270 };
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-5"
      fill="none"
      aria-hidden
      style={{ transform: `rotate(${rotate[heading]}deg)` }}
    >
      <path
        d="M4.5 12h15m-6-6 6 6-6 6"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
