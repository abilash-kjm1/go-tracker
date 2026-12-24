'use client';

import Link from 'next/link';
import { Pill, RouteBadge, Skeleton, vehicleWord } from '@/components/ui/primitives';
import { Roll } from '@/components/ui/Roll';
import type { Commute } from '@/lib/client/commutes';
import { useTicker, useTransit } from '@/lib/client/useTransit';
import { type CommuteCheck, type Occurrence, shortName } from '@/lib/transit/commuteRules';
import { endOnce } from '@/lib/transit/platformRules';
import { dayLabel, formatClock, formatClockParts, formatCountdown } from '@/lib/transit/time';

/** Drawn, not `line-through`, which does not reach the rolling digits. */
const STRUCK =
  'relative text-faint after:absolute after:inset-x-0 after:top-1/2 after:h-0.5 after:rounded-full after:bg-current';

type Answer = (Occurrence & { check: CommuteCheck }) | null;

/** One usual trip and how the next one is doing: what the alert would say. */
export function CommuteCard({ commute, children }: { commute: Commute; children?: React.ReactNode }) {
  const now = useTicker(15_000);
  const query = new URLSearchParams({
    from: commute.from,
    to: commute.to,
    time: commute.time,
    days: commute.days.join(''),
    services: commute.services.join(','),
  });
  const { data, loading, error } = useTransit<Answer>(`/api/transit/commute?${query}`, {
    intervalMs: 60_000,
  });

  const check = data?.check;
  const on = check ? !['cancelled', 'absent'].includes(check.state) : true;
  const day = check ? dayLabel(check.departs, now) : '';
  const soon = check && on && !day && Date.parse(check.expected) - now < 90 * 60_000;
  const time = formatClockParts(check?.expected);

  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[18px] leading-tight font-semibold">
          {shortName(commute.fromName)} <span className="text-faint">→</span> {shortName(commute.toName)}
        </span>

        {!check ? (
          loading ? (
            <Skeleton className="mt-2 h-5 w-40" />
          ) : (
            <span className="mt-1 block text-small text-muted">
              {error ? 'Could not check this trip right now.' : 'Nothing coming up.'}
            </span>
          )
        ) : (
          <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-small text-muted">
            {check.service ? (
              <RouteBadge
                code={check.service}
                color={check.routeColor}
                type={check.vehicleType ?? 'unknown'}
                className="h-5 shrink-0"
              />
            ) : null}
            <Status check={check} day={day} soon={Boolean(soon)} />
            {check.arrives && on ? <span className="tabular">in at {formatClock(check.arrives)}</span> : null}
          </span>
        )}

        {check ? <Detail check={check} day={day} /> : null}
      </span>

      {check && check.state !== 'unknown' ? (
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span
            className={`tabular text-[24px] leading-none font-semibold whitespace-nowrap ${on ? '' : STRUCK}`}
          >
            <Roll value={time.time} />
            <span className="ml-0.5 text-tiny font-medium text-faint">{time.suffix.replace(/\./g, '')}</span>
          </span>
          <span className="tabular text-small leading-none text-muted">
            {soon ? `in ${formatCountdown(check.expected, now).toLowerCase()}`.replace('in now', 'now') : day || 'today'}
          </span>
          {check.platform && on ? (
            <span
              className="tabular rounded-md px-1.5 py-1 text-tiny leading-none font-semibold"
              style={{ background: 'var(--platform-bg)', color: 'var(--platform-fg)' }}
            >
              {check.platform}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );

  const row = 'flex min-h-[76px] items-start gap-4 px-4 py-3.5';
  return (
    <article className="overflow-hidden rounded-2xl border bg-[var(--bg-elevated)] hairline">
      {check?.tripId && on ? (
        <Link href={`/trips/${encodeURIComponent(check.tripId)}`} className={`${row} hover:bg-[var(--bg-hover)]`}>
          {body}
        </Link>
      ) : (
        <div className={row}>{body}</div>
      )}
      {children}
    </article>
  );
}

function Status({ check, day, soon }: { check: CommuteCheck; day: string; soon: boolean }) {
  switch (check.state) {
    case 'late':
      return <Pill tone="warn">{check.delayMinutes} min late</Pill>;
    case 'cancelled':
      return <Pill tone="bad">{check.cancelledFrom ? 'Connection cancelled' : 'Cancelled'}</Pill>;
    case 'absent':
      return <Pill tone="bad">Not running {day || 'today'}</Pill>;
    case 'ontime':
      return <Pill tone="ok">On time</Pill>;
    case 'clear':
      // Hours ahead there is nothing to report either way, so nothing is claimed.
      return soon ? <Pill tone="ok">No delays reported</Pill> : <Pill>Scheduled</Pill>;
    case 'unchecked':
      return <Pill>Timetable only</Pill>;
    default:
      return <Pill>Timetable not loaded yet</Pill>;
  }
}

/** The line that only appears when something needs explaining. */
function Detail({ check, day }: { check: CommuteCheck; day: string }) {
  const word = vehicleWord(check.vehicleType);
  const next = check.next
    ? `Next: ${formatClock(check.next.departs)}, in at ${formatClock(check.next.arrives)}.`
    : 'Nothing else is listed soon after it.';
  const text =
    check.state === 'cancelled'
      ? `${check.cancelledFrom ? `The part from ${shortName(check.cancelledFrom)} is not running. ` : ''}${next}`
      : check.state === 'absent'
        ? `It is not in the timetable ${day ? 'that day' : 'today'}. ${next}`
        : check.missedAt
          ? `You will probably miss the change at ${shortName(check.missedAt)}.`
          : check.state === 'late'
            ? `Timetabled for ${formatClock(check.departs)}.`
            : check.moved
              ? `Your usual ${word} leaves at this time ${day || 'today'}.`
              : null;
  return text ? <span className="mt-2 block text-small text-muted">{endOnce(text)}</span> : null;
}
