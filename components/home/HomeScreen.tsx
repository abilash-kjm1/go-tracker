'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { SearchIcon, SearchOverlay } from '@/components/search/SearchOverlay';
import { PlannerForm, PlannerResults, useTripPlanner } from '@/components/plan/TripPlanner';
import { StationSummaryCard } from '@/components/stations/StationSummaryCard';
import { LiveIndicator } from '@/components/ui/LiveIndicator';
import { ModeIcon, Skeleton, VehicleWord, badgeColors, vehicleWord } from '@/components/ui/primitives';
import { useFavorites, useRecentStops } from '@/lib/client/favorites';
import { useNearbyStops } from '@/lib/client/useNearby';
import { useTransit } from '@/lib/client/useTransit';
import { greeting } from '@/lib/transit/time';
import type { LiveVehicle, TransitAlert, TransitRoute, TransitStop } from '@/lib/transit/types';

export function HomeScreen({ featured = [] }: { featured?: TransitStop[] }) {
  const [searchOpen, setSearchOpen] = useState(false);
  const { favorites, ready } = useFavorites();
  const recent = useRecentStops();
  const nearby = useNearbyStops();

  const { data: vehicles, meta, freshness } = useTransit<LiveVehicle[]>(
    '/api/transit/vehicles/live',
    { intervalMs: 20_000 },
  );
  const { data: alerts } = useTransit<TransitAlert[]>('/api/transit/alerts', { intervalMs: 60_000 });

  const { data: routes } = useTransit<TransitRoute[]>('/api/transit/routes?type=train');

  // Every stop, for the planner's type-ahead. Fetched here (and CDN-cached) rather
  // than baked into the page, so the home screen stays light.
  const { data: allStops, loading: stopsLoading } = useTransit<TransitStop[]>(
    '/api/transit/stations?limit=1000',
  );
  const planner = useTripPlanner(allStops ?? []);

  const trains = vehicles?.filter((v) => v.vehicleType === 'train').length ?? 0;
  const buses = vehicles?.filter((v) => v.vehicleType === 'bus').length ?? 0;

  // Which lines have trains out right now, and how many of those are running late.
  const lines = useMemo(() => {
    const byRoute = new Map<string, { route: TransitRoute; count: number; late: number }>();
    for (const v of vehicles ?? []) {
      if (v.vehicleType !== 'train' || !v.routeId) continue;
      const route = routes?.find((r) => r.id === v.routeId);
      if (!route) continue;
      const entry = byRoute.get(route.id) ?? { route, count: 0, late: 0 };
      entry.count += 1;
      if ((v.delaySeconds ?? 0) >= 120) entry.late += 1;
      byRoute.set(route.id, entry);
    }
    return [...byRoute.values()].sort((a, b) => b.count - a.count);
  }, [vehicles, routes]);
  const lateTotal = lines.reduce((sum, l) => sum + l.late, 0);

  // What the live card is showing underneath: nothing, all trains, late trains,
  // the list of lines, or one line's trains. Tapping the same thing again closes it.
  const [liveView, setLiveView] = useState<LiveView | null>(null);
  const toggleView = (next: LiveView) =>
    setLiveView((current) => (sameView(current, next) ? null : next));

  const trainList = useMemo(() => {
    const trainsOnly = (vehicles ?? []).filter((v) => v.vehicleType === 'train');
    const routeOf = (id?: string) => routes?.find((r) => r.id === id);
    const rows = trainsOnly.map((v) => ({ v, route: routeOf(v.routeId) }));
    if (!liveView) return [];
    if (liveView.kind === 'late') {
      return rows
        .filter((r) => (r.v.delaySeconds ?? 0) >= 120)
        .sort((a, b) => (b.v.delaySeconds ?? 0) - (a.v.delaySeconds ?? 0));
    }
    if (liveView.kind === 'line') return rows.filter((r) => r.v.routeId === liveView.routeId);
    return rows.sort((a, b) => (a.route?.name ?? '').localeCompare(b.route?.name ?? ''));
  }, [vehicles, routes, liveView]);
  const favoriteStops = favorites.filter((f) => f.kind === 'stop');

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-safe">
      {/*
        Content first. The planner is the reason the app is open, so it sits at
        the top at full strength; everything else is quieter and in the order a
        rider needs it. No poster, no mascot, no second copy of the same numbers.
      */}
      {/* The hanging signal owns the top-right corner, so the title keeps clear
          of it and search moved below, where it can line up with everything
          else. A 44px button squeezed in beside the lamp could only ever sit
          68px short of the right edge every other card reaches. */}
      <header className="pr-dangle clear-dangle flex flex-col justify-center pt-6 pb-4">
        <p className="text-tiny font-medium text-muted">{greeting()}</p>
        <h1 className="mt-0.5 text-[26px] leading-none font-bold tracking-tight">Where to?</h1>
      </header>

      <PlannerForm planner={planner} stops={allStops ?? []} loadingStops={stopsLoading && !allStops} />
      <PlannerResults planner={planner} />

      {alerts && alerts.length > 0 ? (
        <Link
          href="/alerts"
          className="mt-4 flex min-h-11 items-center gap-2.5 rounded-2xl px-3.5 py-2.5 text-small font-semibold"
          style={{ background: 'var(--tile-amber-bg)', color: 'var(--tile-amber-fg)' }}
        >
          <span aria-hidden>⚠</span>
          <span className="min-w-0 flex-1 truncate">
            {alerts.length === 1
              ? `${alerts[0].title} — ${alerts[0].body}`
              : `${alerts.length} services are reporting delays`}
          </span>
          <span aria-hidden className="shrink-0 opacity-70">
            ›
          </span>
        </Link>
      ) : null}

      <nav aria-label="Shortcuts" className="mt-4 grid grid-cols-4 gap-2">
        <Shortcut href="/map" label="Map" icon={<MapGlyph />} />
        <Shortcut href="/stations" label="Stations" icon={<StationGlyph />} />
        <Shortcut href="/routes" label="Lines" icon={<LinesGlyph />} />
        <Shortcut
          href="/alerts"
          label="Alerts"
          icon={<AlertGlyph />}
          badge={alerts && alerts.length > 0 ? alerts.length : undefined}
        />
      </nav>

      <button
        type="button"
        onClick={() => setSearchOpen(true)}
        className="mt-2 flex min-h-11 w-full items-center gap-2.5 rounded-2xl border px-3.5 text-small text-muted transition-colors hairline bg-[var(--bg-elevated)] hover:bg-[var(--bg-sunken)]"
      >
        <SearchIcon className="size-[18px] shrink-0 text-[var(--fg-faint)]" />
        Search stations, lines or buses
      </button>

      {/* Departures a rider actually has a stake in, before any network summary. */}
      {ready && favoriteStops.length > 0 ? (
        <Section title="Favourites">
          {favoriteStops.map((fav) => (
            <StationSummaryCard key={fav.id} stopId={fav.id} name={fav.name} starred />
          ))}
        </Section>
      ) : null}

      {nearby.status === 'granted' && nearby.stops.length > 0 ? (
        <Section title="Nearby">
          {nearby.stops.slice(0, 3).map((stop) => (
            <StationSummaryCard
              key={stop.id}
              stopId={stop.id}
              name={stop.name}
              distanceKm={stop.distanceKm}
            />
          ))}
        </Section>
      ) : null}

      {ready && favoriteStops.length === 0 && recent.length > 0 ? (
        <Section title="Recently viewed">
          {recent.slice(0, 3).map((stop) => (
            <StationSummaryCard key={stop.id} stopId={stop.id} name={stop.name} />
          ))}
        </Section>
      ) : null}

      {ready && favoriteStops.length === 0 && nearby.stops.length === 0 && featured.length > 0 ? (
        <Section title="Busiest today">
          {featured.slice(0, 3).map((stop) => (
            <StationSummaryCard key={stop.id} stopId={stop.id} name={stop.name} />
          ))}
        </Section>
      ) : null}

      {nearby.status === 'idle' && favoriteStops.length === 0 ? (
        <button
          type="button"
          onClick={nearby.request}
          className="mt-3 flex min-h-11 w-full items-center justify-center rounded-2xl border px-4 text-small font-semibold text-muted hairline"
        >
          Use my location to show the nearest stops
        </button>
      ) : null}

      {nearby.status === 'denied' ? (
        <p className="mt-3 text-tiny text-faint">
          Location is blocked, so nearby stops are unavailable.{' '}
          <Link href="/stations" className="font-medium text-[var(--accent-ink)]">
            Browse stations
          </Link>
          .
        </p>
      ) : null}

      {/* The network, as one quiet line that opens when asked. */}
      <section className="mt-6">
        <button
          type="button"
          onClick={() => toggleView({ kind: 'all' })}
          aria-expanded={Boolean(liveView)}
          className="flex w-full items-center gap-3 rounded-2xl border px-4 py-3 text-left transition-colors hairline bg-[var(--bg-elevated)] hover:bg-[var(--bg-sunken)]"
        >
          <span className="live-dot size-2 shrink-0 rounded-full bg-signal-500" aria-hidden />
          <span className="min-w-0 flex-1 text-small">
            {vehicles ? (
              <>
                <span className="tabular font-bold">{trains}</span> trains running
                {lateTotal > 0 ? (
                  <>
                    <span className="text-faint"> · </span>
                    <span className="font-bold" style={{ color: 'var(--color-warn-500)' }}>
                      {lateTotal} late
                    </span>
                  </>
                ) : (
                  <span className="text-muted"> · all on time</span>
                )}
                {buses > 0 ? <span className="text-muted"> · {buses} buses</span> : null}
              </>
            ) : (
              <span className="text-muted">Checking live services…</span>
            )}
          </span>
          <span aria-hidden className={`shrink-0 text-faint ${liveView ? 'rotate-180' : ''}`}>
            ▾
          </span>
        </button>

        {liveView ? (
          <div className="mt-2 rounded-2xl border px-4 py-3 hairline bg-[var(--bg-elevated)]">
            {lines.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                <FilterPill active={liveView.kind === 'all'} onClick={() => toggleView({ kind: 'all' })}>
                  All
                </FilterPill>
                {lateTotal > 0 ? (
                  <FilterPill
                    active={liveView.kind === 'late'}
                    onClick={() => toggleView({ kind: 'late' })}
                  >
                    Late ({lateTotal})
                  </FilterPill>
                ) : null}
                {lines.map(({ route, count, late }) => (
                  <button
                    key={route.id}
                    type="button"
                    aria-pressed={liveView.kind === 'line' && liveView.routeId === route.id}
                    onClick={() => toggleView({ kind: 'line', routeId: route.id })}
                    className="flex items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1 text-tiny font-semibold"
                    style={{
                      boxShadow:
                        liveView.kind === 'line' && liveView.routeId === route.id
                          ? `inset 0 0 0 2px ${route.color ?? '#565e51'}`
                          : 'inset 0 0 0 1px var(--border-strong)',
                    }}
                  >
                    <span
                      className="grid h-5 min-w-7 place-items-center rounded-full px-1.5 text-micro font-extrabold text-white"
                      style={badgeColors(route.color ?? '#565e51')}
                    >
                      {route.code}
                    </span>
                    <span className="tabular">{count}</span>
                    {late > 0 ? (
                      <span style={{ color: 'var(--color-warn-500)' }}>· {late}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}

            <LiveList
              view={liveView}
              trains={trainList}
              lines={lines}
              onPickLine={(routeId) => setLiveView({ kind: 'line', routeId })}
              onClose={() => setLiveView(null)}
              routeName={
                liveView.kind === 'line'
                  ? lines.find((l) => l.route.id === liveView.routeId)?.route.name
                  : undefined
              }
            />
          </div>
        ) : null}

        <Link
          href="/map"
          className="mt-2 flex min-h-11 items-center justify-center rounded-2xl border text-small font-semibold text-[var(--accent-ink)] hairline"
        >
          Open the live map
        </Link>
      </section>

      <p className="mt-8 pb-4 text-center text-mini leading-relaxed text-faint">
        Independent app. Not operated by or affiliated with Metrolinx or GO Transit.
      </p>

      <SearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}

function FilterPill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full px-3 py-1 text-tiny font-semibold ${
        active
          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
          : 'text-[var(--fg-muted)] ring-1 ring-[var(--border-strong)] ring-inset'
      }`}
    >
      {children}
    </button>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="px-1 pb-2 text-tiny font-bold tracking-[0.12em] text-faint uppercase">
        {title}
      </h2>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

type Hue = 'blue' | 'violet' | 'amber' | 'teal' | 'rose' | 'green';

function Shortcut({
  href,
  label,
  icon,
  badge,
}: {
  href: string;
  label: string;
  icon: React.ReactNode;
  badge?: number;
}) {
  return (
    <Link
      href={href}
      className="relative flex flex-col items-center gap-1 rounded-2xl border py-2.5 text-mini font-semibold text-[var(--fg-muted)] transition-colors hairline bg-[var(--bg-elevated)] hover:bg-[var(--bg-sunken)]"
    >
      <span className="grid size-5 place-items-center">{icon}</span>
      {label}
      {badge ? (
        <span
          className="tabular absolute top-1 right-2 grid h-[17px] min-w-[17px] place-items-center rounded-full px-1 text-micro font-extrabold"
          style={{ background: 'var(--count-bg)', color: 'var(--count-fg)' }}
        >
          {badge}
        </span>
      ) : null}
    </Link>
  );
}

const glyph = 'size-6';
function MapGlyph() {
  return (
    <svg viewBox="0 0 24 24" className={glyph} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6 9 4Z" />
      <path d="M9 4v14M15 6v14" />
    </svg>
  );
}
function StationGlyph() {
  return (
    <svg viewBox="0 0 24 24" className={glyph} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="3" width="14" height="14" rx="3.5" />
      <path d="M5 10h14M9 21l2-4M15 21l-2-4" />
      <circle cx="9" cy="13.5" r=".8" fill="currentColor" />
      <circle cx="15" cy="13.5" r=".8" fill="currentColor" />
    </svg>
  );
}
function LinesGlyph() {
  return (
    <svg viewBox="0 0 24 24" className={glyph} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 7h10a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h12" />
      <circle cx="4" cy="7" r="1.6" fill="currentColor" />
      <circle cx="20" cy="19" r="1.6" fill="currentColor" />
    </svg>
  );
}
function AlertGlyph() {
  return (
    <svg viewBox="0 0 24 24" className={glyph} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3.5 2.8 19.5h18.4L12 3.5Z" />
      <path d="M12 10v4.5" />
      <circle cx="12" cy="17" r=".9" fill="currentColor" />
    </svg>
  );
}

type LiveView =
  | { kind: 'all' }
  | { kind: 'late' }
  | { kind: 'lines' }
  | { kind: 'line'; routeId: string };

function sameView(a: LiveView | null, b: LiveView): boolean {
  if (!a || a.kind !== b.kind) return false;
  return a.kind !== 'line' || (b.kind === 'line' && a.routeId === b.routeId);
}

function StatButton({
  hue,
  label,
  value,
  active,
  onClick,
}: {
  hue: Hue;
  label: string;
  value: number | null;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="rounded-2xl px-3 py-2.5 text-left transition-transform active:scale-[0.97]"
      style={{
        background: `var(--tile-${hue}-bg)`,
        color: `var(--tile-${hue}-fg)`,
        boxShadow: active ? `inset 0 0 0 2px var(--tile-${hue}-fg)` : undefined,
      }}
    >
      <p className="flex items-center justify-between text-micro font-bold tracking-[0.12em] uppercase opacity-75">
        {label}
        <span aria-hidden className={active ? 'rotate-180' : ''}>▾</span>
      </p>
      <p className="tabular text-[28px] leading-none font-extrabold">
        {value == null ? <Skeleton className="h-7 w-10" /> : value}
      </p>
    </button>
  );
}

type LineSummary = { route: TransitRoute; count: number; late: number };
type TrainRow = { v: LiveVehicle; route?: TransitRoute };

function LiveList({
  view,
  trains,
  lines,
  onPickLine,
  onClose,
  routeName,
}: {
  view: LiveView;
  trains: TrainRow[];
  lines: LineSummary[];
  onPickLine: (routeId: string) => void;
  onClose: () => void;
  routeName?: string;
}) {
  const title =
    view.kind === 'all'
      ? 'All trains right now'
      : view.kind === 'late'
        ? 'Trains running late'
        : view.kind === 'lines'
          ? 'Lines with trains out'
          : `${routeName ?? 'Line'} trains`;

  return (
    <div className="mt-4 border-t pt-3 hairline">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-small font-bold">{title}</h3>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full bg-[var(--bg-sunken)] px-3 py-1 text-tiny font-semibold text-muted"
        >
          Close
        </button>
      </div>

      {view.kind === 'lines' ? (
        <ul className="space-y-1.5">
          {lines.map(({ route, count, late }) => (
            <li key={route.id}>
              <button
                type="button"
                onClick={() => onPickLine(route.id)}
                className="flex w-full items-center gap-3 rounded-2xl bg-[var(--bg-sunken)] px-3 py-2.5 text-left"
              >
                <span
                  className="grid h-7 min-w-9 place-items-center rounded-full px-2 text-mini font-extrabold text-white"
                  style={badgeColors(route.color ?? '#565e51')}
                >
                  {route.code}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui font-semibold">{route.name}</span>
                  <span className="text-tiny text-muted">
                    {count} train{count === 1 ? '' : 's'} out
                    {late > 0 ? ` · ${late} running late` : ' · all on time'}
                  </span>
                </span>
                <span aria-hidden className="text-faint">›</span>
              </button>
            </li>
          ))}
        </ul>
      ) : trains.length === 0 ? (
        <p className="rounded-xl bg-[var(--bg-sunken)] px-3 py-3 text-small text-muted">
          {view.kind === 'late' ? 'No trains are running late right now.' : 'No trains to show.'}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {trains.map(({ v, route }) => (
            <TrainRowItem key={v.id} vehicle={v} route={route} />
          ))}
        </ul>
      )}
    </div>
  );
}

function TrainRowItem({ vehicle: v, route }: { vehicle: LiveVehicle; route?: TransitRoute }) {
  const delayMin = v.delaySeconds != null ? Math.round(v.delaySeconds / 60) : 0;
  const late = delayMin >= 2;
  const dest = (v.destination ?? '').replace(/\s+GO$/i, '');
  const nextStop = (v.nextStopName ?? '').replace(/\s+GO(\s+Bus)?$/i, '');

  return (
    <li className="overflow-hidden rounded-2xl bg-[var(--bg-sunken)]">
      <div className="flex items-stretch">
        <Link
          href={v.tripId ? `/trips/${encodeURIComponent(v.tripId)}` : '/map'}
          className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5"
        >
          <span
            className="grid h-7 min-w-9 shrink-0 place-items-center rounded-full px-2 text-mini font-extrabold text-white"
            style={{ background: route?.color ?? '#565e51' }}
          >
            {route?.code ?? '?'}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui font-semibold">
              {dest ? `to ${dest}` : (route?.name ?? VehicleWord(v.vehicleType))}
              {v.tripNumber ? (
                <span className="ml-1.5 text-tiny font-medium text-faint">#{v.tripNumber}</span>
              ) : null}
            </span>
            <span className="block truncate text-tiny text-muted">
              {v.isMoving === false ? 'Stopped' : 'Moving'}
              {nextStop ? ` · next ${nextStop}` : ''}
            </span>
            {late && v.delayReason ? (
              <span className="block truncate text-mini font-medium text-[var(--tile-amber-fg)]">
                {v.delayReason}
              </span>
            ) : null}
          </span>
          <span
            className="tabular shrink-0 rounded-full px-2.5 py-1 text-tiny font-bold"
            style={
              late
                ? { background: 'var(--tile-amber-bg)', color: 'var(--tile-amber-fg)' }
                : { background: 'var(--tile-green-bg)', color: 'var(--tile-green-fg)' }
            }
          >
            {late ? `+${delayMin} min` : 'On time'}
          </span>
        </Link>
        {v.tripId ? (
          <Link
            href={`/map?trip=${encodeURIComponent(v.tripId)}`}
            aria-label={`Show this ${vehicleWord(v.vehicleType)} on the map`}
            className="grid w-11 shrink-0 place-items-center border-l text-[var(--accent-ink)] hairline"
          >
            <MapGlyph />
          </Link>
        ) : null}
      </div>
    </li>
  );
}
