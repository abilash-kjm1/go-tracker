'use client';

import clsx from 'clsx';
import { formatAge } from '@/lib/transit/time';
import { useTicker, type Freshness } from '@/lib/client/useTransit';

/**
 * The app's honesty control. Cached or delayed data is never dressed up as
 * live — the label changes with the actual age of the payload.
 */
export function LiveIndicator({
  freshness,
  updatedAt,
  compact = false,
  className,
}: {
  freshness: Freshness;
  updatedAt: string | null;
  compact?: boolean;
  className?: string;
}) {
  const now = useTicker(5_000);

  const tone =
    freshness === 'live'
      ? 'text-signal-600 dark:text-signal-300'
      : freshness === 'stale'
        ? 'text-warn-500'
        : freshness === 'scheduled' || freshness === 'checking'
          ? 'text-[var(--fg-muted)]'
          : 'text-alert-500';

  const label =
    freshness === 'live'
      ? 'Live'
      : freshness === 'stale'
        ? 'Data delayed'
        : freshness === 'scheduled'
          ? 'Timetable'
          : freshness === 'checking'
            ? 'Checking'
            : 'Live data unavailable';

  return (
    <span
      className={clsx('inline-flex items-center gap-1.5 text-small font-semibold whitespace-nowrap', tone, className)}
      aria-live="polite"
    >
      <span
        className={clsx(
          'size-1.5 rounded-full',
          freshness === 'live' && 'live-dot bg-signal-500',
          freshness === 'stale' && 'bg-warn-500',
          (freshness === 'scheduled' || freshness === 'checking') && 'bg-[var(--fg-faint)]',
          freshness === 'unavailable' && 'bg-alert-500',
        )}
        aria-hidden
      />
      {label}
      {!compact && updatedAt ? (
        <span className="font-normal text-[var(--fg-faint)]">updated {formatAge(updatedAt, now)}</span>
      ) : null}
    </span>
  );
}
