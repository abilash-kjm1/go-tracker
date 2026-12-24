'use client';

import clsx from 'clsx';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { watchPlatforms } from '@/lib/client/platformAlert';
import { useDialog } from '@/lib/client/useDialog';
import { type PlatformPopupData, platformNumber } from '@/lib/transit/platformRules';

/** Dispatch with a PlatformPopupData as detail to put one up by hand. */
const SHOW_EVENT = 'gotracker:platform-popup';
/** A commute and a bell on the same train are two alerts and one piece of news. */
const SAME_NEWS_MS = 10 * 60_000;

const newsKey = (n: PlatformPopupData) =>
  `${n.tripId ?? n.tripNumber}:${n.say}:${n.say === 'cancelled' ? '' : n.platform}`;

/**
 * Platform news, while the app is in front of the rider.
 *
 * It stays until it is answered. A line that slides away by itself is right for
 * "saved", and wrong for "your train is on the other side of the station".
 */
export function PlatformPopup() {
  const router = useRouter();
  const [queue, setQueue] = useState<PlatformPopupData[]>([]);
  const seen = useRef(new Map<string, number>());
  const panel = useRef<HTMLDivElement>(null);
  const answer = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const show = (news: PlatformPopupData) => {
      const key = newsKey(news);
      if (Date.now() - (seen.current.get(key) ?? 0) < SAME_NEWS_MS) return;
      seen.current.set(key, Date.now());
      const about = news.tripId ?? news.tripNumber;
      // The newest word on a train replaces one that has not been read yet.
      setQueue((q) => [...q.filter((n) => (n.tripId ?? n.tripNumber) !== about), news]);
      try {
        navigator.vibrate?.([220, 120, 220]);
      } catch {
        // No vibration here, which is every iPhone.
      }
    };
    const byHand = (event: Event) => show((event as CustomEvent<PlatformPopupData>).detail);
    window.addEventListener(SHOW_EVENT, byHand);
    const stop = watchPlatforms(show);
    return () => {
      stop();
      window.removeEventListener(SHOW_EVENT, byHand);
    };
  }, []);

  const news = queue[0];
  const close = useCallback(() => setQueue((q) => q.slice(1)), []);
  useDialog(Boolean(news), close, panel, { initialFocus: answer });

  if (!news) return null;

  const cancelled = news.say === 'cancelled';
  const now = cancelled ? '' : platformNumber(news.platform);
  const was = news.say === 'changed' ? platformNumber(news.from) : '';
  const heading = { changed: 'Platform changed', posted: 'Your platform is up', cancelled: 'Cancelled' }[news.say];
  const lamp = { changed: '#ffc857', posted: '#6fe0a3', cancelled: '#ff7b6e' }[news.say];

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center px-5">
      <div className="pp-veil absolute inset-0" onClick={close} aria-hidden />
      <div key={newsKey(news)} className="pp-hang relative w-full max-w-[340px]">
        <span aria-hidden className="pp-cord absolute bottom-full left-[18%]" />
        <span aria-hidden className="pp-cord absolute right-[18%] bottom-full" />

        <div
          ref={panel}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="pp-heading"
          aria-describedby="pp-body"
          tabIndex={-1}
          className="pp-sign rounded-3xl px-5 pt-5 pb-4 text-center outline-none"
        >
          <p id="pp-heading" className="flex items-center justify-center gap-3 text-[17px] font-semibold">
            <span aria-hidden className="pp-lamp size-3 rounded-full" style={{ '--lamp': lamp } as React.CSSProperties} />
            {heading}
          </p>

          <div id="pp-body">
            {cancelled ? (
              <p className="mt-6 mb-1 font-display text-[34px] leading-tight font-semibold">Not running</p>
            ) : (
              <>
                <p className="sr-only">
                  {news.platform}
                  {was ? `, not ${was}` : ''}.
                </p>
                <div aria-hidden className="mt-4 flex flex-col items-center">
                  <span className="text-small text-[#adc0d8]">{now.length > 2 ? 'Platforms' : 'Platform'}</span>
                  <Flap from={was || '–'} to={now} />
                  <span className={clsx('pp-after mt-3 text-ui text-[#adc0d8]', !was && 'invisible')}>
                    was <span className="font-semibold text-white">{was || '0'}</span>
                  </span>
                </div>
              </>
            )}
            <p className="mt-3 text-[17px] leading-snug font-semibold">{news.service}</p>
            <p className="mt-0.5 text-small text-[#adc0d8]">from {news.where}</p>
          </div>

          <div className="mt-5 flex gap-2">
            <button
              type="button"
              onClick={() => {
                close();
                router.push(news.url);
              }}
              className="min-h-12 flex-1 rounded-2xl bg-white/10 px-3 text-ui font-semibold hover:bg-white/15"
            >
              See trip
            </button>
            <button
              ref={answer}
              type="button"
              onClick={close}
              className="min-h-12 flex-1 rounded-2xl bg-white px-3 text-ui font-bold text-[#0c2340]"
            >
              Got it
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One split-flap tile, turning once from the old value to the new. */
function Flap({ from, to }: { from: string; to: string }) {
  const long = Math.max(from.length, to.length);
  return (
    <span
      className="pp-tile tabular mt-2 font-display font-bold"
      style={{ fontSize: long > 5 ? 44 : long > 2 ? 60 : 104 }}
    >
      <span className="pp-size">{from}</span>
      <span className="pp-size">{to}</span>
      <span className="pp-half pp-top">
        <span>{to}</span>
      </span>
      <span className="pp-half pp-bottom">
        <span>{from}</span>
      </span>
      <span className="pp-half pp-top pp-fold-top">
        <span>{from}</span>
      </span>
      <span className="pp-half pp-bottom pp-fold-bottom">
        <span>{to}</span>
      </span>
    </span>
  );
}
