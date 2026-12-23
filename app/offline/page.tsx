import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Offline' };

export default function OfflinePage() {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3 px-6 pt-safe-24 text-center">
      <span
        aria-hidden
        className="grid size-14 place-items-center rounded-2xl bg-[var(--bg-sunken)] text-[var(--fg-muted)]"
      >
        <svg viewBox="0 0 20 20" className="size-7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M2.5 8a11 11 0 0 1 15 0M5.3 11a7 7 0 0 1 9.4 0M8.1 13.9a3 3 0 0 1 3.8 0M3.5 3.5l13 13" />
        </svg>
      </span>
      <h1 className="text-2xl font-semibold tracking-tight">You&rsquo;re offline.</h1>
      <p className="text-body text-muted">
        Showing the latest available information. Nothing on screen is live until you reconnect.
      </p>
      <Link
        href="/"
        className="mt-3 inline-flex min-h-12 items-center rounded-2xl bg-[var(--accent)] px-5 font-semibold text-[var(--accent-fg)]"
      >
        Try again
      </Link>
    </div>
  );
}
