'use client';

import Link from 'next/link';
import { Fragment, useMemo } from 'react';
import { VehicleWord, badgeColors } from '@/components/ui/primitives';
import { progressAlongLeg } from '@/lib/transit/geo';
import type { LiveVehicle } from '@/lib/transit/types';

/** Distance from the card's left edge to the centre of the rail. */
const RAIL_X = 27;
const tidy = (name: string) => name.replace(/\s+GO(\s+Bus)?$/i, '');

export interface PatternStop {
  id: string;
  name: string;
  lat?: number;
  lon?: number;
}

/**
 * The whole line at once. Stops and the trains between them share one column,
 * so a train appears in the gap it is actually in and every row lines up. The
 * rail runs behind all of it.
 */
/**
 * A line's colour, lifted toward white by --lift so it can be read as text.
 *
 * The hue is preserved — this is still recognisably Lakeshore West — but the
 * raw burgundy on a charcoal page measured 1.65:1, which is no use as a label.
 * --lift is 0% in the light theme, so nothing changes there.
 */
const inkOf = (color: string) =>
  `color-mix(in srgb, ${color} calc(100% - var(--lift)), white)`;

export function LineDiagram({
  stops,
  vehicles,
  color,
  headsign,
}: {
  stops: PatternStop[];
  vehicles: LiveVehicle[];
  color: string;
  headsign?: string;
}) {
  /** Trains keyed by the stop they are heading for. */
  const byNextStop = useMemo(() => {
    const indexById = new Map(stops.map((s, i) => [s.id, i]));
    const map = new Map<number, Array<{ vehicle: LiveVehicle; progress: number }>>();

    for (const vehicle of vehicles) {
      const nextIndex = vehicle.nextStopId != null ? indexById.get(vehicle.nextStopId) : undefined;
      if (nextIndex == null) continue;

      // Only this direction. Where it is heading must come later along this
      // pattern, and where it started must come earlier. The second test is
      // what settles a train on its final approach, whose destination and next
      // stop are the same and so says nothing about which way it is going.
      const named = (value?: string) => {
        const wanted = tidy(value ?? '').toLowerCase();
        return wanted ? stops.findIndex((s) => tidy(s.name).toLowerCase() === wanted) : -1;
      };
      const destIndex = named(vehicle.destination);
      const originIndex = named(vehicle.origin);
      if (destIndex >= 0 && destIndex < nextIndex) continue;
      if (originIndex >= 0 && originIndex > nextIndex) continue;

      const previous = stops[nextIndex - 1];
      const next = stops[nextIndex];
      let progress = 0.5;
      if (
        previous?.lat != null &&
        previous?.lon != null &&
        next?.lat != null &&
        next?.lon != null &&
        Number.isFinite(vehicle.latitude) &&
        Number.isFinite(vehicle.longitude)
      ) {
        progress = progressAlongLeg(
          vehicle.latitude,
          vehicle.longitude,
          { lat: previous.lat, lon: previous.lon },
          { lat: next.lat, lon: next.lon },
        );
      }

      const list = map.get(nextIndex) ?? [];
      list.push({ vehicle, progress });
      map.set(nextIndex, list);
    }

    // Closest to the next stop sits nearest it.
    for (const list of map.values()) list.sort((a, b) => a.progress - b.progress);
    return map;
  }, [stops, vehicles]);

  const running = [...byNextStop.values()].reduce((sum, list) => sum + list.length, 0);
  const nameById = useMemo(() => new Map(stops.map((s) => [s.id, s.name])), [stops]);

  return (
    <div className="overflow-hidden rounded-2xl border hairline bg-[var(--bg-elevated)]">
      <div
        className="flex items-center justify-between gap-3 px-4 py-3"
        style={{ background: `color-mix(in srgb, ${color} 10%, transparent)` }}
      >
        <p className="flex min-w-0 items-center gap-2 text-small font-bold">
          <span aria-hidden style={{ color: inkOf(color) }}>
            ↓
          </span>
          <span className="truncate">towards {tidy(headsign ?? stops.at(-1)?.name ?? '')}</span>
        </p>
        <p className="tabular shrink-0 text-tiny font-semibold" style={{ color: inkOf(color) }}>
          {running} running
        </p>
      </div>

      <div className="relative py-1">
        {/* One rail behind every row. */}
        <span
          aria-hidden
          className="absolute top-6 bottom-6 w-[4px] rounded-full"
          style={{ left: RAIL_X - 2, background: color, opacity: 0.85 }}
        />

        <ol>
          {stops.map((stop, index) => {
            const terminus = index === 0 || index === stops.length - 1;
            return (
              <Fragment key={`${stop.id}-${index}`}>
                {/* Trains heading for this stop appear just above it. */}
                {(byNextStop.get(index) ?? []).map(({ vehicle }) => (
                  <li key={vehicle.id}>
                    <TrainRow
                      vehicle={vehicle}
                      color={color}
                      nextStopName={stop.name}
                      atStopName={vehicle.atStopId ? nameById.get(vehicle.atStopId) : undefined}
                    />
                  </li>
                ))}

                <li>
                  <Link
                    href={`/stations/${encodeURIComponent(stop.id)}`}
                    className="relative flex h-11 items-center transition-colors hover:bg-[var(--bg-sunken)]"
                    style={{ paddingLeft: RAIL_X + 20 }}
                  >
                    <span
                      aria-hidden
                      className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--bg-elevated)]"
                      style={{
                        left: RAIL_X,
                        width: terminus ? 15 : 11,
                        height: terminus ? 15 : 11,
                        border: `${terminus ? 5 : 3.5}px solid ${color}`,
                      }}
                    />
                    <span
                      className={`min-w-0 flex-1 truncate ${terminus ? 'text-body font-bold' : 'text-ui font-medium'}`}
                    >
                      {tidy(stop.name)}
                    </span>
                  </Link>
                </li>
              </Fragment>
            );
          })}
        </ol>
      </div>

      {running === 0 ? (
        <p className="border-t px-4 py-3 text-center text-tiny text-muted hairline">
          No trains are reporting a position in this direction right now.
        </p>
      ) : null}
    </div>
  );
}

/** A train, in the gap between the stop it has left and the one it is nearing. */
function TrainRow({
  vehicle,
  color,
  nextStopName,
  atStopName,
}: {
  vehicle: LiveVehicle;
  color: string;
  nextStopName: string;
  /** The stop it is standing at, which is the one behind it, not the one ahead. */
  atStopName?: string;
}) {
  const delayMin = vehicle.delaySeconds != null ? Math.round(vehicle.delaySeconds / 60) : 0;
  const late = delayMin >= 2;
  // The fill tints the row and fills the glyph; the ink on top of it has to be
  // chosen per theme, because the warning fill is a dark amber in one and a
  // bright one in the other and white measured 1.44:1 on the bright version.
  const tone = late ? 'var(--color-warn-500)' : color;
  const onTone = late
    ? 'var(--on-warn)'
    : badgeColors(color.startsWith('#') ? color : '#565e51').color;
  const pill = late
    ? { background: 'var(--status-delayed-bg)', color: 'var(--status-delayed-fg)' }
    : badgeColors(color.startsWith('#') ? color : '#565e51');
  const stopped = vehicle.isMoving === false;

  return (
    <Link
      href={vehicle.tripId ? `/trips/${encodeURIComponent(vehicle.tripId)}` : '/map'}
      className="relative my-1 flex items-center gap-2.5 rounded-xl py-2 pr-3 pl-3"
      style={{
        marginLeft: RAIL_X + 12,
        marginRight: 12,
        background: `color-mix(in srgb, ${tone} 13%, transparent)`,
        boxShadow: `inset 3px 0 0 ${tone}`,
      }}
    >
      <span
        className="grid size-6 shrink-0 place-items-center rounded-full shadow-sm"
        style={{ background: tone, color: onTone }}
      >
        <TrainGlyph />
      </span>

      <span className="min-w-0 flex-1">
        <span className="tabular block text-small leading-tight font-bold">
          {vehicle.tripNumber ?? VehicleWord(vehicle.vehicleType)}
        </span>
        <span className="block truncate text-mini text-muted">
          {stopped && atStopName
            ? `at ${tidy(atStopName)}`
            : stopped
              ? `stopped before ${tidy(nextStopName)}`
              : `approaching ${tidy(nextStopName)}`}
        </span>
      </span>

      <span
        className="tabular shrink-0 rounded-full px-2 py-0.5 text-mini font-bold"
        style={pill}
      >
        {late ? `+${delayMin}` : 'on time'}
      </span>
    </Link>
  );
}

function TrainGlyph() {
  return (
    <svg viewBox="0 0 20 20" className="size-3.5" fill="none" aria-hidden>
      <rect x="5" y="3" width="10" height="10" rx="3" stroke="currentColor" strokeWidth="2" />
      <path d="M5 8.5h10" stroke="currentColor" strokeWidth="2" />
      <path d="M7 16l1.4-2.6M13 16l-1.4-2.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
