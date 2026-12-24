'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CommuteCard } from './CommuteCard';
import { type CommuteDraft, CommuteForm } from './CommuteForm';
import { EmptyState } from '@/components/ui/primitives';
import { type Commute, removeCommute, syncCommutes, useCommuteAlert, useCommutes } from '@/lib/client/commutes';
import { MAX_COMMUTES, describeDays, shortName } from '@/lib/transit/commuteRules';
import type { TransitStop } from '@/lib/transit/types';

type Mode = { kind: 'list' } | { kind: 'new'; draft?: CommuteDraft } | { kind: 'edit'; commute: Commute };

export function CommuteScreen({ stops, draft }: { stops: TransitStop[]; draft?: CommuteDraft }) {
  const { commutes, ready } = useCommutes();
  const [mode, setMode] = useState<Mode>(draft ? { kind: 'new', draft } : { kind: 'list' });
  const [saved, setSaved] = useState<{ commute: Commute; problem: string | null } | null>(null);

  useEffect(() => {
    void syncCommutes();
  }, []);

  const go = (next: Mode) => {
    setMode(next);
    setSaved(null);
    window.scrollTo({ top: 0 });
  };

  const full = commutes.length >= MAX_COMMUTES;
  const adding = mode.kind === 'new' && !full;
  // The way home, offered once: most people who go somewhere come back.
  const back =
    saved &&
    !full &&
    commutes.some((c) => c.id === saved.commute.id) &&
    !commutes.some((c) => c.from === saved.commute.to && c.to === saved.commute.from)
      ? saved.commute
      : null;

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-safe pb-10">
      <header className="clear-dangle pr-dangle flex flex-col justify-center pt-6 pb-4">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight">
          {adding ? 'Add a commute' : mode.kind === 'edit' ? 'Edit commute' : 'My commute'}
        </h1>
        <p className="mt-1 text-small text-muted">
          One message before you leave: on time, late or cancelled.
        </p>
      </header>

      {adding || mode.kind === 'edit' ? (
        <CommuteForm
          // A fresh form for each one, so nothing carries over from the last.
          key={mode.kind === 'edit' ? mode.commute.id : `new-${mode.draft?.from ?? ''}`}
          stops={stops}
          editing={mode.kind === 'edit' ? mode.commute : undefined}
          draft={mode.kind === 'new' ? mode.draft : undefined}
          onCancel={commutes.length ? () => go({ kind: 'list' }) : undefined}
          onDone={(commute, problem) => {
            go({ kind: 'list' });
            setSaved({ commute, problem });
            // So a reload does not open the form on the same trip again.
            window.history.replaceState(null, '', '/commute');
          }}
        />
      ) : (
        <div className="space-y-3">
          {saved?.problem ? (
            <p
              role="alert"
              className="rounded-2xl px-4 py-3 text-small"
              style={{ background: 'var(--status-delayed-bg)', color: 'var(--status-delayed-fg)' }}
            >
              Saved, but not everything is set. {saved.problem}
            </p>
          ) : null}

          {ready && commutes.length === 0 ? (
            <EmptyState
              title="Save the trip you always take"
              body="Pick the train or bus and the days. Before you leave, you get a message saying whether it is running on time."
              action={
                <button
                  type="button"
                  onClick={() => go({ kind: 'new' })}
                  className="mt-2 min-h-12 rounded-2xl px-6 text-ui font-bold"
                  style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  Add a commute
                </button>
              }
            />
          ) : null}

          {commutes.map((commute) => (
            <CommuteCard key={commute.id} commute={commute}>
              <Footer commute={commute} onEdit={() => go({ kind: 'edit', commute })} />
            </CommuteCard>
          ))}

          {back ? (
            <button
              type="button"
              onClick={() => go({ kind: 'new', draft: { from: back.to, to: back.from, time: '17:00' } })}
              className="flex min-h-12 w-full items-center justify-center rounded-2xl text-ui font-bold"
              style={{ background: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              Add the trip back from {shortName(back.toName)}
            </button>
          ) : null}

          {commutes.length > 0 && !full ? (
            <button
              type="button"
              onClick={() => go({ kind: 'new' })}
              className="flex min-h-12 w-full items-center justify-center rounded-2xl border text-ui font-semibold text-[var(--accent-ink)] hairline"
            >
              Add {back ? 'a different' : 'another'} commute
            </button>
          ) : null}
          {full ? (
            <p className="px-1 text-small text-muted">
              That is all {MAX_COMMUTES}. Remove one to add another.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function Footer({ commute, onEdit }: { commute: Commute; onEdit: () => void }) {
  const alert = useCommuteAlert(commute);
  const [asking, setAsking] = useState(false);
  const button = 'min-h-11 shrink-0 rounded-lg px-2.5 text-small font-semibold';

  return (
    <div className="flex flex-wrap items-center gap-x-1 border-t px-4 py-1 hairline">
      <p className="min-w-0 flex-1 py-2 text-small text-muted">
        <span className="capitalize">{describeDays(commute.days).slice(0, 1)}</span>
        {describeDays(commute.days).slice(1)}
        {' · '}
        {alert === 'on' ? (
          `message ${commute.lead === 60 ? '1 hour' : `${commute.lead} min`} before`
        ) : alert === 'off' ? (
          'no message'
        ) : (
          <Link href="/more" className="font-semibold text-warn-500 underline underline-offset-2">
            message not set up
          </Link>
        )}
      </p>
      {asking ? (
        <>
          <button type="button" onClick={() => setAsking(false)} className={`${button} text-muted`}>
            Keep
          </button>
          <button
            type="button"
            onClick={() => void removeCommute(commute)}
            className={button}
            style={{ color: 'var(--status-disruption-fg)' }}
          >
            Remove it
          </button>
        </>
      ) : (
        <>
          <button type="button" onClick={onEdit} className={`${button} text-[var(--accent-ink)]`}>
            Edit
          </button>
          <button type="button" onClick={() => setAsking(true)} className={`${button} text-muted`}>
            Remove
          </button>
        </>
      )}
    </div>
  );
}
