import { envelope, handleError, okBoard, rateLimit } from '@/lib/transit/api';
import { commuteNow } from '@/lib/transit/commute';
import { parseCommuteQuery } from '@/lib/transit/commuteQuery';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** The next trip on a commute and how it is doing: what the notification would say. */
export async function GET(request: Request) {
  const limited = rateLimit(request);
  if (limited) return limited;
  try {
    const next = await commuteNow(parseCommuteQuery(request));
    const live = next?.check.state === 'ontime' || next?.check.state === 'late' || next?.check.state === 'cancelled';
    return okBoard(
      envelope(next, { updatedAt: live ? new Date() : null, freshness: live ? 'live' : 'scheduled' }),
    );
  } catch (err) {
    return handleError(err);
  }
}
