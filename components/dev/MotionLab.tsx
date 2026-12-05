'use client';

import { useRef, useState } from 'react';
import { LineDiagram } from '@/components/home/LineDiagram';
import { Roll } from '@/components/ui/Roll';
import { useFlip } from '@/lib/client/useFlip';
import { markerMotion } from '@/lib/transit/liveness';
import type { LiveVehicle } from '@/lib/transit/types';

/**
 * Every animation in the app, on a button.
 *
 * Built because "I did not see the animation" is a fair complaint and not
 * one a screenshot answers. The app's motion is honest motion: it fires when
 * real data changes, which on a departure board is a half-second roll on
 * 11px of text somewhere in a list of forty. Measured on production it
 * happens about forty times a minute and is still easy to miss entirely.
 *
 * So each one is here with a trigger, at a size you can actually watch, with
 * the rule it follows written next to it. Nothing here is a mock-up of
 * something the app does differently — these are the same components and the
 * same functions, driven by hand.
 */
export function MotionLab() {
  return (
    <main className="mx-auto max-w-2xl space-y-8 px-4 py-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">Motion</h1>
        <p className="text-small text-muted">
          Every animation the app uses, triggered by hand. In the app each of these fires only when
          the underlying data actually changes.
        </p>
      </header>

      <RollDemo />
      <FlipDemo />
      <GlideDemo />
      <LineDemo />
    </main>
  );
}

function Section({
  title,
  where,
  rule,
  children,
}: {
  title: string;
  where: string;
  rule: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-2xl border p-4 hairline bg-[var(--bg-elevated)]">
      <div className="space-y-1">
        <h2 className="text-base font-bold">{title}</h2>
        <p className="text-tiny text-muted">
          <span className="font-semibold">Where:</span> {where}
        </p>
        <p className="text-tiny text-muted">
          <span className="font-semibold">Rule:</span> {rule}
        </p>
      </div>
      {children}
    </section>
  );
}

function Button({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-10 rounded-full border px-4 text-small font-semibold hairline transition-colors hover:bg-[var(--bg-sunken)]"
    >
      {children}
    </button>
  );
}

function RollDemo() {
  const [mins, setMins] = useState(14);
  return (
    <Section
      title="Rolling digits"
      where="Departure countdowns, the running count on a line, stops-left on the trip bar."
      rule="Only digits roll. Cells are keyed from the right, so 10 follows 9 by rolling the 9 into a 0 and bringing the 1 in beside it."
    >
      <div className="flex items-center gap-6">
        <span className="text-5xl font-bold tabular">
          <Roll value={`${mins} min`} />
        </span>
        <span className="text-mini text-faint">
          and at the size it really is:{' '}
          <span className="text-mini font-bold">
            <Roll value={`${mins} min`} />
          </span>
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setMins((m) => Math.max(0, m - 1))}>Tick down</Button>
        <Button onClick={() => setMins((m) => m + 1)}>Tick up</Button>
        <Button onClick={() => setMins(10)}>9 → 10 (carry)</Button>
        <Button onClick={() => setMins(100)}>Jump to 100</Button>
      </div>
    </Section>
  );
}

const ROWS = [
  { id: 'a', name: 'Aldershot GO', min: 3 },
  { id: 'b', name: 'Burlington GO', min: 6 },
  { id: 'c', name: 'Oakville GO', min: 11 },
  { id: 'd', name: 'Clarkson GO', min: 14 },
  { id: 'e', name: 'Port Credit GO', min: 19 },
];

function FlipDemo() {
  const [rows, setRows] = useState(ROWS);
  const list = useRef<HTMLUListElement>(null);
  useFlip(list);

  return (
    <Section
      title="Rows sliding"
      where="The departure board, whenever it reorders."
      rule="Measured from layout position, never the viewport, so scrolling never moves a row. Capped at three slots — further than that is a different list, not a reorder."
    >
      <ul ref={list} className="space-y-2">
        {rows.map((row) => (
          <li
            key={row.id}
            data-flip-key={row.id}
            className="flex items-center justify-between rounded-xl border px-3 py-2.5 hairline bg-[var(--bg)]"
          >
            <span className="text-small font-semibold">{row.name}</span>
            <span className="tabular text-small text-muted">
              <Roll value={`${row.min} min`} />
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setRows((r) => r.slice(1).concat(r[0]))}>
          First one departs
        </Button>
        <Button
          onClick={() =>
            setRows((r) => {
              const next = [...r];
              [next[1], next[2]] = [next[2], next[1]];
              return next;
            })
          }
        >
          Two swap places
        </Button>
        <Button onClick={() => setRows(ROWS)}>Reset</Button>
      </div>
    </Section>
  );
}

/*
  Invented stations, deliberately.

  This is the real LineDiagram with hand-driven vehicles in it, and a lab
  page showing Oakville and Clarkson with trains between them that no feed
  ever reported would be a page of fabricated transit data — one screenshot
  away from being mistaken for the app. Names nobody can look up cannot be
  mistaken for anything.

  The coordinates run due north at even spacing so a fraction along a leg is
  the same fraction in latitude, which is all progressAlongLeg needs.
*/
const DEMO_STOPS = [0, 1, 2, 3, 4, 5].map((i) => ({
  id: `d${i}`,
  name: ['Northgate', 'Larkhill', 'Mercer', 'Foundry', 'Market', 'Central'][i],
  lat: 43.6 + i * 0.05,
  lon: -79.5,
}));

const at = (leg: number, through: number) =>
  DEMO_STOPS[leg].lat + through * (DEMO_STOPS[leg + 1].lat - DEMO_STOPS[leg].lat);

function LineDemo() {
  const [v, setV] = useState<LiveVehicle>(() => ({
    id: 'demo',
    tripNumber: '214',
    vehicleType: 'train',
    latitude: at(0, 0.4),
    longitude: -79.5,
    isMoving: true,
    nextStopId: 'd1',
    updatedAt: new Date().toISOString(),
  }));

  /** Every change is a new fix, because that is the only way one arrives. */
  const fix = (patch: Partial<LiveVehicle>, ageMs = 0) =>
    setV((old) => ({ ...old, ...patch, updatedAt: new Date(Date.now() - ageMs).toISOString() }));

  return (
    <Section
      title="A line, live"
      where="Under every route, and on the home screen."
      rule="Four separate signals, each tied to one field of the feed: the capsule breathes while the fix is fresh, the dashes march while the service says it is moving, the station ring pulses while something is standing in it, and a service that goes quiet does none of the three."
    >
      <LineDiagram stops={DEMO_STOPS} vehicles={[v]} color="#98002e" headsign="Central" />
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => fix({ latitude: at(1, 0.55), isMoving: true, nextStopId: 'd2', atStopId: undefined })}
        >
          Next fix, further on
        </Button>
        <Button
          onClick={() => fix({ latitude: DEMO_STOPS[2].lat, isMoving: false, nextStopId: 'd3', atStopId: 'd2' })}
        >
          Pull into Mercer
        </Button>
        <Button onClick={() => fix({}, 11 * 60_000)}>Lose the signal</Button>
        <Button
          onClick={() => fix({ latitude: at(0, 0.4), isMoving: true, nextStopId: 'd1', atStopId: undefined })}
        >
          Reset
        </Button>
      </div>
    </Section>
  );
}

/** Two fixes a minute apart, a kilometre apart: an ordinary bus. */
const NORMAL = { gapMs: 60_000, km: 1 };
/** Two fixes a minute apart, forty kilometres apart: not one journey. */
const IMPOSSIBLE = { gapMs: 60_000, km: 40 };

function GlideDemo() {
  const [pct, setPct] = useState(12);
  const [ms, setMs] = useState(0);

  function move(to: number, shape: { gapMs: number; km: number }) {
    // The real function, given two fixes with the stated gap and distance.
    const motion = markerMotion(
      { fixAt: 0, lat: 43.6, lon: -79.5 },
      { fixAt: shape.gapMs, lat: 43.6 + shape.km / 111, lon: -79.5 },
    );
    setMs(motion.teleported ? 0 : motion.durationMs);
    setPct(to);
  }

  return (
    <Section
      title="A vehicle moving"
      where="The map, and the line diagram under every route."
      rule="A marker only ever travels between two positions GO published. A jump nothing could have driven is placed, not glided — because the road between those two points is a guess."
    >
      <div className="relative h-12 rounded-xl bg-[var(--bg-sunken)]">
        <span
          aria-hidden
          className="absolute top-1/2 right-4 left-4 h-1 -translate-y-1/2 rounded-full bg-[var(--border)]"
        />
        <span
          className="absolute top-1/2 grid h-6 -translate-y-1/2 place-items-center rounded-full px-2 text-mini font-bold text-white"
          style={{
            left: `calc(1rem + ${pct}% * 0.88)`,
            background: 'var(--accent)',
            transition: ms > 0 ? `left ${ms}ms linear` : 'none',
          }}
        >
          ●
        </span>
      </div>
      <p className="text-tiny text-faint">
        {ms > 0 ? `Gliding over ${Math.round(ms)}ms.` : 'Placed — no glide.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => move(Math.min(95, pct + 20), NORMAL)}>
          Next fix, a km on
        </Button>
        <Button onClick={() => move(Math.min(95, pct + 60), IMPOSSIBLE)}>
          Next fix, 40 km on
        </Button>
        <Button onClick={() => move(12, NORMAL)}>Reset</Button>
      </div>
    </Section>
  );
}
