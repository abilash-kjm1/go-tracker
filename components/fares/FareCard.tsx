'use client';

import clsx from 'clsx';
import { useId } from 'react';
import { Roll } from '@/components/ui/Roll';
import { Skeleton } from '@/components/ui/primitives';
import { useRider } from '@/lib/client/rider';
import { useTransit } from '@/lib/client/useTransit';
import {
  RIDERS,
  type Rider,
  dollars,
  isWeekend,
  quoteFor,
  ticketUrl,
  weekendPass,
} from '@/lib/transit/fares';

/** The thing about each discount that costs a rider money if nobody says it. */
const GOOD_TO_KNOW: Record<Rider, string> = {
  adult: 'Tapping a credit or debit card costs the same as PRESTO.',
  senior: 'Set the senior fare on your PRESTO card first.',
  youth: 'Set the youth fare on your PRESTO card first. E-tickets are adult price.',
  student: 'Set the student fare on your PRESTO card first. E-tickets are adult price.',
};

/**
 * What the trip costs, tapping or buying online, and the way to buy it.
 *
 * One card for the whole search and not a price on every journey: GO charges
 * for the two ends of a trip, so every journey between them costs the same, and
 * eight copies of one number would look like something to compare.
 */
export function FareCard({
  from,
  to,
  when,
  className,
}: {
  from: string;
  to: string;
  /** The day of travel, for the weekend pass. */
  when?: string | number;
  className?: string;
}) {
  const [rider, setRider] = useRider();
  const group = useId();
  const { data, loading } = useTransit<{ adultCents: number | null }>(
    `/api/transit/fare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );

  if (loading && !data) return <Skeleton className={clsx('h-[254px] rounded-2xl', className)} />;

  const quote = data?.adultCents ? quoteFor(data.adultCents, rider) : null;
  const saving = quote ? quote.ticket - quote.presto : 0;
  const pass = quote ? weekendPass(quote, isWeekend(when ?? Date.now())) : null;

  return (
    <section
      aria-label="Fare"
      className={clsx('overflow-hidden rounded-2xl border bg-[var(--bg-elevated)] hairline', className)}
    >
      {quote ? (
        <>
          <fieldset className="px-3 pt-3">
            <legend className="sr-only">Who is travelling</legend>
            <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--bg-sunken)] p-1">
              {RIDERS.map((r) => (
                <label
                  key={r.id}
                  className={clsx(
                    'focus-ring-host relative flex min-h-11 cursor-pointer items-center justify-center rounded-lg text-small font-semibold transition-colors',
                    'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--focus-ring)]',
                    rider === r.id
                      ? 'bg-[var(--bg-raised)] text-[var(--accent-ink)] shadow-sm'
                      : 'text-muted',
                  )}
                >
                  <input
                    type="radio"
                    name={group}
                    value={r.id}
                    checked={rider === r.id}
                    onChange={() => setRider(r.id)}
                    aria-label={`${r.label}, ${r.who}`}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  />
                  {r.label}
                </label>
              ))}
            </div>
          </fieldset>

          {/* Drawn as a ticket torn down the middle: one trip, two ways to pay. */}
          <div className="board relative mx-3 mt-3 grid grid-cols-2 rounded-xl" aria-live="polite">
            <Price label="PRESTO" cents={quote.presto}>
              {saving > 0 ? (
                <span className="font-semibold text-[var(--board-live)]">Save {dollars(saving)}</span>
              ) : (
                'Tap on and off'
              )}
            </Price>
            <Price label="E-ticket" cents={quote.ticket} className="border-l-2 border-dashed border-[var(--board-rule)]">
              Buy online
            </Price>
            <Notch className="-top-2" />
            <Notch className="-bottom-2" />
          </div>
        </>
      ) : (
        <p className="px-4 pt-3.5 text-small text-muted">
          We don’t have a price for this trip. GO’s ticket page will show it.
        </p>
      )}

      <div className="p-3">
        {pass ? (
          <p
            className="mb-3 rounded-xl px-3 py-2.5 text-small"
            style={{ background: 'var(--status-live-bg)', color: 'var(--status-live-fg)' }}
          >
            <strong className="font-semibold">$10 Weekend Day Pass:</strong>{' '}
            {pass === 'one-way'
              ? 'cheaper than this trip one way, and it covers all your GO trips that day.'
              : 'cheaper if you come back the same day, and it covers all your GO trips.'}{' '}
            It is on the same ticket page.
          </p>
        ) : null}

        <a
          href={ticketUrl(from, to, rider)}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-ui font-bold"
          style={{ background: 'var(--accent-soft)', color: 'var(--accent-ink)' }}
        >
          {quote ? 'Buy e-ticket from GO Transit' : 'See the price at GO Transit'}
          <OutGlyph />
          <span className="sr-only">, opens gotransit.com</span>
        </a>

        {quote ? (
          <details className="group mt-1 px-1 text-tiny leading-relaxed text-muted">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
              <span>One way. {GOOD_TO_KNOW[rider]}</span>
              <span className="shrink-0 font-semibold text-[var(--accent-ink)]">
                <span className="group-open:hidden">More</span>
                <span className="hidden group-open:inline">Less</span>
              </span>
            </summary>
            <ul className="list-disc space-y-1 pb-1 pl-4">
              <li>Kids 12 and under ride free.</li>
              <li>
                With PRESTO, changing to or from the TTC and most local transit is free or cheaper. With an
                e-ticket it is not.
              </li>
              <li>PRESTO gets cheaper still after 30 to 35 trips in a month.</li>
              <li>You pay GO Transit, not this app, and GO’s price is the final one.</li>
            </ul>
          </details>
        ) : null}
      </div>
    </section>
  );
}

function Price({
  label,
  cents,
  className,
  children,
}: {
  label: string;
  cents: number;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={clsx('px-4 py-3.5', className)}>
      <p className="text-small font-medium text-[var(--board-muted)]">{label}</p>
      <p className="tabular mt-1.5 font-display text-[34px] leading-none font-semibold">
        <Roll value={dollars(cents)} />
      </p>
      <p className="mt-2 text-small text-[var(--board-muted)]">{children}</p>
    </div>
  );
}

/** The bite out of the edge where a ticket tears, in the colour behind it. */
function Notch({ className }: { className: string }) {
  return (
    <span
      aria-hidden
      className={clsx('absolute left-1/2 size-4 -translate-x-1/2 rounded-full bg-[var(--bg-elevated)]', className)}
    />
  );
}

function OutGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" aria-hidden>
      <path
        d="M8 16 17 7m0 0H9.5M17 7v7.5"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
