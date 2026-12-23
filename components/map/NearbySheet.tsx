'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Roll } from '@/components/ui/Roll';
import { Skeleton } from '@/components/ui/primitives';
import { useNearby } from '@/lib/client/useNearby';
import { useTicker, useTransit } from '@/lib/client/useTransit';
import { formatDistance } from '@/lib/transit/geo';
import { formatClock, formatCountdown } from '@/lib/transit/time';
import type { Departure } from '@/lib/transit/types';

/** How tall the sheet is in each of its two positions. */
const PEEK = 112;
const OPEN_FRACTION = 0.56;
/** Past this much of a drag the sheet changes position rather than springing back. */
const SNAP_PX = 44;

/**
 * What you can catch from here, under the map.
 *
 * The map answers "where is everything". Standing on a platform in the rain
 * that is the wrong question — the one worth answering is "what can I get on
 * next", and until now the map could not answer it at all. This is the half
 * of the screen that can.
 *
 * Location is never asked for on arrival. The hook only reads a position the
 * browser already says is granted; otherwise the sheet shows a button and
 * waits to be asked, which is both the polite order and the one that gets a
 * yes. Refused or unavailable, the sheet says so and offers the station list
 * instead of sitting empty.
 */
export function NearbySheet({ onFocusStop }: { onFocusStop?: (lon: number, lat: number) => void }) {
  const { status, stops, request } = useNearby(5);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [drag, setDrag] = useState(0);
  const start = useRef<number | null>(null);

  const stop = stops[Math.min(index, stops.length - 1)];

  // A new fix can return a shorter list than the one being read.
  useEffect(() => {
    if (index >= stops.length) setIndex(0);
  }, [stops.length, index]);

  const height = open ? `${Math.round(OPEN_FRACTION * 100)}dvh` : `${PEEK}px`;

  const onDown = (event: React.PointerEvent) => {
    start.current = event.clientY;
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };
  const onMove = (event: React.PointerEvent) => {
    if (start.current == null) return;
    // Down is positive; the sheet can only be dragged toward its other state.
    const dy = event.clientY - start.current;
    setDrag(open ? Math.max(0, dy) : Math.min(0, dy));
  };
  const onUp = () => {
    if (start.current == null) return;
    if (Math.abs(drag) > SNAP_PX) setOpen(!open);
    start.current = null;
    setDrag(0);
  };

  return (
    <div
      className="pointer-events-auto absolute inset-x-0 bottom-0 z-20 flex flex-col overflow-hidden rounded-t-3xl border-t surface hairline"
      style={{
        height,
        transform: `translateY(${drag}px)`,
        transition: start.current == null ? 'height 260ms cubic-bezier(0.22,1,0.36,1)' : 'none',
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        aria-expanded={open}
        aria-label={open ? 'Collapse nearby departures' : 'Expand nearby departures'}
        className="flex w-full shrink-0 touch-none flex-col items-center gap-2 px-4 pt-2.5 pb-1"
      >
        <span aria-hidden className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
      </button>

      {status === 'granted' && stop ? (
        <Board
          stop={stop}
          stops={stops}
          index={index}
          onPick={(i) => {
            setIndex(i);
            const picked = stops[i];
            if (picked) onFocusStop?.(picked.lon, picked.lat);
          }}
          open={open}
        />
      ) : (
        <Placeholder status={status} onRequest={request} />
      )}
    </div>
  );
}

function Placeholder({
  status,
  onRequest,
}: {
  status: ReturnType<typeof useNearby>['status'];
  onRequest: () => void;
}) {
  if (status === 'prompting') {
    return (
      <div className="px-4 pb-4">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="mt-2 h-4 w-56" />
      </div>
    );
  }

  /*
    Refused or unsupported, the sheet does not nag and does not sit empty.
    The station list answers the same question with two more taps, and a
    rider who said no to location said no for a reason.
  */
  if (status === 'denied' || status === 'unsupported') {
    return (
      <div className="flex items-center justify-between gap-3 px-4 pb-4">
        <p className="text-small text-muted">
          {status === 'denied'
            ? 'Location is off, so the map cannot tell what is near you.'
            : 'This browser cannot share a location.'}
        </p>
        <Link
          href="/stations"
          className="shrink-0 rounded-full border px-3 py-1.5 text-small font-semibold hairline"
        >
          Pick a station
        </Link>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 px-4 pb-4">
      <p className="min-w-0 text-small text-muted">See what is leaving from stops around you.</p>
      <button
        type="button"
        onClick={onRequest}
        className="shrink-0 rounded-full px-3.5 py-1.5 text-small font-semibold"
        style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
      >
        Use my location
      </button>
    </div>
  );
}

function Board({
  stop,
  stops,
  index,
  onPick,
  open,
}: {
  stop: ReturnType<typeof useNearby>['stops'][number];
  stops: ReturnType<typeof useNearby>['stops'];
  index: number;
  onPick: (i: number) => void;
  open: boolean;
}) {
  const now = useTicker(15_000);
  const { data, loading } = useTransit<Departure[]>(
    `/api/transit/stations/${encodeURIComponent(stop.id)}/departures?limit=8`,
    { intervalMs: 30_000 },
  );

  /*
    A board keeps services that have just gone, for context. In a list headed
    "what can I catch" they are noise at best and a missed train at worst, so
    anything more than half a minute past is dropped.
  */
  const next = (data ?? []).filter((d) => {
    const at = new Date(d.estimatedTime ?? d.scheduledTime).getTime();
    return Number.isFinite(at) && at >= now - 30_000;
  });

  return (
    <>
      <div className="flex shrink-0 items-baseline justify-between gap-3 px-4 pb-2.5">
        <h2 className="min-w-0 truncate text-body font-bold">{tidy(stop.name)}</h2>
        <span className="tabular shrink-0 text-tiny text-faint">
          {formatDistance(stop.distanceKm)} away
        </span>
      </div>

      {stops.length > 1 ? (
        <div className="no-scrollbar flex shrink-0 gap-1.5 overflow-x-auto px-4 pb-2">
          {stops.map((s, i) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onPick(i)}
              aria-pressed={i === index}
              className={`shrink-0 rounded-full border px-3 py-1 text-tiny font-semibold whitespace-nowrap hairline ${
                i === index ? 'bg-[var(--fg)] text-[var(--bg)]' : 'text-muted'
              }`}
            >
              {tidy(s.name)}
            </button>
          ))}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-safe">
        {loading && !data ? (
          <div className="space-y-2 py-1">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
          </div>
        ) : next.length === 0 ? (
          <p className="py-3 text-small text-muted">
            Nothing more is scheduled from here today.
          </p>
        ) : (
          <ul>
            {/* Collapsed, the sheet has room for one row; it is the one that matters. */}
            {next.slice(0, open ? next.length : 1).map((departure) => (
              <li key={departure.id}>
                <Row departure={departure} now={now} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function Row({ departure, now }: { departure: Departure; now: number }) {
  const delayMin = departure.delaySeconds != null ? Math.round(departure.delaySeconds / 60) : 0;
  const late = !departure.cancelled && delayMin >= 1;
  const when = departure.estimatedTime ?? departure.scheduledTime;
  const href = departure.tripId
    ? `/trips/${encodeURIComponent(departure.tripId)}`
    : `/stations/${encodeURIComponent(departure.stopId)}`;

  return (
    <Link
      href={href}
      className="flex min-h-[3.25rem] items-center gap-3 border-t py-2 transition-colors first:border-t-0 hairline hover:bg-[var(--bg-sunken)]"
    >
      {/* The line's own colour, as a bar rather than a dot: at this size a dot
          beside bold text reads as a bullet point, not as a route. */}
      <span
        aria-hidden
        className="h-7 w-1 shrink-0 rounded-full"
        style={{ background: departure.routeColor ?? 'var(--accent)' }}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-semibold">
          {tidy(departure.destination ?? departure.routeName ?? 'Service')}
        </span>
        <span className="block truncate text-tiny text-muted">
          {[departure.serviceCode ?? departure.routeCode, departure.tripNumber, departure.platform]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <span className="shrink-0 text-right">
        {/*
          The countdown is the biggest thing on the row because it is the only
          number anyone reads standing on a platform. The clock time sits
          under it for the one person who is planning rather than running.
        */}
        <span className="tabular block text-body leading-none font-bold">
          {departure.cancelled ? '—' : <Roll value={formatCountdown(when, now)} />}
        </span>
        <span
          className={`block text-mini ${
            departure.cancelled ? 'text-[var(--color-bad-500)]' : late ? 'text-warn-500' : 'text-faint'
          }`}
        >
          {departure.cancelled
            ? 'Cancelled'
            : late
              ? `${delayMin} min late`
              : formatClock(departure.scheduledTime)}
        </span>
      </span>
    </Link>
  );
}

const tidy = (name: string) => name.replace(/\s+GO(\s+Bus)?$/i, '');
