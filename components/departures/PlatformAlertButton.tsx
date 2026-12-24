'use client';

import clsx from 'clsx';
import { usePlatformAlert, type PlatformAlertTarget } from '@/lib/client/platformAlert';

/**
 * Asks to be told this trip's platform, and of any change to it.
 *
 * Before one is posted it stands where the number will be. Afterwards it is a
 * small bell beside the countdown: by then the number is what matters, and the
 * bell is there for whoever has been moved before.
 */
export function PlatformAlertButton({
  target,
  posted = false,
}: {
  target: PlatformAlertTarget;
  posted?: boolean;
}) {
  const { state, durable, watch, stop } = usePlatformAlert(target);

  // Blocked is explained once, under More, with the way out. A dead bell on
  // every card of the board only made the board harder to read.
  if (state === 'unsupported' || state === 'blocked') return null;

  const watching = state === 'watching';
  const name = target.service ?? `train ${target.tripNumber}`;
  const label = posted
    ? watching
      ? `Stop watching the platform for ${name}`
      : `Tell me if the platform for ${name} changes`
    : watching
      ? `Stop waiting for the platform for ${name}`
      : `Tell me when the platform for ${name} is posted`;

  return (
    <span className={posted ? 'flex' : 'mt-1 flex flex-col items-center gap-0.5'}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={watching}
        title={label}
        onClick={(event) => {
          // The card is a link to the trip; the bell is not.
          event.preventDefault();
          event.stopPropagation();
          void (watching ? stop() : watch());
        }}
        disabled={state === 'asking'}
        className={clsx(
          'relative grid place-items-center rounded-full after:absolute',
          posted
            ? 'size-5 after:-inset-3'
            : watching
              ? 'size-8 bg-[var(--accent)] text-[var(--accent-fg)] after:-inset-1.5'
              : 'size-8 border text-[var(--fg-faint)] hairline after:-inset-1.5',
        )}
        style={posted ? { color: watching ? 'var(--platform-fg)' : 'var(--platform-label)' } : undefined}
      >
        <BellIcon filled={watching} solid={posted} />
      </button>
      {watching && !durable ? (
        <span className="text-center text-micro leading-tight text-[var(--color-warn-500)]">
          not saved
        </span>
      ) : null}
    </span>
  );
}

function BellIcon({ filled, solid }: { filled: boolean; solid: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="size-[15px]" fill="none" aria-hidden>
      <path
        d="M12 3a6 6 0 0 0-6 6v3.6L4.6 15.4A1 1 0 0 0 5.5 17h13a1 1 0 0 0 .9-1.6L18 12.6V9a6 6 0 0 0-6-6Z"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
        fill={filled ? 'currentColor' : 'none'}
        fillOpacity={filled ? (solid ? 1 : 0.25) : 0}
      />
      <path d="M10 20a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}
