'use client';

import { useEffect, useState } from 'react';
import { legSpan } from './tripProgress';
import { useLiveTrip } from './useLiveTrip';
import type { ActiveTrip } from './activeTrip';

/**
 * The leg the rider is on, and the live trip behind it.
 *
 * Shared by the trip screen and the bar above the tabs, which used to disagree:
 * the bar watched the first leg for the whole journey, so after changing at
 * Burlington it went on reporting a bus the rider had already left.
 */
export function useCurrentLeg(trip: ActiveTrip | null, enabled = true) {
  const legs = trip?.legs ?? [];
  const [legIndex, setLegIndex] = useState(0);
  const [steered, setSteered] = useState(false);
  const leg = legs[Math.min(legIndex, Math.max(0, legs.length - 1))];

  const live = useLiveTrip(leg?.tripId, enabled);

  // Done with a leg once the vehicle has actually left the stop the rider gets
  // off at — `departed`, not `current`, so the screen does not move on while
  // they are still standing up. The response is checked against the leg because
  // the last one's data can still be here for a moment after it changes.
  const stops = live.data?.id === leg?.tripId ? (live.data?.stops ?? []) : [];
  const alightStatus = leg ? stops[legSpan(stops, leg).alight]?.status : undefined;
  useEffect(() => {
    if (steered || alightStatus !== 'departed') return;
    setLegIndex((i) => Math.min(i + 1, legs.length - 1));
  }, [steered, alightStatus, legs.length]);

  // A new journey starts at its first leg, however the last one ended.
  const tripId = trip?.id;
  useEffect(() => {
    setLegIndex(0);
    setSteered(false);
  }, [tripId]);

  return {
    ...live,
    leg,
    legIndex,
    /** Look at another leg by hand; it stops advancing by itself from then on. */
    steer: (index: number) => {
      setSteered(true);
      setLegIndex(index);
    },
  };
}
