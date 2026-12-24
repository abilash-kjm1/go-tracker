import { createHash } from 'node:crypto';

/** What a waiting alert is about. When each speaks is in platformRules and stopRules. */
export type WatchKind = 'platform' | 'arrival';

/**
 * One record per phone, kind, trip and stop.
 *
 * Hashed, not cut short. This used to be the first 96 characters of the whole
 * thing in base64, and a push address alone is longer than that: every alert a
 * phone set was filed under the same name and replaced the one before it.
 * Starting a trip armed three then. Watched on production, three went in and only
 * the last ever arrived.
 */
export function watchKey(
  endpoint: string,
  tripNumber: string,
  stopId: string,
  kind: WatchKind,
): string {
  return createHash('sha256')
    .update([endpoint, kind, tripNumber, stopId].join('|'))
    .digest('base64url');
}

