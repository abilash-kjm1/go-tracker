'use client';

import { useMemo } from 'react';
import { newestFixes } from '@/lib/transit/newest';
import { useTransit } from './useTransit';
import type { LiveVehicle } from '@/lib/transit/types';

/** Shared by every screen, so the map and a line page cannot disagree. */
const newest = new Map<string, LiveVehicle>();

/** The running vehicles, polled, each at the latest position it has reported. */
export function useLiveVehicles(url: string, options: { intervalMs?: number }) {
  const live = useTransit<LiveVehicle[]>(url, options);
  const data = useMemo(
    () => (live.data ? newestFixes(newest, live.data, Date.now()) : null),
    [live.data],
  );
  return { ...live, data };
}
