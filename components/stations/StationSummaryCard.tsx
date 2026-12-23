'use client';

import clsx from 'clsx';
import Link from 'next/link';
import { RouteBadge, Skeleton } from '@/components/ui/primitives';
import { Roll } from '@/components/ui/Roll';
import { formatClock, formatCountdown } from '@/lib/transit/time';
import { useTicker, useTransit } from '@/lib/client/useTransit';
import { formatDistance } from '@/lib/transit/geo';
import type { Departure } from '@/lib/transit/types';

/**
 * One station and what leaves it next, in two lines.
 *
 * The question is "do I need to leave now", so the minutes are the big thing
 * and everything else explains them. It used to stack five lines per station,
 * which put the second one below the fold.
 */
export function StationSummaryCard({
  stopId,
  name,
  starred = false,
  distanceKm,
}: {
  stopId: string;
  name: string;
  starred?: boolean;
  distanceKm?: number;
}) {
  const now = useTicker(15_000);
  const { data, loading, error } = useTransit<Departure[]>(
    `/api/transit/stations/${encodeURIComponent(stopId)}/departures?limit=6`,
    { intervalMs: 60_000 },
  );

  // The board keeps just-departed services for context; "next departure" must
  // not be one of them.
  const next =
    data?.find((d) => {
      const at = new Date(d.estimatedTime ?? d.scheduledTime).getTime();
      return !d.cancelled && Number.isFinite(at) && at >= now - 30_000;
    }) ?? undefined;
  const delayMin = next?.delaySeconds != null ? Math.trunc(next.delaySeconds / 60) : 0;
  const late = delayMin >= 1;
  const countdown = next ? formatCountdown(next.estimatedTime ?? next.scheduledTime, now) : '';
  const platform = next?.platform?.replace(/^platforms?\s*/i, '');

  return (
    <Link
      href={`/stations/${encodeURIComponent(stopId)}`}
      className="flex min-h-[76px] items-center gap-4 rounded-2xl border bg-[var(--bg-elevated)] px-4 py-3 hairline hover:bg-[var(--bg-hover)]"
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <h3 className="min-w-0 truncate text-[18px] leading-tight font-semibold">
            {starred ? (
              <span aria-hidden className="mr-1.5 text-warn-400">
                ★
              </span>
            ) : null}
            {name}
          </h3>
          {distanceKm != null ? (
            <span className="tabular shrink-0 text-small text-faint">{formatDistance(distanceKm)}</span>
          ) : null}
        </span>

        {loading && !data ? (
          <Skeleton className="mt-2 h-4 w-44" />
        ) : next ? (
          <span className="mt-1.5 flex items-center gap-2 text-small text-muted">
            <RouteBadge
              code={next.serviceCode ?? next.routeCode}
              color={next.routeColor}
              type={next.vehicleType}
              className="h-5 shrink-0"
            />
            <span className="min-w-0 truncate">{next.destination ?? next.routeName}</span>
          </span>
        ) : (
          <span className="mt-1 block text-small text-muted">
            {error && !data ? 'Departures are not loading right now.' : 'Nothing leaving in the next few hours.'}
          </span>
        )}
      </span>

      {next ? (
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span className="tabular text-[24px] leading-none font-semibold whitespace-nowrap">
            <Roll value={countdown} />
          </span>
          <span
            className={clsx(
              'tabular text-small leading-none',
              late ? 'font-semibold text-warn-500' : 'text-muted',
            )}
          >
            {formatClock(next.estimatedTime ?? next.scheduledTime)}
            {late ? `, ${delayMin} late` : ''}
          </span>
          {platform ? (
            <span
              className="tabular rounded-md px-1.5 py-1 text-tiny leading-none font-semibold"
              style={{ background: 'var(--platform-bg)', color: 'var(--platform-fg)' }}
            >
              Platform {platform}
            </span>
          ) : null}
        </span>
      ) : null}
    </Link>
  );
}
