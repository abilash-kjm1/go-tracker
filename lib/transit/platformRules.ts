/**
 * When to speak about a platform, and what to say.
 *
 * Pure, and shared by the server's minute-by-minute check and the open app, so
 * the pop-up and the notification can never disagree about what counts as news.
 */

const MINUTE = 60_000;
/** With nothing live to go on, let a watch go this long after its time. */
const GRACE_MS = 10 * MINUTE;
/** Nothing GO runs is later than this and still coming. */
const GIVE_UP_MS = 4 * 60 * MINUTE;
/**
 * GO uses a trip number again the next day. A watch on tomorrow's 1639 must not
 * be answered by the one standing at Union tonight.
 */
export const TOO_EARLY_MS = 12 * 60 * MINUTE;
/**
 * How long before a platform already given up is believed again.
 *
 * Boards are remembered for a few seconds, and for up to four and a half
 * minutes while GO is not answering, by each server separately. One that is
 * behind shows the old platform, and "now 5" followed by "now 12" would send
 * somebody running back for nothing.
 */
const SETTLE_MS = 5 * MINUTE;
/** A platform moved more often than this is a feed fault, not a railway. */
const MAX_CHANGES = 6;

/** What the rider already knows. */
export interface PlatformTold {
  platform: string;
  at: number;
  /** Platforms it has been moved from. */
  before?: string[];
}

export interface PlatformView {
  platform?: string;
  cancelled?: boolean;
  /** When it is now expected to leave. */
  leaves?: string;
}

export type PlatformNews =
  | { say: 'posted'; platform: string }
  | { say: 'changed'; platform: string; from: string }
  | { say: 'cancelled' };

export type PlatformDecision = { do: 'wait' } | { do: 'expire' } | ({ do: 'send' } & PlatformNews);

const numbers = (platform: string): string[] => platform.toUpperCase().match(/\d+[A-Z]?/g) ?? [];

/**
 * Whether somebody told `a` is standing in the right place for `b`.
 *
 * Union posts "7 & 8" for the two sides of one track, sometimes after a plain
 * "7". Nobody has to move for that, so it is not a change.
 */
export function samePlatform(a: string, b: string): boolean {
  const [one, two] = [numbers(a), numbers(b)];
  if (!one.length || !two.length) return a.trim().toUpperCase() === b.trim().toUpperCase();
  return one.every((n) => two.includes(n)) || two.every((n) => one.includes(n));
}

/** Whether what is posted now is news to somebody who was told something else. */
export function platformMoved(told: PlatformTold, platform: string | undefined, now: number): boolean {
  if (!platform || samePlatform(told.platform, platform)) return false;
  const back = told.before?.some((p) => samePlatform(p, platform));
  return !back || now - told.at >= SETTLE_MS;
}

/** What the rider knows once `platform` has reached them. */
export function platformTold(platform: string, before: PlatformTold | undefined, now: number): PlatformTold {
  return {
    platform,
    at: now,
    before: before ? [...(before.before ?? []), before.platform] : undefined,
  };
}

/**
 * @param view what GO is showing for this trip at this stop, or undefined when
 * it is not listed
 */
export function decidePlatform(
  watch: { departsAt: string; told?: PlatformTold },
  view: PlatformView | undefined,
  now: number,
): PlatformDecision {
  const asked = Date.parse(watch.departsAt);
  if (asked - now > TOO_EARLY_MS) return { do: 'wait' };
  // A train that is not coming has no platform to wait for.
  if (view?.cancelled) return { do: 'send', say: 'cancelled' };

  const { told } = watch;
  if (!told && view?.platform) return { do: 'send', say: 'posted', platform: view.platform };

  if (!Number.isFinite(asked)) return { do: 'wait' };
  if (now - asked > GIVE_UP_MS) return { do: 'expire' };
  const expected = Date.parse(view?.leaves ?? '');
  // While the board still lists it, it has not gone, however late. Unless the
  // board says when it was to go: then a platform change is no use to anyone.
  if (!view && now - asked > GRACE_MS) return { do: 'expire' };
  if (told && view && now - Math.max(asked, expected) > 2 * MINUTE) return { do: 'expire' };

  if (told && view?.platform && platformMoved(told, view.platform, now)) {
    if ((told.before?.length ?? 0) >= MAX_CHANGES) return { do: 'expire' };
    return { do: 'send', say: 'changed', platform: view.platform, from: told.platform };
  }
  return { do: 'wait' };
}

/** "12" from "Platform 12", "7 & 8" from "Platforms 7 & 8". */
export const platformNumber = (platform: string) => platform.replace(/^(platforms?|bay)\s*/i, '');

/** "7:10 a.m." brings its own full stop. A sentence ending in one needs no other. */
export const endOnce = (text: string) => text.replace(/\.\.(?=\s|$)/g, '.');

const ride = (service: string) => (/\bbus\b/i.test(service) ? '🚌' : /^[A-Z]{2} \d|^train/.test(service) ? '🚆' : '🚉');

/**
 * The words, for a lock screen: what has happened, what to do about it, and
 * which train it is about, in that order and a line each.
 *
 * On iOS that is plain text with no colour and no fonts, so the emoji carries
 * the colour. "PLATFORM CHANGED" is spelt out because "now platform 5, not 12"
 * had to be read twice by somebody who did not know it was about a change.
 */
export function platformMessage(
  news: PlatformNews,
  about: { where: string; service: string; /** In place of the line saying which train. */ detail?: string },
): { title: string; body: string; icon?: string } {
  const which = about.detail ?? `${ride(about.service)} ${about.service} from ${about.where}`;
  switch (news.say) {
    case 'posted':
      return {
        title: `🟢 GO TO ${news.platform.toUpperCase()}`,
        body: endOnce(`${which}\n🔔 You will be told if it changes.`),
        icon: '/icons/platform-up.png',
      };
    case 'changed':
      return {
        title: `⚠️ PLATFORM CHANGED: NOW ${platformNumber(news.platform).toUpperCase()}`,
        body: endOnce(`👉 Go to ${news.platform}, not ${news.from}.\n${which}`),
        icon: '/icons/platform-changed.png',
      };
    case 'cancelled':
      return {
        title: `❌ CANCELLED: ${about.service.toUpperCase()}`,
        body: `It is not running from ${about.where}.\n👉 Check the board for the next one.`,
      };
  }
}

/**
 * One per platform given, not one per train. A phone may swap a notification
 * for another under the same tag without a sound, and a change of platform is
 * the one that has to be heard. The old one is cleared away by `replaces`.
 */
export const platformTag = (tripNumber: string, stopId: string, platform?: string) =>
  `platform-${tripNumber}-${stopId}-${platform ? platformNumber(platform).replace(/\W+/g, '') : 'off'}`;

/** The tags for a piece of news, and for the one it makes out of date. */
export const platformTags = (news: PlatformNews, tripNumber: string, stopId: string, told?: PlatformTold) => {
  const old = news.say === 'changed' ? news.from : told?.platform;
  return {
    tag: platformTag(tripNumber, stopId, news.say === 'cancelled' ? undefined : news.platform),
    replaces: old ? platformTag(tripNumber, stopId, old) : undefined,
  };
};

/** What the open app needs to put up the same news itself. */
export type PlatformPopupData = PlatformNews & {
  where: string;
  /** "LW 1639 at 4:39 p.m." */
  service: string;
  url: string;
  /** The notification that says the same, to be put away once this is answered. */
  tag?: string;
  tripNumber?: string;
  tripId?: string;
  stopId?: string;
};

/** "LW 1639" for a train; "21 bus" for a bus, whose number is on no sign. */
export const serviceName = (code: string | undefined, type: string | undefined, tripNumber: string) =>
  type === 'bus' ? (code ? `${code} bus` : `bus ${tripNumber}`) : `${code ?? 'train'} ${tripNumber}`;
