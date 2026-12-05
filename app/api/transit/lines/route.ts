import { getLines } from '@/lib/transit/gtfs';
import { envelope, handleError, okStatic, rateLimit } from '@/lib/transit/api';

export const dynamic = 'force-dynamic';

/**
 * The route geometry the map draws under everything else.
 *
 * Its own endpoint rather than part of the map page's payload: it is about
 * 110 kB, it changes only when the GTFS snapshot is rebuilt, and the map is
 * useful before it arrives. Sending it in the page's HTML would delay the
 * first paint of the thing people came for by the weight of lines they
 * cannot see yet.
 */
export async function GET(request: Request) {
  const limited = rateLimit(request);
  if (limited) return limited;
  try {
    const lines = await getLines();
    const type = new URL(request.url).searchParams.get('type');
    const filtered = type && type !== 'all' ? lines.filter((l) => l.type === type) : lines;
    return okStatic(envelope(filtered, { freshness: 'scheduled', updatedAt: null }));
  } catch (err) {
    return handleError(err);
  }
}
