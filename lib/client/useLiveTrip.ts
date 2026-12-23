'use client';

import { useMemo, useRef } from 'react';
import { steadyTrip, type SteadyTrip } from './forwardOnly';
import { useTransit } from './useTransit';
import type { TripDetail } from '@/lib/transit/types';

/** One trip, polled, with its progress kept from stepping backwards. */
export function useLiveTrip(tripId: string | null | undefined, enabled = true) {
  const live = useTransit<TripDetail>(
    tripId && enabled ? `/api/transit/trips/${encodeURIComponent(tripId)}` : null,
    { intervalMs: 15_000, enabled: Boolean(tripId) && enabled },
  );
  const last = useRef<SteadyTrip | null>(null);
  const data = useMemo(() => {
    if (!live.data) return null;
    last.current = steadyTrip(last.current, live.data, Date.now());
    return last.current.trip;
  }, [live.data]);
  // The age on screen has to be the age of the position on screen.
  const meta =
    live.meta && data?.vehicle ? { ...live.meta, updatedAt: data.vehicle.updatedAt } : live.meta;
  return { ...live, data, meta };
}
