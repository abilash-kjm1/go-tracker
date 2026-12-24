'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CommuteCard } from './CommuteCard';
import { useCommutes } from '@/lib/client/commutes';

const HIDE_KEY = 'gotracker:commute-hint:v1';

/**
 * The usual trip on the home screen: the next one or two, soonest first.
 *
 * Before one is saved, a single line offers it, and goes for good when it is
 * waved away. Not everybody who opens this app has a commute.
 */
export function HomeCommute() {
  const { commutes, ready } = useCommutes();
  const [hint, setHint] = useState(false);
  useEffect(() => {
    try {
      setHint(!localStorage.getItem(HIDE_KEY));
    } catch {
      setHint(false);
    }
  }, []);

  if (!ready) return null;

  if (commutes.length === 0) {
    if (!hint) return null;
    return (
      <div className="mt-2 flex items-center rounded-2xl border bg-[var(--bg-elevated)] hairline">
        <Link href="/commute" className="min-w-0 flex-1 py-3 pl-4">
          <span className="block text-ui font-semibold">Take the same trip most days?</span>
          <span className="block text-small text-muted">Get told before you leave if it is late or cancelled.</span>
        </Link>
        <button
          type="button"
          aria-label="Do not show this"
          onClick={() => {
            setHint(false);
            try {
              localStorage.setItem(HIDE_KEY, '1');
            } catch {
              // It will be back next time, which is no great harm.
            }
          }}
          className="grid size-12 shrink-0 place-items-center text-faint"
        >
          <svg viewBox="0 0 24 24" className="size-4" fill="none" aria-hidden>
            <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    );
  }

  return (
    <section className="mt-6">
      <div className="flex items-baseline justify-between px-1 pb-2">
        <h2 className="section-title">My commute</h2>
        <Link href="/commute" className="-my-2 py-2 text-small font-semibold text-[var(--accent-ink)]">
          {commutes.length > 2 ? `All ${commutes.length}` : 'Edit'}
        </Link>
      </div>
      <div className="space-y-2">
        {commutes.slice(0, 2).map((commute) => (
          <CommuteCard key={commute.id} commute={commute} />
        ))}
      </div>
    </section>
  );
}
