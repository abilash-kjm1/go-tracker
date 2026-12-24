'use client';

import clsx from 'clsx';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { VehicleGlyph } from '@/components/ui/primitives';
import { watchPlatforms } from '@/lib/client/platformAlert';
import { putAway } from '@/lib/client/notify';
import { watchStops } from '@/lib/client/stopAlerts';
import { useDialog } from '@/lib/client/useDialog';
import { type PlatformPopupData, platformNumber } from '@/lib/transit/platformRules';
import type { StopPopupData } from '@/lib/transit/stopRules';

type News = PlatformPopupData | StopPopupData;

/** Dispatch with a PlatformPopupData or StopPopupData as detail to put one up by hand. */
const SHOW_EVENT = 'gotracker:popup';
/** A commute and a bell on the same train are two alerts and one piece of news. */
const SAME_NEWS_MS = 10 * 60_000;

const isStop = (n: News): n is StopPopupData => 'kind' in n && n.kind === 'stop';
/** What it is about. The newest word on that replaces one not read yet. */
const subject = (n: News) => (isStop(n) ? `stop:${n.tripId}:${n.stopId}` : `${n.tripId ?? n.tripNumber}`);
const newsKey = (n: News) =>
  `${subject(n)}:${isStop(n) ? n.step : `${n.say}:${n.say === 'cancelled' ? '' : n.platform}`}`;

/**
 * Platform news and stop alerts, while the app is in front of the rider.
 *
 * It stays until it is answered. A line that slides away by itself is right for
 * "saved", and wrong for "your train is on the other side of the station" or
 * "get off here".
 */
export function AlertPopup() {
  const router = useRouter();
  const [queue, setQueue] = useState<News[]>([]);
  const seen = useRef(new Map<string, number>());
  const panel = useRef<HTMLDivElement>(null);
  const answer = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const show = (news: News) => {
      const key = newsKey(news);
      if (Date.now() - (seen.current.get(key) ?? 0) < SAME_NEWS_MS) return;
      seen.current.set(key, Date.now());
      const rest = (q: News[]) => q.filter((n) => subject(n) !== subject(news));
      // The doors are opening on this one; anything else can wait its turn.
      const urgent = isStop(news) && news.step !== 'soon';
      setQueue((q) => (urgent ? [news, ...rest(q)] : [...rest(q), news]));
      try {
        navigator.vibrate?.(urgent ? [400, 150, 400, 150, 400] : [220, 120, 220]);
      } catch {
        // No vibration here, which is every iPhone.
      }
    };
    const byHand = (event: Event) => show((event as CustomEvent<News>).detail);
    window.addEventListener(SHOW_EVENT, byHand);
    const stopPlatforms = watchPlatforms(show);
    const stopStops = watchStops(show);
    return () => {
      stopPlatforms();
      stopStops();
      window.removeEventListener(SHOW_EVENT, byHand);
    };
  }, []);

  const news = queue[0];
  const close = useCallback(() => {
    // Answered here, so it need not go on waiting in the tray.
    if (news?.tag) void putAway(news.tag);
    setQueue((q) => q.slice(1));
  }, [news]);
  useDialog(Boolean(news), close, panel, { initialFocus: answer });

  if (!news) return null;

  const stop = isStop(news);
  const look = stop ? (news.step === 'soon' ? 'pp-soon' : 'pp-now') : '';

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
          className={clsx('pp-sign rounded-3xl px-5 pt-5 pb-4 text-center outline-none', look)}
        >
          {stop ? <StopFace news={news} /> : <PlatformFace news={news} />}

          <div className="mt-5 flex gap-2">
            <button
              type="button"
              onClick={() => {
                close();
                router.push(news.url);
              }}
              className="pp-second min-h-12 flex-1 rounded-2xl px-3 text-ui font-semibold"
            >
              See trip
            </button>
            <button
              ref={answer}
              type="button"
              onClick={close}
              className="pp-first min-h-12 flex-1 rounded-2xl px-3 text-ui font-bold"
            >
              Got it
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Heading({ lamp, children }: { lamp: string; children: React.ReactNode }) {
  return (
    <p id="pp-heading" className="flex items-center justify-center gap-3 text-[17px] font-semibold">
      <span aria-hidden className="pp-lamp size-3 rounded-full" style={{ '--lamp': lamp } as React.CSSProperties} />
      {children}
    </p>
  );
}

function PlatformFace({ news }: { news: PlatformPopupData }) {
  const cancelled = news.say === 'cancelled';
  const now = cancelled ? '' : platformNumber(news.platform);
  const was = news.say === 'changed' ? platformNumber(news.from) : '';
  const heading = { changed: 'Platform changed', posted: 'Your platform is up', cancelled: 'Cancelled' }[news.say];
  const lamp = { changed: '#ffc857', posted: '#6fe0a3', cancelled: '#ff7b6e' }[news.say];

  return (
    <>
      <Heading lamp={lamp}>{heading}</Heading>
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
    </>
  );
}

/**
 * Amber to get ready, red to get off: the colour says which of the two it is
 * from across a carriage, before a word has been read.
 */
function StopFace({ news }: { news: StopPopupData }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, []);

  const due = Date.parse(news.dueAt ?? '');
  const minutes = Number.isFinite(due) ? Math.max(0, Math.round((due - now) / 60_000)) : (news.minutes ?? 0);
  const { step, role, live, vehicle } = news;
  const soon = step === 'soon';
  const long = news.stop.length > 13;

  const heading = !live && !soon
    ? 'Due about now'
    : {
        soon: { alight: 'Get ready', change: 'Get ready to change', mark: 'Coming up' },
        next: { alight: 'Get off at the next stop', change: 'Change at the next stop', mark: 'Next stop' },
        here: { alight: 'Get off now', change: 'Change here now', mark: 'Here now' },
        passed: { alight: 'You have passed your stop', change: 'You have passed your change', mark: 'Just left' },
      }[step][role];

  const why =
    step === 'passed' && role !== 'mark'
      ? 'If you are still on board, get off at the next stop.'
      : role === 'change'
        ? `Change here for ${news.then ? `the ${news.then}` : 'your connection'}`
        : role === 'mark'
          ? 'The stop you marked'
          : 'This is your stop';

  return (
    <>
      <Heading lamp={soon ? '#7a4a00' : '#ffffff'}>{heading}</Heading>
      <div id="pp-body">
        {soon ? (
          <div className="mt-4 flex items-center justify-center gap-3">
            <Flap key={minutes} from={`${minutes + 1}`} to={`${minutes}`} size={76} />
            <span className="text-left text-[17px] leading-tight font-semibold">
              min
              <br />
              to go
            </span>
          </div>
        ) : null}

        <p
          className={clsx(
            'font-display leading-[1.05] font-bold text-balance',
            soon ? 'mt-4' : 'mt-5',
            long ? 'text-[34px]' : 'text-[44px]',
          )}
        >
          {news.stop}
        </p>
        <p className="mt-2 text-[17px] leading-snug font-semibold">{why}</p>

        {live && step !== 'passed' ? <Approach news={news} /> : null}

        <p className="pp-quiet mt-3 text-small">
          {!live
            ? `Going by the timetable. GO is not showing where the ${vehicle} is.`
            : step === 'next'
              ? `${news.service} · ${minutes ? `about ${minutes} min away` : 'almost there'}`
              : news.service}
        </p>
      </div>
    </>
  );
}

/** The last of the line: where the vehicle is, what comes first, and your stop. */
function Approach({ news }: { news: StopPopupData }) {
  const here = news.step === 'here';
  const hidden = news.between - news.before.length;
  const label = here
    ? 'The vehicle is at your stop.'
    : news.between
      ? `${news.between} stop${news.between === 1 ? '' : 's'} first: ${hidden > 0 ? `${hidden} more, then ` : ''}${news.before.join(', ')}.`
      : 'No other stops first.';
  return (
    <div className="mt-5">
      <p className="sr-only">{label}</p>
      <div aria-hidden className={clsx('pp-line', here && 'pp-line-here')}>
        <span className="pp-ride">
          <VehicleGlyph type={news.vehicle} className="size-5" />
        </span>
        {here ? null : news.before.map((name) => (
          <span key={name} className="pp-stop">
            <i />
            <b>{name}</b>
          </span>
        ))}
        <span className="pp-stop pp-mine">
          <i />
          <b>{news.stop}</b>
        </span>
      </div>
    </div>
  );
}

/** One split-flap tile, turning once from the old value to the new. */
function Flap({ from, to, size }: { from: string; to: string; size?: number }) {
  const long = Math.max(from.length, to.length);
  return (
    <span
      className="pp-tile tabular mt-2 font-display font-bold"
      style={{ fontSize: size ?? (long > 5 ? 44 : long > 2 ? 60 : 104) }}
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
