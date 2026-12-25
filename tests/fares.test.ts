import { describe, expect, it } from 'vitest';
import { dollars, isWeekend, quoteFor, ticketUrl, weekendPass } from '@/lib/transit/fares';

describe('PRESTO prices', () => {
  // Every adult pair here is one GO publishes itself, as ticket then PRESTO.
  it.each([
    [440, 370],
    [970, 816],
    [1215, 1022],
  ])('takes %i down to %i for an adult, as GO does', (ticket, presto) => {
    expect(quoteFor(ticket, 'adult')).toEqual({ presto, ticket });
  });

  it('gives students and teenagers 40% off, and only on PRESTO', () => {
    expect(quoteFor(970, 'student')).toEqual({ presto: 582, ticket: 970 });
    expect(quoteFor(970, 'youth')).toEqual({ presto: 582, ticket: 970 });
  });

  it('gives seniors 55% off', () => {
    expect(quoteFor(440, 'senior').presto).toBe(198);
  });
});

describe('senior e-tickets', () => {
  // What GO's shop charged on 25 December 2026, adult then senior.
  it.each([
    [970, 485],
    [440, 220],
    [1940, 970],
    [2115, 1060],
    [1140, 570],
    [1225, 615],
    [1020, 510],
    [870, 435],
    [565, 285],
    [940, 470],
    [2060, 1030],
  ])('charges %i as %i', (adult, senior) => {
    expect(quoteFor(adult, 'senior').ticket).toBe(senior);
  });
});

describe('the ticket link', () => {
  it('opens GO’s shop with the trip filled in', () => {
    expect(ticketUrl('UN', 'OA')).toBe('https://www.gotransit.com/en/tickets?fromStopCode=UN&toStopCode=OA&adult=1');
  });
  it('asks for a senior ticket for a senior, and an adult one for a student', () => {
    expect(ticketUrl('00204', 'UN', 'senior')).toContain('fromStopCode=00204&toStopCode=UN&senior=1');
    expect(ticketUrl('UN', 'OA', 'student')).toContain('adult=1');
  });
  it('cannot be bent into another address by a stop id', () => {
    const url = new URL(ticketUrl('UN&adult=9#x', '//evil.test'));
    expect(url.host).toBe('www.gotransit.com');
    expect(url.searchParams.getAll('adult')).toEqual(['1']);
  });
});

describe('the weekend pass', () => {
  it('is offered only when it saves money', () => {
    expect(weekendPass(quoteFor(1940, 'adult'), true)).toBe('one-way');
    expect(weekendPass(quoteFor(970, 'adult'), true)).toBe('return');
    expect(weekendPass(quoteFor(440, 'adult'), true)).toBeNull();
    expect(weekendPass(quoteFor(970, 'senior'), true)).toBeNull();
  });
  it('is never offered on a weekday', () => {
    expect(weekendPass(quoteFor(1940, 'adult'), false)).toBeNull();
  });
  it('goes by the day in Toronto, not where the server is', () => {
    // 02:00 UTC on Monday is still Sunday evening in Toronto.
    expect(isWeekend('2026-12-28T02:00:00Z')).toBe(true);
    // 02:00 UTC on Saturday is still Friday evening.
    expect(isWeekend('2026-12-26T02:00:00Z')).toBe(false);
    expect(isWeekend('not a date')).toBe(false);
  });
});

it('always writes two decimals', () => {
  expect(dollars(970)).toBe('$9.70');
  expect(dollars(1000)).toBe('$10.00');
});
