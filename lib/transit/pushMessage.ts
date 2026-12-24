/**
 * How a notification is written down for its journey to a phone.
 *
 * There are two ways. The older one hands the app's service worker some data
 * and trusts it to put a notification up. On an iPhone that worker has to be
 * started from nothing every time, and if it is slow, or fails, there is
 * nothing on the screen and nothing to say so. After a few of those iOS takes
 * the phone's push address away as well, and then no alert arrives at all.
 *
 * The newer one, Declarative Web Push (iOS 18.4), carries the whole
 * notification. The worker is still offered it, and may improve on it; if the
 * worker does nothing, or cannot be started, iOS shows what was sent.
 * https://www.w3.org/TR/push-api/#declarative-push-message
 *
 * The catch is that a worker is given that kind in a different place. One from
 * before this was written finds nothing where it looks and puts up a blank
 * notification, so the new kind goes only to a phone whose app has said it is
 * ready, by giving the address it runs at.
 */

export interface PushPayload {
  title: string;
  body: string;
  /** Where a tap goes, within the app. */
  url: string;
  tag: string;
  icon?: string;
  [extra: string]: unknown;
}

const ICON = '/icons/icon-192.png?v=2';

export function pushBody(payload: PushPayload, app?: string): string {
  if (!app) return JSON.stringify(payload);
  // Whole addresses: WebKit has no page to read "/my-trip" against, and throws
  // out the entire message over one address it cannot make sense of.
  const whole = (path: string) => new URL(path, app).href;
  return JSON.stringify({
    web_push: 8030,
    mutable: true,
    notification: {
      title: payload.title,
      body: payload.body,
      navigate: whole(payload.url),
      tag: payload.tag,
      icon: whole(payload.icon ?? ICON),
      // The first iPhones to have this looked for it in here instead.
      mutable: true,
      data: payload,
    },
  });
}

/** The app's own address as its page gave it, or undefined if it is not one. */
export function appOrigin(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 200) return undefined;
  try {
    const url = new URL(raw);
    const secure = url.protocol === 'https:' || url.hostname === 'localhost';
    return secure && url.origin === raw ? raw : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How long, in seconds, a push service should go on trying to deliver a stop
 * alert to a phone it cannot reach.
 *
 * It was two and a half minutes, which a cutting, a tunnel or one bad stretch
 * of the Lakeshore line can outlast, and a message that runs out is simply
 * dropped. The first is good until the stop itself. The last is worth having
 * for a few minutes after: somebody carried past wants to know it.
 */
export function stopTtl(step: string, dueAt: string | undefined, now: number): number {
  if (step !== 'soon') return 300;
  const left = Math.round((Date.parse(dueAt ?? '') - now) / 1000);
  return Number.isFinite(left) ? Math.min(420, Math.max(180, left)) : 330;
}
