'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useActiveTrip } from '@/lib/client/activeTrip';
import { legSpan, stopsToGo } from '@/lib/client/tripProgress';
import { useCurrentLeg } from '@/lib/client/useCurrentLeg';
import { Roll } from '@/components/ui/Roll';

/**
 * A bar pinned above the tab bar while a journey is on. It is how a rider finds
 * their train again after wandering off to the map or a station page.
 */
const tidy = (name: string) => name.replace(/\s+GO(\s+Bus)?$/i, '');

export function ActiveTripBar() {
  const { trip } = useActiveTrip();
  const pathname = usePathname();

  // The trip's own screen already shows all of this.
  const hidden = !trip || pathname.startsWith('/my-trip');
  const { leg, legIndex, data: detail } = useCurrentLeg(trip, !hidden);

  if (hidden || !trip || !leg) return null;

  const stops = detail?.stops ?? [];
  const stopsLeft = stopsToGo(stops, legSpan(stops, leg).alight);
  const next = stops.find((s) => s.status === 'next');
  const nextStop = next ? tidy(next.stopName) : null;
  // On a leg that ends in a change, the count is to the change.
  const target = tidy(legIndex === trip.legs.length - 1 ? trip.destinationName : leg.alightStopName);

  return (
    <div className="above-nav pointer-events-none fixed inset-x-0 z-30 px-3 md:left-60">
      <Link
        href="/my-trip"
        className="pointer-events-auto mx-auto flex max-w-2xl items-center gap-3 rounded-2xl board animate-rise px-4 py-3 shadow-[0_14px_30px_-14px_rgb(0_0_0/0.7)]"
      >
        <span className="live-dot size-2 shrink-0 rounded-full bg-[var(--board-live)]" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-small font-bold">
            {stopsLeft != null ? (
              stopsLeft === 0 ? (
                `This is ${target}`
              ) : (
                /* The count ticks down one stop at a time over a whole
                   journey, so it rolls rather than switching. */
                <>
                  <Roll value={`${stopsLeft}`} /> stop{stopsLeft === 1 ? '' : 's'} to {target}
                </>
              )
            ) : (
              /* Before anything is tracking, name both ends. "On your way to
                 Burlington" could be any journey ending there, including one
                 finished hours ago; the pair says which. */
              `${tidy(trip.originName)} → ${tidy(trip.destinationName)}`
            )}
          </span>
          <span className="block truncate text-mini text-[var(--board-muted)]">
            {nextStop ? `Next stop ${nextStop}` : 'Waiting for a live position'}
          </span>
        </span>
        <span aria-hidden className="shrink-0 text-small font-semibold">
          My trip →
        </span>
      </Link>
    </div>
  );
}
