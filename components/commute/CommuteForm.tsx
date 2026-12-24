'use client';

import clsx from 'clsx';
import { useEffect, useMemo, useState } from 'react';
import { StopPicker } from '@/components/plan/TripPlanner';
import { RouteBadge, Segmented, Skeleton } from '@/components/ui/primitives';
import { type Commute, newCommuteId, saveCommute } from '@/lib/client/commutes';
import { useTransit } from '@/lib/client/useTransit';
import { LEADS, MOVED_MINUTES, describeDays, servicesFor, shortName, wallClock } from '@/lib/transit/commuteRules';
import { formatClock } from '@/lib/transit/time';
import type { Journey, TransitStop } from '@/lib/transit/types';

const DAYS = [
  { value: 1, short: 'M', name: 'Monday' },
  { value: 2, short: 'T', name: 'Tuesday' },
  { value: 3, short: 'W', name: 'Wednesday' },
  { value: 4, short: 'T', name: 'Thursday' },
  { value: 5, short: 'F', name: 'Friday' },
  { value: 6, short: 'S', name: 'Saturday' },
  { value: 0, short: 'S', name: 'Sunday' },
];

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export interface CommuteDraft {
  from?: string;
  to?: string;
  time?: string;
}

export function CommuteForm({
  stops,
  editing,
  draft,
  onDone,
  onCancel,
}: {
  stops: TransitStop[];
  editing?: Commute;
  draft?: CommuteDraft;
  onDone: (saved: Commute, problem: string | null) => void;
  onCancel?: () => void;
}) {
  const find = (id?: string) => stops.find((s) => s.id === id) ?? null;
  const [from, setFrom] = useState(() => find(editing?.from ?? draft?.from));
  const [to, setTo] = useState(() => find(editing?.to ?? draft?.to));
  const [days, setDays] = useState(editing?.days ?? [1, 2, 3, 4, 5]);
  const [around, setAround] = useState(editing?.time ?? draft?.time ?? '08:00');
  const [lead, setLead] = useState(editing?.lead ?? 30);
  const [alerts, setAlerts] = useState(editing?.alerts ?? true);
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const askable = from && to && from.id !== to.id && days.length > 0 && around;
  const { data, loading, error } = useTransit<{ date: string; journeys: Journey[] } | null>(
    askable
      ? `/api/transit/commute/options?from=${encodeURIComponent(from.id)}&to=${encodeURIComponent(to.id)}&days=${[...days].sort().join('')}&time=${around}`
      : null,
  );

  // Two ways of making the same departure are one row each only if they arrive
  // at different times; the rider is choosing a train, not a connection.
  const options = useMemo(() => {
    const seen = new Set<string>();
    return (data?.journeys ?? []).filter((j) => {
      const key = `${j.departureTime}|${j.arrivalTime}`;
      return seen.has(key) ? false : Boolean(seen.add(key));
    });
  }, [data]);

  // Coming from a trip in the planner or an existing commute, the time is
  // already known: pick that one, or the few-minutes-different one it is on an
  // ordinary day.
  const wanted = editing?.time ?? draft?.time;
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (touched || !wanted) return;
    const off = (j: Journey) => Math.abs(minutesOf(wallClock(j.departureTime)) - minutesOf(wanted));
    const best = [...options].sort((a, b) => off(a) - off(b))[0];
    setChosen(best && off(best) <= MOVED_MINUTES ? best.id : null);
  }, [options, wanted, touched]);

  const pick = options.find((j) => j.id === chosen);
  const mixed = days.some((d) => d === 0 || d === 6) && days.some((d) => d > 0 && d < 6);

  const save = async () => {
    if (!pick || !from || !to) return;
    const commute: Commute = {
      id: editing?.id ?? newCommuteId(),
      from: from.id,
      fromName: from.name,
      to: to.id,
      toName: to.name,
      days,
      time: wallClock(pick.departureTime),
      lead,
      services: servicesFor(pick),
      alerts,
      held: editing?.held,
    };
    setSaving(true);
    onDone(commute, await saveCommute(commute));
  };

  const changed = (fn: () => void) => () => {
    setTouched(true);
    setChosen(null);
    fn();
  };

  return (
    <div className="space-y-6">
      <fieldset>
        <legend className="pb-2 section-title">Your trip</legend>
        <div className="rounded-2xl border bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] hairline">
          <StopPicker label="From" edge="top" dot="from" stops={stops} loading={false} value={from}
            onChange={(s) => changed(() => setFrom(s))()} exclude={to?.id} />
          <div className="mx-4 ml-12 h-px bg-[var(--border)]" aria-hidden />
          <StopPicker label="To" edge="bottom" dot="to" stops={stops} loading={false} value={to}
            onChange={(s) => changed(() => setTo(s))()} exclude={from?.id} />
        </div>
      </fieldset>

      <fieldset>
        <legend className="pb-2 section-title">Days</legend>
        <div className="grid grid-cols-7 gap-1.5">
          {DAYS.map((day) => {
            const on = days.includes(day.value);
            return (
              <button
                key={day.value}
                type="button"
                aria-pressed={on}
                aria-label={day.name}
                onClick={() => setDays(on ? days.filter((d) => d !== day.value) : [...days, day.value])}
                className={clsx(
                  'grid min-h-11 place-items-center rounded-xl text-ui font-bold transition-colors',
                  on
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)] ring-1 ring-[var(--border-strong)] ring-inset',
                )}
              >
                {day.short}
              </button>
            );
          })}
        </div>
        {days.length === 0 ? <p className="mt-2 text-small text-muted">Pick at least one day.</p> : null}
        {mixed ? (
          <p className="mt-2 text-small text-muted">
            Weekend times are often different. Saving weekdays and weekends as two commutes works better.
          </p>
        ) : null}
      </fieldset>

      <fieldset>
        <legend className="pb-2 section-title">Which one do you take?</legend>
        <label className="flex min-h-12 items-center justify-between gap-3 rounded-2xl border bg-[var(--bg-elevated)] px-4 hairline">
          <span className="text-ui text-muted">Leaving around</span>
          <input
            type="time"
            value={around}
            onChange={(e) => changed(() => setAround(e.target.value))()}
            className="bg-transparent text-right text-field font-semibold outline-none"
          />
        </label>

        <div className="mt-2">
          {!askable ? (
            <p className="px-1 text-small text-muted">Choose both stations to see what runs.</p>
          ) : loading && !data ? (
            <div className="space-y-1.5">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-14 rounded-2xl" />
              ))}
            </div>
          ) : error && !data ? (
            <p className="px-1 text-small text-muted">Could not load the timetable. Check your connection.</p>
          ) : options.length === 0 ? (
            <p className="px-1 text-small text-muted">
              Nothing runs from {shortName(from.name)} to {shortName(to.name)} around then. Try another time.
            </p>
          ) : (
            <>
              <div role="radiogroup" aria-label="Departures" className="overflow-hidden rounded-2xl border bg-[var(--bg-elevated)] hairline">
                {options.map((j) => (
                  <Option
                    key={j.id}
                    journey={j}
                    selected={j.id === chosen}
                    onSelect={() => {
                      setTouched(true);
                      setChosen(j.id);
                    }}
                  />
                ))}
              </div>
              <p className="mt-2 px-1 text-tiny text-faint">
                Times on an ordinary day. On holidays you will be told what runs instead.
              </p>
            </>
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend className="pb-2 section-title">Message before you leave</legend>
        <div className="rounded-2xl border bg-[var(--bg-elevated)] p-4 hairline">
          <label className="flex min-h-11 items-center justify-between gap-3">
            <span className="text-ui font-semibold">Tell me how it is running</span>
            <input
              type="checkbox"
              role="switch"
              checked={alerts}
              onChange={(e) => setAlerts(e.target.checked)}
              className="size-6 accent-[var(--accent)]"
            />
          </label>
          {alerts ? (
            <>
              <Segmented
                className="mt-2 flex w-full"
                optionClassName="flex-1 justify-center px-0"
                ariaLabel="How long before it leaves"
                value={String(lead)}
                onChange={(v) => setLead(Number(v))}
                options={LEADS.map((n) => ({ value: String(n), label: n === 60 ? '1 hour' : `${n} min` }))}
              />
              <p className="mt-2.5 text-small text-muted">
                {pick
                  ? `Around ${formatClock(new Date(Date.parse(pick.departureTime) - lead * 60_000).toISOString())}, ${describeDays(days)}. `
                  : 'Before it leaves. '}
                You only hear again if something changes.
              </p>
            </>
          ) : null}
        </div>
      </fieldset>

      <div className="flex gap-2">
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="min-h-12 flex-1 rounded-2xl border text-ui font-semibold text-[var(--fg-muted)] hairline"
          >
            Cancel
          </button>
        ) : null}
        <button
          type="button"
          onClick={save}
          disabled={!pick || saving || days.length === 0}
          className="min-h-12 flex-[2] rounded-2xl text-ui font-bold transition-opacity disabled:opacity-45"
          style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          {saving ? 'Saving…' : pick ? 'Save commute' : 'Choose a departure'}
        </button>
      </div>
    </div>
  );
}

function Option({ journey, selected, onSelect }: { journey: Journey; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={clsx(
        'flex min-h-14 w-full items-center gap-3 border-b px-4 py-2.5 text-left transition-colors hairline last:border-b-0',
        selected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]',
      )}
    >
      <span
        aria-hidden
        className={clsx(
          'grid size-5 shrink-0 place-items-center rounded-full border-2',
          selected ? 'border-[var(--accent-ink)]' : 'border-[var(--border-strong)]',
        )}
      >
        {selected ? <span className="size-2.5 rounded-full bg-[var(--accent-ink)]" /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="tabular block text-[17px] leading-tight font-semibold">{formatClock(journey.departureTime)}</span>
        <span className="tabular block text-small text-muted">
          in at {formatClock(journey.arrivalTime)}
          {journey.transfers ? ` · ${journey.transfers} change${journey.transfers > 1 ? 's' : ''}` : ''}
        </span>
      </span>
      <span className="flex shrink-0 gap-1">
        {journey.legs.map((leg) => (
          <RouteBadge
            key={leg.id}
            code={leg.serviceCode ?? leg.routeCode}
            color={leg.routeColor}
            type={leg.vehicleType}
          />
        ))}
      </span>
    </button>
  );
}
