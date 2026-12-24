import { z } from 'zod';
import { envelope, fail, handleError, idSchema, ok, rateLimit } from '@/lib/transit/api';
import { commuteIds, dropCommutes, saveCommute } from '@/lib/transit/commute';
import { LEADS, MAX_COMMUTES } from '@/lib/transit/commuteRules';
import { getStop } from '@/lib/transit/gtfs';
import { pushConfigured } from '@/lib/transit/platformWatch';
import { cleanSubscription, deviceStoreSurvives, saveDevice } from '@/lib/transit/pushDevice';

export const dynamic = 'force-dynamic';

const meta = { freshness: 'scheduled', updatedAt: null } as const;

const commuteId = z.string().regex(/^[a-z0-9]{4,16}$/);
const planSchema = z.object({
  id: commuteId,
  from: idSchema,
  to: idSchema,
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  lead: z.number().refine((n) => (LEADS as readonly number[]).includes(n)),
  services: z.array(z.string().max(12)).max(5),
});

/** Watch a usual trip on this phone's behalf, every day it is taken. */
export async function POST(request: Request) {
  const limited = rateLimit(request, 60);
  if (limited) return limited;
  try {
    if (!pushConfigured()) return fail('Push notifications are not configured on this server', 503);

    const body = z
      .object({ subscription: z.unknown(), commute: planSchema })
      .parse(await request.json());
    const subscription = cleanSubscription(body.subscription);
    if (!subscription) return fail('That is not a usable push subscription', 400);

    // Named from the timetable, so a request cannot choose a notification's words.
    const [from, to] = await Promise.all([getStop(body.commute.from), getStop(body.commute.to)]);
    if (!from || !to || from.id === to.id) return fail('Pick two different stops', 400);

    const held = await commuteIds(subscription.endpoint);
    if (held.length >= MAX_COMMUTES && !held.includes(body.commute.id)) {
      return fail(`You can save up to ${MAX_COMMUTES} commutes. Remove one first.`, 409);
    }

    await saveCommute(subscription, {
      ...body.commute,
      days: [...new Set(body.commute.days)],
      fromName: from.name,
      toName: to.name,
    });
    await saveDevice(subscription).catch(() => undefined);

    return ok(envelope({ watching: true, durable: deviceStoreSurvives() }, meta));
  } catch (err) {
    return handleError(err);
  }
}

export async function DELETE(request: Request) {
  const limited = rateLimit(request, 60);
  if (limited) return limited;
  try {
    const body = z
      .object({ endpoint: z.string().min(1).max(1000), id: commuteId })
      .parse(await request.json());
    await dropCommutes(body.endpoint, body.id);
    return ok(envelope({ watching: false }, meta));
  } catch (err) {
    return handleError(err);
  }
}
