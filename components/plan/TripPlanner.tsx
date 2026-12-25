'use client';

import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { JourneyCard } from './JourneyCard';
import { FareCard } from '@/components/fares/FareCard';
import { LiveIndicator } from '@/components/ui/LiveIndicator';
import { EmptyState, ModeIcon, Skeleton } from '@/components/ui/primitives';
import { useActiveTrip } from '@/lib/client/activeTrip';
import { useTransit } from '@/lib/client/useTransit';
import { wallClock } from '@/lib/transit/commuteRules';
import type { Journey, TransitStop } from '@/lib/transit/types';

const RECENT_KEY = 'gotracker:recent-journeys:v1';

interface RecentJourney {
  from: string;
  fromName: string;
  to: string;
  toName: string;
}

/**
 * State for a from → to search. Direct services lead; when none exist, one-change
 * itineraries are built from the published timetable and always labelled as a
 * change so the rider can judge it. Shared by the home screen and /plan.
 */
export function useTripPlanner(stops: TransitStop[]) {
  const [from, setFrom] = useState<TransitStop | null>(null);
  const [to, setTo] = useState<TransitStop | null>(null);
  const [recent, setRecent] = useState<RecentJourney[]>([]);
  /**
   * When to travel, as a Toronto wall-clock string ("2026-09-27T09:30"), or
   * null for "now". Sent as typed rather than as an instant, so the journey is
   * the one the rider meant whatever their device's clock says.
   */
  const [at, setAt] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      setRecent(raw ? JSON.parse(raw) : []);
    } catch {
      setRecent([]);
    }
  }, []);

  useEffect(() => {
    if (!from || !to) return;
    const entry: RecentJourney = { from: from.id, fromName: from.name, to: to.id, toName: to.name };
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      const list: RecentJourney[] = raw ? JSON.parse(raw) : [];
      const next = [entry, ...list.filter((r) => !(r.from === entry.from && r.to === entry.to))].slice(0, 4);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      setRecent(next);
    } catch {
      // Storage unavailable: the journey still works, it just isn't remembered.
    }
  }, [from, to]);

  const ready = Boolean(from && to && from.id !== to.id);
  const result = useTransit<Journey[]>(
    ready
      ? `/api/transit/journeys?from=${from!.id}&to=${to!.id}&limit=8${at ? `&at=${encodeURIComponent(at)}` : ''}`
      : null,
    // A future timetable does not change; only the live board needs polling.
    { intervalMs: at ? 0 : 60_000 },
  );

  return {
    from,
    to,
    setFrom,
    setTo,
    swap: () => {
      setFrom(to);
      setTo(from);
    },
    ready,
    at,
    setAt,
    recent,
    pick: (journey: RecentJourney) => {
      setFrom(stops.find((s) => s.id === journey.from) ?? null);
      setTo(stops.find((s) => s.id === journey.to) ?? null);
    },
    ...result,
  };
}

export type TripPlannerState = ReturnType<typeof useTripPlanner>;

/** The From / To fields, with swap and recent searches. */
export function PlannerForm({
  planner,
  stops,
  loadingStops = false,
}: {
  planner: TripPlannerState;
  stops: TransitStop[];
  loadingStops?: boolean;
}) {
  const { from, to, setFrom, setTo, swap, ready, at, setAt, recent, pick } = planner;
  const [problem, setProblem] = useState<string | null>(null);
  const resultsAnchor = 'planner-results';

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!from && !to) {
      setProblem('Choose where you are starting from and where you are going.');
      return;
    }
    if (!from) {
      setProblem('Choose where you are starting from.');
      return;
    }
    if (!to) {
      setProblem('Choose where you are going.');
      return;
    }
    if (from.id === to.id) {
      setProblem('Those are the same stop. Pick a different destination.');
      return;
    }
    setProblem(null);
    document.getElementById(resultsAnchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <form onSubmit={submit} noValidate>
      <div className="relative">
        <div className="overflow-visible rounded-2xl border bg-[var(--bg-elevated)] text-[var(--fg)] shadow-[var(--shadow-card)] hairline">
          <StopPicker
            label="From"
            edge="top"
            dot="from"
            stops={stops}
            loading={loadingStops}
            value={from}
            onChange={setFrom}
            exclude={to?.id}
          />
          {/* The rail joining the two markers, so the pair reads as one journey
              rather than two fields that happen to sit above each other. It
              starts where the origin's hollow ring ends and finishes at the
              destination's dot. */}
          <span
            aria-hidden
            className="pointer-events-none absolute top-[38px] left-[26px] h-[36px] w-0.5 rounded-full bg-[var(--border-strong)]"
          />
          <div className="mx-4 ml-12 h-px bg-[var(--border)]" aria-hidden />
          <StopPicker
            label="To"
            edge="bottom"
            dot="to"
            stops={stops}
            loading={loadingStops}
            value={to}
            onChange={setTo}
            exclude={from?.id}
          />
        </div>
        <button
          type="button"
          onClick={swap}
          disabled={!from && !to}
          aria-label="Swap origin and destination"
          className="absolute top-1/2 right-2 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-full border text-[var(--fg-muted)] shadow-sm hairline bg-[var(--bg-elevated)] transition-transform active:rotate-180 disabled:opacity-40"
        >
          <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
            <path
              d="M7 4v14m0 0-3-3m3 3 3-3M17 20V6m0 0-3 3m3-3 3 3"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>

      <WhenPicker value={at} onChange={setAt} />

      <button
        type="submit"
        className="mt-2.5 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl text-ui font-bold shadow-sm transition-colors"
        style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
      >
        <SearchGlyph />
        {ready ? 'Show journeys' : 'Search'}
      </button>

      {problem ? (
        <p
          role="alert"
          className="mt-2 flex items-start gap-2 rounded-xl px-3 py-2 text-small"
          style={{ background: 'var(--status-delayed-bg)', color: 'var(--status-delayed-fg)' }}
        >
          <span aria-hidden className="mt-px font-bold">!</span>
          {problem}
        </p>
      ) : null}

      {!ready && recent.length > 0 ? (
        <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto pb-0.5">
          {recent.map((journey) => (
            <button
              key={`${journey.from}-${journey.to}`}
              type="button"
              onClick={() => pick(journey)}
              className="shrink-0 rounded-full bg-[var(--bg-elevated)]/75 px-3 py-1.5 text-tiny font-semibold whitespace-nowrap text-[var(--fg)] shadow-sm ring-1 ring-black/10 backdrop-blur"
            >
              {journey.fromName.replace(/\s+GO$/i, '')} → {journey.toName.replace(/\s+GO$/i, '')}
            </button>
          ))}
        </div>
      ) : null}
    </form>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" aria-hidden>
      <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="2" />
      <path d="m16 16 4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** Journey cards for the chosen pair. Renders nothing until both ends are set. */
export function PlannerResults({ planner }: { planner: TripPlannerState }) {
  const { from, to, ready, at, data, meta, error, loading, freshness } = planner;
  const { trip: active, start } = useActiveTrip();
  // The anchor the planner's button scrolls to, present whether or not there
  // are results yet.
  if (!ready) return <div id="planner-results" />;

  return (
    <section id="planner-results" className="mt-5" aria-label="Journeys">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className=" section-title">
          {from!.name.replace(/\s+GO$/i, '')} → {to!.name.replace(/\s+GO$/i, '')}
        </h2>
        {at ? (
          <span className="shrink-0 text-tiny font-semibold text-muted">{describeWhen(at)}</span>
        ) : (
          <LiveIndicator freshness={freshness} updatedAt={meta?.updatedAt ?? null} compact />
        )}
      </div>

      {loading && !data ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-[132px] rounded-2xl" />
          ))}
        </div>
      ) : null}

      {error && !data ? <EmptyState title="Could not plan that trip" body={error} /> : null}

      {data?.length === 0 ? (
        <EmptyState
          title="Nothing connects these stops"
          body={`No GO service runs from ${from!.name} to ${to!.name} in the next few hours, direct or with up to three changes. Try a different day or time.`}
        />
      ) : null}

      {meta?.degraded ? (
        <p className="mb-2 rounded-xl bg-[var(--bg-sunken)] px-3 py-2 text-tiny text-muted">
          {meta.degraded}
        </p>
      ) : null}

      {data?.length ? (
        <FareCard from={from!.id} to={to!.id} when={data[0].departureTime} className="mb-3" />
      ) : null}

      <ul className="space-y-2">
        {data?.map((journey, index) => (
          <li
            key={journey.id}
            className="animate-rise"
            style={{ animationDelay: `${Math.min(index, 6) * 20}ms` }}
          >
            <JourneyCard journey={journey} tone={index % 2 === 0 ? 'a' : 'b'} />
            <div className="mt-1.5 flex gap-1.5">
              <button
                type="button"
                onClick={() => void start(journey, to!.id, to!.name)}
                className="flex min-h-11 flex-[3] items-center justify-center gap-2 rounded-xl border text-small font-bold transition-colors hairline bg-[var(--bg-elevated)] hover:bg-[var(--bg-sunken)]"
              >
                {active?.id === journey.id ? (
                  <span className="text-[var(--accent-ink)]">Following this trip</span>
                ) : (
                  <>Start this trip</>
                )}
              </button>
              <Link
                href={`/commute?from=${encodeURIComponent(from!.id)}&to=${encodeURIComponent(to!.id)}&time=${wallClock(journey.departureTime)}`}
                className="flex min-h-11 flex-[2] items-center justify-center rounded-xl border text-small font-semibold text-[var(--accent-ink)] transition-colors hairline bg-[var(--bg-elevated)] hover:bg-[var(--bg-sunken)]"
              >
                My usual trip
              </Link>
            </div>
          </li>
        ))}
      </ul>

      {data?.some((j) => j.transfers > 0) ? (
        <p className="mt-3 text-tiny leading-relaxed text-faint">
          Change times come from the published timetable. If the first leg runs late the
          connection may not hold. Check the live status of each leg before relying on it.
        </p>
      ) : null}
    </section>
  );
}

/** Type-ahead stop picker over the full stop list. */
export function StopPicker({
  label,
  dot,
  edge,
  stops,
  loading,
  value,
  onChange,
  exclude,
}: {
  label: string;
  dot: 'from' | 'to';
  edge: 'top' | 'bottom';
  stops: TransitStop[];
  loading: boolean;
  value: TransitStop | null;
  onChange: (stop: TransitStop | null) => void;
  exclude?: string;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    // Stations first, so "Burlington" finds the station before its bus stops.
    return stops
      .filter((s) => s.id !== exclude && s.name.toLowerCase().includes(q))
      .sort((a, b) => Number(b.modes.includes('train')) - Number(a.modes.includes('train')))
      .slice(0, 8);
  }, [stops, query, exclude]);

  // A new query means a new list; the highlight cannot stay on the third row
  // of a list that no longer has three rows.
  useEffect(() => {
    setActive(0);
  }, [query]);

  const showing = open && query.trim().length > 0;

  const choose = (stop: TransitStop) => {
    onChange(stop);
    setQuery('');
    setOpen(false);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!showing || matches.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = (active + step + matches.length) % matches.length;
      setActive(next);
      listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(matches[active] ?? matches[0]);
    }
  };

  return (
    <div className="relative">
      {/*
        The focus ring belongs to the row, not to the bare input inside it.
        The input used to take the app-wide 2px outline, which drew a rounded
        rectangle floating in the middle of the card with the journey dot
        marooned outside it — a box pasted onto a field rather than a field
        waking up. The row now lights up as one piece, following the card's
        own corners, and the input hands its outline over: see
        .focus-ring-host in globals.css.
      */}
      <label
        className={clsx(
          'focus-ring-host flex min-h-14 items-center gap-3 px-4 transition-colors',
          'focus-within:bg-[var(--bg-sunken)] focus-within:ring-2 focus-within:ring-[var(--focus-ring)] focus-within:ring-inset',
          edge === 'top' ? 'rounded-t-[15px]' : 'rounded-b-[15px]',
        )}
      >
        <span aria-hidden className="grid w-3 place-items-center">
          {dot === 'from' ? (
            <span className="size-3 rounded-full border-[3px] border-[var(--accent-ink)] bg-transparent" />
          ) : (
            <span className="size-3 rounded-full bg-[var(--accent-ink)] ring-[3px] ring-[var(--accent)]/35" />
          )}
        </span>
        <span className="sr-only">{label}</span>
        <input
          value={value ? value.name : query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            if (value) onChange(null);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
          placeholder={
            loading
              ? 'Loading stations…'
              : label === 'From'
                ? 'From: station or stop'
                : 'To: station or stop'
          }
          aria-label={`${label} stop`}
          role="combobox"
          aria-expanded={showing}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showing && matches.length ? `${listId}-${active}` : undefined}
          className="min-w-0 flex-1 bg-transparent py-3 pr-12 text-field font-semibold outline-none placeholder:font-medium placeholder:text-[var(--fg-faint)]"
        />
      </label>

      {/*
        The suggestions are a layer over the card, so they are built like one:
        a raised surface, an edge stronger than a card hairline, and a shadow
        deep enough to say the thing underneath is still there. The old panel
        was card-coloured on a card, which in the light theme was white on
        white — it read as the form rearranging itself rather than as a list
        to choose from.
      */}
      {showing ? (
        <ul
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute inset-x-0 top-full z-30 mt-2 max-h-72 overflow-y-auto rounded-2xl border p-1.5 text-[var(--fg)] shadow-[0_18px_44px_-14px_rgb(0_0_0/0.45)]"
          style={{
            background: 'var(--bg-raised, var(--bg-elevated))',
            borderColor: 'var(--border-strong)',
          }}
        >
          {matches.map((stop, i) => (
            <li key={stop.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(stop)}
                className={clsx(
                  'flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 text-left transition-colors',
                  i === active && 'bg-[var(--bg-hover,var(--bg-sunken))]',
                )}
              >
                <span className="flex gap-1 text-[var(--fg-muted)]">
                  {(stop.modes.length ? stop.modes : (['unknown'] as const)).map((m) => (
                    <ModeIcon key={m} type={m} className="size-4" />
                  ))}
                </span>
                <span className="min-w-0 flex-1 truncate text-ui">
                  <Highlight text={stop.name} query={query} />
                </span>
                <span className="shrink-0 text-mini font-medium text-faint">
                  {describeStop(stop)}
                </span>
              </button>
            </li>
          ))}

          {/* Silence is the one answer a search must not give. */}
          {matches.length === 0 ? (
            <li className="px-3 py-3 text-small text-muted">
              {loading ? 'Still loading stations…' : `No GO stop matches “${query.trim()}”.`}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/** What the rider typed, picked out of the name it matched. */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-bold text-[var(--accent-ink)]">
        {text.slice(at, at + q.length)}
      </mark>
      {text.slice(at + q.length)}
    </>
  );
}

/** "Burlington GO" and "Burlington GO Bus" are not the same place to wait. */
function describeStop(stop: TransitStop): string {
  const train = stop.modes.includes('train');
  const bus = stop.modes.includes('bus');
  if (train && bus) return 'Train & bus';
  if (train) return 'Station';
  if (bus) return 'Bus stop';
  return 'Stop';
}

/** "2026-09-27T09:30" as a rider would say it. */
function describeWhen(value: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!parts) return value;
  const [, y, m, d, hh, mm] = parts;
  // Built as a local date purely for formatting the day and month name.
  const date = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm));
  const day = date.toLocaleDateString('en-CA', { weekday: 'short', day: 'numeric', month: 'short' });
  const time = date.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

/** "2026-10-04" as a rider would say the day. */
function describeDay(value: string): string {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-CA', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

/** Today in Toronto, as the value a date input expects. */
function torontoToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '01';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** "20260927" -> "2026-09-27". */
const toInputDate = (key: string) => `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`;

/**
 * Leave now, or pick a day and time. The timetable is bundled at build time and
 * covers a fixed run of days, so the picker offers exactly those and no more.
 */
function WhenPicker({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const { data: calendar } = useTransit<{ dates: string[] }>('/api/transit/calendar');

  const today = torontoToday();
  const dates = calendar?.dates ?? [];
  const min = dates.length ? toInputDate(dates[0]) : today;
  const max = dates.length ? toInputDate(dates[dates.length - 1]) : undefined;

  const date = value ? value.slice(0, 10) : today;
  const time = value ? value.slice(11, 16) : '09:00';

  const set = (nextDate: string, nextTime: string) => {
    if (!nextDate || !nextTime) return;
    onChange(`${nextDate}T${nextTime}`);
  };

  return (
    <div className="mt-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            onChange(null);
            setOpen(false);
          }}
          aria-pressed={!value}
          className="flex min-h-11 items-center gap-1.5 rounded-full px-4 text-tiny font-bold shadow-sm transition-colors"
          style={
            value
              ? {
                  background: 'color-mix(in srgb, var(--accent) 10%, var(--bg-elevated))',
                  color: 'var(--fg-muted)',
                }
              : { background: 'var(--accent)', color: 'var(--accent-fg)' }
          }
        >
          <BoltGlyph />
          Leave now
        </button>

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-h-11 items-center gap-1.5 rounded-full px-4 text-tiny font-bold shadow-sm transition-colors"
          style={
            value
              ? { background: 'var(--accent)', color: 'var(--accent-fg)' }
              : {
                  background: 'color-mix(in srgb, var(--accent) 10%, var(--bg-elevated))',
                  color: 'var(--fg-muted)',
                }
          }
        >
          <CalendarGlyph />
          {value ? describeWhen(value) : 'Pick a day'}
        </button>
      </div>

      {open ? (
        <>
          {/*
            Two rows, label left and value right, the way a phone's own settings
            read. Boxed fields were the problem: stacked they became a pair of
            heavy white slabs four hundred pixels tall, and side by side a
            native date picker refuses to shrink and shoves its neighbour off
            the panel. With no box there is nothing to overflow — the value
            simply sits at the end of its own row.
          */}
          <div
            className="mt-2 overflow-hidden rounded-2xl border"
            style={{
              background: 'color-mix(in srgb, var(--accent) 7%, var(--bg-elevated))',
              borderColor: 'color-mix(in srgb, var(--accent) 22%, transparent)',
            }}
          >
            <label className="flex min-h-12 items-center justify-between gap-3 px-3.5">
              <span className="shrink-0 text-small font-semibold text-muted">Day</span>
              <input
                type="date"
                value={date}
                min={min}
                max={max}
                onChange={(e) => set(e.target.value, time)}
                className="min-w-0 bg-transparent text-right text-field font-semibold outline-none"
              />
            </label>

            <span
              aria-hidden
              className="block h-px"
              style={{ background: 'color-mix(in srgb, var(--accent) 18%, transparent)' }}
            />

            <label className="flex min-h-12 items-center justify-between gap-3 px-3.5">
              <span className="shrink-0 text-small font-semibold text-muted">Time</span>
              <input
                type="time"
                value={time}
                onChange={(e) => set(date, e.target.value)}
                className="min-w-0 bg-transparent text-right text-field font-semibold outline-none"
              />
            </label>
          </div>

          {max ? (
            <p className="mt-1.5 px-1 text-mini text-faint">
              Timetable loaded through {describeDay(max)}.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function BoltGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5 shrink-0" fill="none" aria-hidden>
      <path
        d="M13 2 4.5 13.5H11l-1 8.5 8.5-11.5H12l1-8.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

function CalendarGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5" fill="none" aria-hidden>
      <rect x="3.5" y="5" width="17" height="15.5" rx="3" stroke="currentColor" strokeWidth="1.9" />
      <path d="M3.5 9.5h17M8 3.5v3M16 3.5v3" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}
