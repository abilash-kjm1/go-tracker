import { envelope, handleError, okSearch, rateLimit } from '@/lib/transit/api';
import { commuteOptions } from '@/lib/transit/commute';
import { parseCommuteQuery } from '@/lib/transit/commuteQuery';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** What usually leaves around a time of day, for choosing a commute from. */
export async function GET(request: Request) {
  const limited = rateLimit(request);
  if (limited) return limited;
  try {
    const { from, to, days, time } = parseCommuteQuery(request);
    return okSearch(
      envelope(await commuteOptions(from, to, days, time), { updatedAt: null, freshness: 'scheduled' }),
    );
  } catch (err) {
    return handleError(err);
  }
}
