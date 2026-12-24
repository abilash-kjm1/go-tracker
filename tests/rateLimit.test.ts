import { describe, expect, it } from 'vitest';
import { rateLimit } from '@/lib/transit/api';

const ask = (path: string, ip: string) =>
  new Request(`https://go-tracker.test${path}`, { headers: { 'x-forwarded-for': ip } });

describe('rateLimit', () => {
  // A phone reading the live map had its stop alert turned away, in silence.
  it('does not count maps and boards against setting an alert', () => {
    for (let i = 0; i < 100; i++) rateLimit(ask(`/api/transit/trips/${i}`, '1.1.1.1'));
    expect(rateLimit(ask('/api/push/watch', '1.1.1.1'), 30)).toBeNull();
    expect(rateLimit(ask('/api/push/device', '1.1.1.1'), 60)).toBeNull();
  });

  it('still stops too many of one thing, whatever the address says after it', () => {
    for (let i = 0; i < 30; i++) expect(rateLimit(ask('/api/push/watch', '2.2.2.2'), 30)).toBeNull();
    expect(rateLimit(ask('/api/push/watch?x=1', '2.2.2.2'), 30)?.status).toBe(429);
    for (let i = 0; i < 120; i++) rateLimit(ask(`/api/transit/trips/${i}`, '2.2.2.2'));
    expect(rateLimit(ask('/api/transit/trips/new', '2.2.2.2'))?.status).toBe(429);
  });
});
