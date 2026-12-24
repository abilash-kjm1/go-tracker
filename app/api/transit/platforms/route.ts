import { z } from 'zod';
import { envelope, handleError, okBoard, rateLimit } from '@/lib/transit/api';
import { loadStopBoards, platformView } from '@/lib/transit/platformView';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const wanted = z
  .array(z.string().regex(/^[\w-]{1,40}~[\w-]{1,20}~[\w:.-]{0,80}$/))
  .min(1)
  .max(8);

/**
 * The platform of a few trips, exactly as the alert check sees them.
 * `?for=<stop>~<trip number>~<trip id>`, repeated. Null where a trip is not listed.
 */
export async function GET(request: Request) {
  const limited = rateLimit(request);
  if (limited) return limited;
  try {
    const asked = wanted.parse(new URL(request.url).searchParams.getAll('for')).map((entry) => {
      const [stopId, tripNumber, tripId] = entry.split('~');
      return { stopId, tripNumber, tripId: tripId || undefined };
    });
    const boards = new Map(
      await Promise.all(
        [...new Set(asked.map((a) => a.stopId))].map(async (id) => [id, await loadStopBoards(id)] as const),
      ),
    );
    const views = asked.map((a) => platformView(a, boards.get(a.stopId)!) ?? null);
    return okBoard(envelope(views, { updatedAt: new Date(), freshness: 'live' }));
  } catch (err) {
    return handleError(err);
  }
}
