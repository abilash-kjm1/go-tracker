'use client';

import Link from 'next/link';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { VehicleWord, badgeColors } from '@/components/ui/primitives';
import { Roll } from '@/components/ui/Roll';
import { progressAlongLeg } from '@/lib/transit/geo';
import { isStaleFix, markerMotion } from '@/lib/transit/liveness';
import type { LiveVehicle } from '@/lib/transit/types';

/** Distance from the card's left edge to the centre of the rail. */
const RAIL_X = 27;
/** Height of one station row. Every position on the rail is derived from it. */
const STOP_H = 44;
/** Where a station's ring sits, measured from the top of the rail area. */
const centreOf = (index: number) => index * STOP_H + STOP_H / 2;

const tidy = (name: string) => name.replace(/\s+GO(\s+Bus)?$/i, '');

/**
 * A line's colour, lifted toward white by --lift so it can be read as text.
 *
 * The hue is preserved — this is still recognisably Lakeshore West — but the
 * raw burgundy on a charcoal page measured 1.65:1, which is no use as a label.
 * --lift is 0% in the light theme, so nothing changes there.
 */
const inkOf = (color: string) =>
  `color-mix(in srgb, ${color} calc(100% - var(--lift)), white)`;

export interface PatternStop {
  id: string;
  name: string;
  lat?: number;
  lon?: number;
}

interface Placed {
  vehicle: LiveVehicle;
  /** The stop it is heading for. */
  nextIndex: number;
  /** How far it has come from the stop behind, 0 to 1. */
  progress: number;
  /** Where it sits on the rail, in pixels from the top of the rail area. */
  y: number;
  /** Which column it sits in when services bunch; 0 is on the rail. */
  lane: number;
}

/** Capsule width, and the step from one lane to the next. */
const LANE_W = 42;
const LANE_STEP = 44;
/** Capsules closer together than this would be unreadable stacked. */
const LANE_GAP = 24;

/**
 * The whole line at once, with the trains riding on it.
 *
 * The fractional position along each leg was already worked out here and then
 * thrown away — it only decided what order to list trains in, while the trains
 * themselves were rows in the flow, parked between two station rows and not
 * moving. So a train a hundred metres out of Oakville and one just short of
 * Clarkson looked exactly alike, and neither ever moved until the whole list
 * re-rendered somewhere else.
 *
 * They are on the rail now, at the position the feed actually reports, and
 * they glide to each new one. Vertical rather than the horizontal strip a
 * control room would use: a phone is tall, and a line of twenty stations only
 * fits one way round.
 */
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
  const placed = useMemo<Placed[]>(() => {
    const indexById = new Map(stops.map((s, i) => [s.id, i]));
    const out: Placed[] = [];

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
      progress = Math.min(1, Math.max(0, progress));

      // Standing at a stop is a position too, and a precise one: the feed
      // naming the stop beats a GPS fix that may be a street away from it.
      if (vehicle.isMoving === false && vehicle.atStopId === stops[nextIndex - 1]?.id) progress = 0;

      const y =
        nextIndex === 0
          ? centreOf(0)
          : centreOf(nextIndex - 1) + progress * (centreOf(nextIndex) - centreOf(nextIndex - 1));

      out.push({ vehicle, nextIndex, progress, y, lane: 0 });
    }

    out.sort((a, b) => a.y - b.y);

    /*
      Bunching is normal and the diagram has to survive it: three buses within
      a minute of each other were drawn on top of one another and none of the
      three could be read.

      They move sideways, never up or down. Shifting one along the rail to
      make room would be the easy fix and a lie — the whole point of the
      position is that it is where the vehicle actually is. A second column
      says "these two are close together", which is the truth and the useful
      thing to know.
    */
    const lastY: number[] = [];
    for (const item of out) {
      let lane = lastY.findIndex((y) => item.y - y >= LANE_GAP);
      if (lane < 0) lane = lastY.length;
      item.lane = lane;
      lastY[lane] = item.y;
    }
    return out;
  }, [stops, vehicles]);

  const nameById = useMemo(() => new Map(stops.map((s) => [s.id, s.name])), [stops]);
  const running = placed.length;

  /*
    Stations with a service standing in them right now, so the ring can show
    it. Only services that say they are stopped and whose fix is still fresh:
    a vehicle that went quiet five minutes ago while sitting at Oakville is
    not evidence that anything is at Oakville now, and a station pulsing on
    its own would be read as exactly that.
  */
  const standingAt = useMemo(() => {
    const at = new Set<string>();
    for (const p of placed) {
      if (p.vehicle.isMoving === false && p.vehicle.atStopId && !isStaleFix(p.vehicle.updatedAt)) {
        at.add(p.vehicle.atStopId);
      }
    }
    return at;
  }, [placed]);

  // Station names start clear of the widest stack of capsules, and only of
  // that: an empty line should not be indented for markers it does not have.
  const lanes = placed.reduce((most, p) => Math.max(most, p.lane + 1), 0);
  const nameX = RAIL_X + 34 + Math.max(0, lanes - 1) * LANE_STEP;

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
          <Roll value={`${running}`} /> running
        </p>
      </div>

      <div className="relative py-1">
        {/* One rail behind every row. */}
        <span
          aria-hidden
          className="ld-rail absolute top-6 bottom-6 w-[4px] rounded-full"
          style={
            {
              left: RAIL_X - 2,
              background: color,
              opacity: 0.85,
              // Bloom, not a second line: well under the strength where it
              // would read as another rail drawn beside this one.
              '--ld-glow': `color-mix(in srgb, ${color} 45%, transparent)`,
            } as React.CSSProperties
          }
        />

        <ol>
          {stops.map((stop, index) => {
            const terminus = index === 0 || index === stops.length - 1;
            const standing = standingAt.has(stop.id);
            return (
              <Fragment key={`${stop.id}-${index}`}>
                <li>
                  <Link
                    href={`/stations/${encodeURIComponent(stop.id)}`}
                    className="relative flex items-center transition-colors hover:bg-[var(--bg-sunken)]"
                    style={{ height: STOP_H, paddingLeft: nameX }}
                  >
                    <span
                      aria-hidden
                      className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--bg-elevated)] ${
                        standing ? 'ld-standing' : ''
                      }`}
                      style={
                        {
                          left: RAIL_X,
                          width: terminus ? 15 : 11,
                          height: terminus ? 15 : 11,
                          border: `${terminus ? 5 : 3.5}px solid ${color}`,
                          '--ld-ink': inkOf(color),
                        } as React.CSSProperties
                      }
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

        {/* The trains, laid over the stations rather than pushing them about,
            so a train moving never makes the line jump under a reading eye. */}
        <div className="pointer-events-none absolute inset-0 top-1">
          {placed.map((p) => (
            <TrainOnRail
              key={p.vehicle.id}
              placed={p}
              color={color}
              nextStopName={stops[p.nextIndex]?.name ?? ''}
              atStopName={p.vehicle.atStopId ? nameById.get(p.vehicle.atStopId) : undefined}
            />
          ))}
        </div>
      </div>

      {running === 0 ? (
        <p className="border-t px-4 py-3 text-center text-tiny text-muted hairline">
          No {VehicleWord(vehicles[0]?.vehicleType).toLowerCase()}s are reporting a position in this
          direction right now.
        </p>
      ) : (
        <p className="border-t px-4 py-2 text-center text-mini text-faint hairline">
          Each marker is where the service last reported — the ones pulsing reported just now, and
          the dashes run towards the stop that service is heading for. Tap one to follow it.
        </p>
      )}
    </div>
  );
}

/**
 * One train, sitting on the rail where the feed puts it.
 *
 * It glides to each new position rather than jumping, but only when the move
 * is one the vehicle could have made: a service that went quiet and came back
 * four kilometres on is placed, not animated along a stretch of line it may
 * never have travelled. Same rule the map markers follow.
 */
function TrainOnRail({
  placed,
  color,
  nextStopName,
  atStopName,
}: {
  placed: Placed;
  color: string;
  nextStopName: string;
  atStopName?: string;
}) {
  const { vehicle, y } = placed;
  const previous = useRef<{ fixAt: number; lat: number; lon: number } | null>(null);
  const [ease, setEase] = useState(0);

  useEffect(() => {
    const fixAt = Date.parse(vehicle.updatedAt) || Date.now();
    const now = { fixAt, lat: vehicle.latitude, lon: vehicle.longitude };
    const before = previous.current;
    previous.current = now;

    // Rendered at its first position without animating into it from nowhere:
    // there is no earlier fix for it to have travelled from.
    if (!before) return;
    if (before.fixAt === fixAt) return;
    const { teleported, durationMs } = markerMotion(before, now);
    setEase(teleported ? 0 : durationMs);
  }, [vehicle.updatedAt, vehicle.latitude, vehicle.longitude]);

  const delayMin = vehicle.delaySeconds != null ? Math.round(vehicle.delaySeconds / 60) : 0;
  const late = delayMin >= 2;
  const stale = isStaleFix(vehicle.updatedAt);
  const stopped = vehicle.isMoving === false;

  /*
    Ground and ink together, never one without the other.

    badgeColors returns a matched pair and darkens the fill when no ink can
    be read on the line's raw colour — taking only its .color and painting
    the raw colour behind it put white on Hamilton/Pickering's orange at
    1.44:1, the very failure that pair exists to prevent. Late services take
    the solid warning fill and the ink minted for it, which inverts by theme.
  */
  const paint = late
    ? { background: 'var(--color-warn-500)', color: 'var(--on-warn)' }
    : badgeColors(color.startsWith('#') ? color : '#565e51');
  const tone = paint.background;
  const ink = paint.color;

  /*
    The halo sits just outside the capsule, on the card, so it takes the
    same lifted ink the station names and the header arrow take: the raw
    colour in the light theme, lifted toward white in the dark one, which is
    what reads against the card either way round.
  */
  const halo = late ? 'var(--color-warn-500)' : inkOf(color);

  /*
    The dashes do not sit on the card, they sit on the rail — a different
    problem with a different answer.

    inkOf is no use here: in the light theme it resolves to the line's own
    colour, which is exactly the colour of the thing underneath, and the
    dashes disappear. Nor can they take the late service's amber, which is
    invisible on Hamilton/Pickering's orange. Near-white works on every one
    of the twelve: the darkest line measures 0.07 relative luminance and the
    lightest 0.35, so a tick this pale separates from all of them, and
    lateness is already the whole colour of the capsule.
  */
  const tick = `color-mix(in srgb, ${color} 12%, white)`;

  /*
    How much line is left between here and the stop it is heading for.

    Drawn only for a service sitting on the rail itself. A bunched one is a
    column over, and a dash on the rail beside it would look like it was
    pointing on some other vehicle's behalf.
  */
  const legH = centreOf(placed.nextIndex) - y;
  const marching = !stopped && !stale && placed.lane === 0 && legH > 6;

  const where = stopped && atStopName
    ? `at ${tidy(atStopName)}`
    : stopped
      ? `stopped before ${tidy(nextStopName)}`
      : `approaching ${tidy(nextStopName)}`;

  return (
    <>
      {marching ? (
        <span
          aria-hidden
          className="ld-leg absolute rounded-full"
          style={
            {
              top: y,
              left: RAIL_X - 2,
              width: 4,
              height: legH,
              zIndex: 1,
              '--ld-ink': tick,
            } as React.CSSProperties
          }
        />
      ) : null}
      <Link
        href={vehicle.tripId ? `/trips/${encodeURIComponent(vehicle.tripId)}` : '/map'}
        aria-label={`${vehicle.tripNumber ?? VehicleWord(vehicle.vehicleType)}, ${where}${
          late ? `, ${delayMin} minutes late` : ''
        }${stale ? ', position out of date' : ''}`}
        // ld-pop runs once, when the capsule mounts: a service joining the
        // line grows into place instead of blinking into existence. ld-live
        // is the slow breath that says this position is current, and is the
        // one thing a stale capsule does not get.
        className={`ld-pop pointer-events-auto absolute grid -translate-y-1/2 place-items-center rounded-full tabular text-[10px] leading-none font-bold shadow-sm ${
          stale ? '' : 'ld-live'
        }`}
        style={
          {
            top: y,
            left: RAIL_X - LANE_W / 2 + placed.lane * LANE_STEP,
            width: LANE_W,
            height: 22,
            background: tone,
            color: ink,
            '--ld-ink': halo,
            // Dashed and drained when the position is minutes old, exactly as
            // the map does it: still the best answer there is, no longer a
            // live one.
            border: stale ? '1.5px dashed var(--color-warn-500)' : `1.5px solid ${tone}`,
            opacity: stale ? 0.7 : 1,
            transition: ease > 0 ? `top ${ease}ms linear` : 'none',
            // Opted out of the fade so a moving train is not also a flickering one.
            zIndex: 2,
          } as React.CSSProperties
        }
        // Not decorative: it is the whole point of the diagram, so it is
        // announced rather than hidden, and the label above says where it is.
        title={where}
      >
        {vehicle.tripNumber ?? '•'}
      </Link>
    </>
  );
}
