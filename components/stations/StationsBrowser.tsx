'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { SearchIcon } from '@/components/search/SearchOverlay';
import { ModeIcon, Segmented, StarButton } from '@/components/ui/primitives';
import { useFavorites } from '@/lib/client/favorites';
import { formatDistance } from '@/lib/transit/geo';
import { useNearby } from '@/lib/client/useNearby';
import type { TransitRoute, TransitStop, VehicleType } from '@/lib/transit/types';

type ModeFilter = 'all' | VehicleType;

/**
 * The full stop directory — 800+ entries, so it filters client-side and
 * renders a bounded slice rather than the whole list at once.
 */
/** Every train station, near enough, before the list has to be asked for more. */
const FIRST_ROWS = 80;

export function StationsBrowser({
  stops,
  routes = [],
}: {
  stops: TransitStop[];
  routes?: TransitRoute[];
}) {
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  // Buses outnumber trains here; defaulting to one mode hides most of the network.
  const [mode, setMode] = useState<ModeFilter>('all');
  const nearby = useNearby(6);
  const { favorites, isFavorite, toggle } = useFavorites();

  // Pinned stops are the handful a rider uses daily, so they come first and are
  // never buried under eight hundred others.
  const pinned = useMemo(() => {
    const ids = new Set(favorites.filter((f) => f.kind === 'stop').map((f) => f.id));
    return stops.filter((s) => ids.has(s.id));
  }, [favorites, stops]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return stops
      .filter((s) => (mode === 'all' ? true : s.modes.includes(mode)))
      .filter((s) => (q ? s.name.toLowerCase().includes(q) || s.id.toLowerCase() === q : true))
      // Stations before street corners; alphabetical inside each.
      .sort((a, b) => Number(b.modes.includes('train')) - Number(a.modes.includes('train')));
  }, [stops, query, mode]);

  const nearestById = useMemo(
    () => new Map(nearby.stops.map((s) => [s.id, s.distanceKm])),
    [nearby.stops],
  );

  const routeLookup = useMemo(() => new Map(routes.map((r) => [r.id, r.code])), [routes]);

  // Terminals expose one stop per bay, all sharing a name. Without a hint the
  // list shows four identical rows and the rider cannot tell them apart.
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of stops) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
    return new Set([...counts].filter(([, n]) => n > 1).map(([name]) => name));
  }, [stops]);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-safe">
      <header className="pr-dangle clear-dangle flex flex-col justify-center pt-6 pb-3">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight">Stations &amp; stops</h1>
        <p className="mt-1 text-small text-muted">
          {stops.length} GO stations and bus stops in the schedule.
        </p>
      </header>

      <div className="sticky top-0 z-10 -mx-4 space-y-3 bg-[var(--bg)]/95 px-4 pt-2 pb-3 backdrop-blur">
        <label className="flex min-h-12 items-center gap-2 rounded-2xl border px-3 hairline bg-[var(--bg-elevated)]">
          <SearchIcon className="size-5 text-[var(--fg-faint)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by name"
            aria-label="Filter stations"
            className="min-w-0 flex-1 bg-transparent text-field outline-none placeholder:text-[var(--fg-faint)]"
          />
        </label>

        <Segmented<ModeFilter>
          value={mode}
          onChange={setMode}
          ariaLabel="Filter by vehicle type"
          options={[
            { value: 'all', label: 'All' },
            { value: 'train', label: (<span className="flex items-center gap-1.5"><ModeIcon type="train" className="size-4" />Trains</span>) },
            { value: 'bus', label: (<span className="flex items-center gap-1.5"><ModeIcon type="bus" className="size-4" />Buses</span>) },
          ]}
        />
      </div>

      {pinned.length > 0 && !query ? (
        <section className="mb-5">
          <h2 className="px-1 pb-2 section-title">
            Pinned
          </h2>
          <ul
            className="overflow-hidden rounded-2xl border bg-[var(--bg-elevated)] hairline"
          >
            {pinned.map((stop, index) => (
              <StopRow
                key={stop.id}
                stop={stop}
                index={index}
                distanceKm={nearestById.get(stop.id)}
                routeHint={duplicateNames.has(stop.name)}
                routeLookup={routeLookup}
                pinned
                onPin={() => toggle({ kind: 'stop', id: stop.id, name: stop.name })}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {nearby.status === 'granted' && nearby.stops.length > 0 && !query ? (
        <section className="mb-5">
          <h2 className="px-1 pb-2 section-title">
            Nearby
          </h2>
          <ul className="overflow-hidden rounded-2xl border hairline bg-[var(--bg-elevated)]">
            {nearby.stops.slice(0, 4).map((stop, index) => (
              <StopRow
                key={stop.id}
                stop={stop}
                index={index}
                distanceKm={stop.distanceKm}
                routeHint={duplicateNames.has(stop.name)}
                routeLookup={routeLookup}
                pinned={isFavorite('stop', stop.id)}
                onPin={() => toggle({ kind: 'stop', id: stop.id, name: stop.name })}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {nearby.status === 'idle' ? (
        <button
          type="button"
          onClick={nearby.request}
          className="mb-4 w-full rounded-xl border px-3 py-2.5 text-sm font-medium hairline"
        >
          Sort by distance from me
        </button>
      ) : null}

      <ul className="overflow-hidden rounded-2xl border pb-0 hairline bg-[var(--bg-elevated)]">
        {filtered.slice(0, showAll ? filtered.length : FIRST_ROWS).map((stop, index) => (
          <StopRow
            key={stop.id}
            stop={stop}
            index={index}
            distanceKm={nearestById.get(stop.id)}
            routeHint={duplicateNames.has(stop.name)}
            routeLookup={routeLookup}
            match={query.trim()}
            pinned={isFavorite('stop', stop.id)}
            onPin={() => toggle({ kind: 'stop', id: stop.id, name: stop.name })}
          />
        ))}
      </ul>

      {!showAll && filtered.length > FIRST_ROWS ? (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="mt-3 mb-8 flex min-h-12 w-full items-center justify-center rounded-2xl border bg-[var(--bg-elevated)] px-4 text-ui font-semibold text-[var(--accent-ink)] hairline"
        >
          Show all {filtered.length}
        </button>
      ) : null}

      {filtered.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted">No stops match that filter.</p>
      ) : null}
    </div>
  );
}

/** Tints the part of a name the rider typed, so the hit is visible at a glance. */
function Marked({ text, match }: { text: string; match: string }) {
  const at = match ? text.toLowerCase().indexOf(match.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;

  return (
    <>
      {text.slice(0, at)}
      <mark
        className="rounded-[3px] px-[1px]"
        style={{
          background: 'color-mix(in srgb, var(--accent) 22%, transparent)',
          color: 'inherit',
        }}
      >
        {text.slice(at, at + match.length)}
      </mark>
      {text.slice(at + match.length)}
    </>
  );
}

function StopRow({
  stop,
  index = 0,
  distanceKm,
  routeHint = false,
  routeLookup,
  match = '',
  pinned = false,
  onPin,
}: {
  stop: TransitStop;
  /** Position in its list, used to stagger the entrance. */
  index?: number;
  distanceKm?: number;
  routeHint?: boolean;
  routeLookup?: Map<string, string>;
  /** What the rider typed, marked inside the name so the hit is obvious. */
  match?: string;
  pinned?: boolean;
  onPin?: () => void;
}) {
  const routes = routeHint
    ? stop.routeIds
        .map((id) => routeLookup?.get(id))
        .filter(Boolean)
        .slice(0, 4)
        .join(', ')
    : '';

  const isStation = stop.modes.includes('train');

  return (
    <li
      className="animate-rise flex items-center border-b last:border-b-0 hairline"
      // Only the first dozen are staggered: past that the delay would be a wait.
      style={{ animationDelay: `${Math.min(index, 12) * 22}ms` }}
    >
      <Link
        href={`/stations/${encodeURIComponent(stop.id)}`}
        className="flex min-h-[58px] min-w-0 flex-1 items-center gap-3 px-3 transition-colors hover:bg-[var(--bg-sunken)] active:bg-[var(--bg-sunken)]"
      >
        {/* A station and a roadside stop are not the same thing, and the icon
            should say so before the name is read. */}
        <span
          className="grid size-9 shrink-0 place-items-center rounded-xl transition-transform"
          style={
            isStation
              ? {
                  background:
                    'linear-gradient(145deg, color-mix(in srgb, var(--accent) 20%, transparent), color-mix(in srgb, var(--accent) 8%, transparent))',
                  color: 'var(--accent-ink)',
                  boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent)',
                }
              : {
                  background: 'var(--bg-sunken)',
                  color: 'var(--fg-faint)',
                  boxShadow: 'inset 0 0 0 1px var(--border)',
                }
          }
        >
          <ModeIcon type={stop.modes[0] ?? 'unknown'} className="size-5" />
        </span>

        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-semibold">
            <Marked text={stop.name.replace(/\s+GO(\s+Bus)?$/i, '')} match={match} />
          </span>
          <span className="block truncate text-tiny text-muted">
            {routes
              ? `Routes ${routes}`
              : stop.modes.length
                ? stop.modes.map((m) => (m === 'train' ? 'Train' : 'Bus')).join(' · ')
                : 'No scheduled service in this window'}
          </span>
        </span>

        {distanceKm != null ? (
          <span className="tabular shrink-0 text-tiny text-faint">
            {formatDistance(distanceKm)}
          </span>
        ) : null}
      </Link>

      {onPin ? (
        <span key={pinned ? 'on' : 'off'} className={`shrink-0 pr-2 pl-1 ${pinned ? 'st-pop' : ''}`}>
          <StarButton
            active={pinned}
            label={pinned ? `Unpin ${stop.name}` : `Pin ${stop.name}`}
            onClick={onPin}
          />
        </span>
      ) : null}
    </li>
  );
}
