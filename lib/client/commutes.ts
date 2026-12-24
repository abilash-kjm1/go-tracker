'use client';

import { useCallback, useEffect, useState } from 'react';
import { type CommutePlan, nextOccurrence } from '@/lib/transit/commuteRules';
import { enablePush, pushSupport } from './pushDevice';

/**
 * A rider's usual trips, kept on their phone.
 *
 * The phone's copy is the one that counts, so the card on the home screen works
 * with no permission and no server memory at all. The server gets a copy only
 * to be able to speak first, and is sent it again whenever it might have lost
 * it: a push address the browser renewed takes every standing alert with it,
 * and nobody would find out until the morning nothing came.
 */

export interface Commute extends CommutePlan {
  /** The rider wants to be told. */
  alerts: boolean;
  /** The push address the server last accepted this for, and when. */
  held?: { endpoint: string; at: number };
}

const KEY = 'gotracker:commutes:v1';
const EVENT = 'gotracker:commutes-changed';
/** Sent again this often even if nothing seems to have changed. */
const RESEND_MS = 24 * 60 * 60_000;

function read(): Commute[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function write(list: Commute[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    return false;
  }
  window.dispatchEvent(new CustomEvent(EVENT));
  return true;
}

const patch = (id: string, change: Partial<Commute>) =>
  write(read().map((c) => (c.id === id ? { ...c, ...change } : c)));

/** Every saved commute, the one coming up soonest first. */
export function useCommutes(): { commutes: Commute[]; ready: boolean } {
  const [state, setState] = useState<{ commutes: Commute[]; ready: boolean }>({ commutes: [], ready: false });
  useEffect(() => {
    const sync = () => {
      const now = Date.now();
      const when = (c: Commute) => nextOccurrence(c, now)?.departs ?? Infinity;
      setState({ commutes: read().sort((a, b) => when(a) - when(b)), ready: true });
    };
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return state;
}

export const newCommuteId = () => Math.random().toString(36).slice(2, 10).padEnd(6, '0');

async function subscription(): Promise<PushSubscription | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

const request = (method: 'POST' | 'DELETE', body: unknown) =>
  fetch('/api/push/commutes', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

/** Give the server its copy. Returns what went wrong, or null. */
async function send(commute: Commute, sub: PushSubscription): Promise<string | null> {
  const { id, from, to, days, time, lead, services } = commute;
  try {
    const response = await request('POST', {
      subscription: sub.toJSON(),
      commute: { id, from, to, days, time, lead, services },
    });
    const body = (await response.json().catch(() => null)) as {
      error?: string;
      data?: { durable?: boolean };
    } | null;
    if (!response.ok) return body?.error ?? 'The server would not take it.';
    if (body?.data?.durable === false) return 'This server cannot remember alerts.';
    patch(id, { held: { endpoint: sub.endpoint, at: Date.now() } });
    return null;
  } catch {
    return 'Could not reach the server. It will be tried again when you next open the app.';
  }
}

async function dropFromServer(commute: Commute): Promise<boolean> {
  if (!commute.held) return true;
  return request('DELETE', { endpoint: commute.held.endpoint, id: commute.id }).then(
    (r) => r.ok,
    () => false,
  );
}

/**
 * Save one, and set its alert up if it is to have one.
 *
 * Must be called from the tap itself: permission is the first thing asked for,
 * because Safari gives it nowhere else. The commute is kept whatever the answer
 * is. Returns why the alert is not set, or null.
 */
export async function saveCommute(commute: Commute): Promise<string | null> {
  const asked = commute.alerts ? enablePush() : null;

  // The server still has the old version until it takes this one, so its copy
  // is marked out of date: due to be sent again, and not to be relied on.
  if (commute.held) commute = { ...commute, held: { ...commute.held, at: 0 } };
  const list = read();
  const known = list.some((c) => c.id === commute.id);
  if (!write(known ? list.map((c) => (c.id === commute.id ? commute : c)) : [...list, commute])) {
    return 'This browser is not letting the app save anything.';
  }

  if (!asked) {
    if (commute.held && (await dropFromServer(commute))) patch(commute.id, { held: undefined });
    return null;
  }
  const { state, error } = await asked;
  if (state === 'denied') return 'Notifications are blocked for this app, so there will be no message.';
  if (state === 'ios-install') return 'On iPhone, add GO Tracker to your Home Screen first to get the message.';
  if (state === 'unsupported') return 'This browser cannot show notifications, so there will be no message.';
  const sub = state === 'on' ? await subscription().catch(() => null) : null;
  if (!sub) return error ? `Could not set the message up: ${error}` : 'Notifications were not turned on, so there will be no message.';
  return send(commute, sub);
}

export async function removeCommute(commute: Commute): Promise<void> {
  write(read().filter((c) => c.id !== commute.id));
  // Kept for a later try if the server cannot be reached, or it would go on
  // sending messages about a commute there is no longer any way to remove.
  if (!(await dropFromServer(commute))) remember(commute);
}

const GONE_KEY = 'gotracker:commutes-gone:v1';
const forgotten = (): Commute[] => {
  try {
    return JSON.parse(localStorage.getItem(GONE_KEY) ?? '[]');
  } catch {
    return [];
  }
};
function remember(commute: Commute) {
  try {
    localStorage.setItem(GONE_KEY, JSON.stringify([...forgotten(), commute]));
  } catch {
    // Nowhere to note it. Turning notifications off still clears it.
  }
}

let syncing: Promise<void> | null = null;

/** Make the server's copy match the phone's. Quiet, and safe to call often. */
export function syncCommutes(): Promise<void> {
  syncing ??= (async () => {
    const gone = forgotten();
    if (gone.length) {
      localStorage.removeItem(GONE_KEY);
      for (const commute of gone) if (!(await dropFromServer(commute))) remember(commute);
    }

    const list = read();
    if (!list.length) return;
    const sub = await subscription();
    for (const commute of list) {
      if (!sub) {
        // Turned off since. The card must stop saying a message is coming.
        if (commute.held) patch(commute.id, { held: undefined });
      } else if (!commute.alerts) {
        if (commute.held && (await dropFromServer(commute))) patch(commute.id, { held: undefined });
      } else if (commute.held?.endpoint !== sub.endpoint || Date.now() - commute.held.at > RESEND_MS) {
        await send(commute, sub);
      }
    }
  })()
    .catch(() => undefined)
    .finally(() => {
      syncing = null;
    });
  return syncing;
}

/** Whether the message will really come: wanted, allowed, and with the server. */
export function useCommuteAlert(commute: Commute): 'on' | 'off' | 'broken' {
  const [allowed, setAllowed] = useState(true);
  const check = useCallback(() => {
    setAllowed(pushSupport() === 'off' && Notification.permission === 'granted');
  }, []);
  useEffect(() => {
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [check, commute.held]);
  if (!commute.alerts) return 'off';
  return allowed && commute.held?.at ? 'on' : 'broken';
}
