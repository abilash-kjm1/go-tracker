'use client';

/**
 * Registering interest with the server, so an alert can reach a phone whose
 * screen is off and whose browser is closed.
 *
 * Everything here fails quietly: a rider who refuses notifications, or whose
 * browser has no push support, still gets the in-page alerts. This only ever
 * adds the ability to be told while away.
 */

const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '';

/** Fired when this phone has a new push address, so what was set under the old one is lost. */
export const ADDRESS_CHANGED = 'gotracker:push-address';

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined' &&
    Boolean(publicKey)
  );
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * The browser's push subscription, asking permission the first time. Returns
 * null whenever push is unavailable or refused.
 */
export async function ensureSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  try {
    if (Notification.permission === 'denied') return null;
    if (Notification.permission === 'default') {
      const granted = await Notification.requestPermission();
      if (granted !== 'granted') return null;
    }
    const registration = await navigator.serviceWorker.ready;
    return (
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      }))
    );
  } catch {
    return null;
  }
}

export interface WatchTarget {
  stopId: string;
  stopName: string;
  tripId?: string;
  tripNumber: string;
  /** Scheduled time at this stop, so the watch expires by itself. */
  departsAt: string;
  /** The platform already on screen, when watching for it to change. */
  platform?: string;
  /** For a stop: why they want it, where they board, and what they change to. */
  role?: 'alight' | 'change' | 'mark';
  boardStopId?: string;
  then?: string;
  /** For a stop being set again: "five minutes" has been said already. */
  soon?: boolean;
}

/**
 * Asks the server to push when this stop is reached (or its platform posted).
 *
 * 'kept' only when the server confirms the watch will outlive the request. A
 * server with no shared store accepts the watch and then loses it on the next
 * cold start, which is indistinguishable from success at the HTTP level and
 * very distinguishable from it on a platform at 7am: that is 'forgetful'.
 */
export async function registerWatch(
  kind: 'platform' | 'arrival',
  target: WatchTarget,
): Promise<'kept' | 'forgetful' | 'refused'> {
  const subscription = await ensureSubscription();
  if (!subscription) return 'refused';
  try {
    const response = await fetch('/api/push/watch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Sent even if the app is left the moment after, as it is by somebody
      // who taps Start and puts the phone away.
      keepalive: true,
      body: JSON.stringify({ kind, subscription: subscription.toJSON(), ...target }),
    });
    if (!response.ok) return 'refused';
    const body = (await response.json().catch(() => null)) as
      | { data?: { durable?: boolean } }
      | null;
    return body?.data?.durable === false ? 'forgetful' : 'kept';
  } catch {
    return 'refused';
  }
}

export async function unregisterWatch(
  kind: 'platform' | 'arrival',
  tripNumber: string,
  stopId: string,
): Promise<void> {
  if (!pushSupported()) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;
    await fetch('/api/push/watch', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, endpoint: subscription.endpoint, tripNumber, stopId }),
    });
  } catch {
    // Offline, or already gone; the watch expires after the train has passed.
  }
}
