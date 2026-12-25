/**
 * What a GO trip costs, both ways of paying for it.
 *
 * GO's fare is set by where a trip starts and ends, not by which train or how
 * many changes, so there is one price for the pair of stops. The adult single
 * comes from the fare tables in GO's own timetable feed. It is what the ticket
 * shop on gotransit.com charges to the cent (thirteen pairs, 25 December 2026).
 *
 * Everything else is that price with a discount off it, and the discounts are
 * not in the feed. They are here, in one place, for the day GO changes them.
 * Pure on purpose: the server looks the price up and the screen works out the
 * rest, so changing who is travelling needs no second request.
 */

export type Rider = 'adult' | 'senior' | 'youth' | 'student';

export const RIDERS: Array<{ id: Rider; label: string; who: string }> = [
  { id: 'adult', label: 'Adult', who: '20 to 64' },
  { id: 'senior', label: 'Senior', who: '65 and over' },
  { id: 'youth', label: 'Youth', who: '13 to 19' },
  { id: 'student', label: 'Student', who: 'full-time, college or university' },
];

/**
 * What is left of the adult single after each PRESTO discount.
 *
 * GO rounds the adult one to "15%" on its fares page. The real one is a shade
 * under 15.9%, and it matters: 15% off $9.70 is $8.25, and PRESTO takes $8.16.
 * This is the figure that gives every PRESTO price GO publishes: 4.40 -> 3.70,
 * 9.70 -> 8.16, 12.15 -> 10.22. It is a fit, not a number GO states, so on the
 * very longest trips it could be a cent or two out.
 */
const PRESTO_SHARE: Record<Rider, number> = {
  adult: 0.8412,
  senior: 0.45,
  youth: 0.6,
  student: 0.6,
};

/** Unlimited GO for a day, sold online only, for a Saturday or a Sunday. */
export const WEEKEND_PASS_CENTS = 1000;

export interface FareQuote {
  /** One way, in cents, tapping on and off. */
  presto: number;
  /** One way, in cents, bought on gotransit.com. */
  ticket: number;
}

export function quoteFor(adultCents: number, rider: Rider): FareQuote {
  return {
    presto: Math.round(adultCents * PRESTO_SHARE[rider]),
    // The shop has an adult ticket and a senior one, and nothing for a student
    // or a teenager. GO's pages say seniors save 55%, but the shop charges half
    // of the adult price, rounded up to five cents. What it charges is what a
    // rider will pay, so that is what they are told.
    ticket: rider === 'senior' ? Math.ceil(adultCents / 10) * 5 : adultCents,
  };
}

export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * GO's ticket shop with this trip already filled in, so the rider only has to
 * pay. It takes the same stop codes the timetable uses, bus stops included.
 */
export function ticketUrl(from: string, to: string, rider: Rider = 'adult'): string {
  const url = new URL('https://www.gotransit.com/en/tickets');
  url.searchParams.set('fromStopCode', from);
  url.searchParams.set('toStopCode', to);
  url.searchParams.set(rider === 'senior' ? 'senior' : 'adult', '1');
  return url.toString();
}

/** What the $10 day pass is worth to this rider on this trip, if anything. */
export function weekendPass(quote: FareQuote, weekend: boolean): 'one-way' | 'return' | null {
  if (!weekend) return null;
  const best = Math.min(quote.presto, quote.ticket);
  if (best > WEEKEND_PASS_CENTS) return 'one-way';
  return best * 2 > WEEKEND_PASS_CENTS ? 'return' : null;
}

const WEEKDAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', weekday: 'short' });

/** Saturday or Sunday in Toronto. Holidays count for GO too, but its list of them is not published. */
export function isWeekend(when: string | number): boolean {
  const date = new Date(when);
  return !Number.isNaN(date.getTime()) && ['Sat', 'Sun'].includes(WEEKDAY.format(date).replace('.', ''));
}
