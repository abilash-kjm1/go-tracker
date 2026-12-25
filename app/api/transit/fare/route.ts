import { envelope, fail, handleError, idSchema, okStatic, rateLimit } from '@/lib/transit/api';
import { getAdultFare, getStop } from '@/lib/transit/gtfs';

export const dynamic = 'force-dynamic';

/**
 * The adult single between two stops, in cents, or null where the feed gives no
 * price. A missing price is an answer and not a failure: the rider can still be
 * sent to GO to find out.
 */
export async function GET(request: Request) {
  const limited = rateLimit(request);
  if (limited) return limited;
  try {
    const url = new URL(request.url);
    const from = idSchema.parse(url.searchParams.get('from') ?? '');
    const to = idSchema.parse(url.searchParams.get('to') ?? '');
    const stops = await Promise.all([getStop(from), getStop(to)]);
    if (stops.some((stop) => !stop)) return fail('Stop not found', 404);

    return okStatic(
      envelope({ adultCents: await getAdultFare(from, to) }, { freshness: 'scheduled', updatedAt: null }),
    );
  } catch (err) {
    return handleError(err);
  }
}
