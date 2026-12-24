import { describe, expect, it } from 'vitest';
import { appOrigin, pushBody, stopTtl } from '@/lib/transit/pushMessage';

const APP = 'https://go-tracker.test';
const alert = {
  title: '🔴 GET OFF NEXT: BURLINGTON',
  body: 'This is your stop.',
  url: '/my-trip',
  tag: 'stop-t-BU-last',
  icon: '/icons/stop-now.png',
  replaces: 'stop-t-BU-soon',
};

describe('pushBody', () => {
  // WebKit drops a whole message over one relative address or wrong type.
  it('is a declarative push message as WebKit reads one', () => {
    const sent = JSON.parse(pushBody(alert, APP));
    expect(sent).toMatchObject({
      web_push: 8030,
      mutable: true,
      notification: {
        title: alert.title,
        body: alert.body,
        navigate: `${APP}/my-trip`,
        tag: alert.tag,
        icon: `${APP}/icons/stop-now.png`,
      },
    });
    expect(sent.notification.data).toEqual(alert);
  });

  // An older worker would put up a blank one.
  it('is left as it was for a phone that has not said it is ready', () => {
    expect(JSON.parse(pushBody(alert))).toEqual(alert);
  });

  it('always has an icon', () => {
    const { icon: _, ...plain } = alert;
    expect(new URL(JSON.parse(pushBody(plain, APP)).notification.icon).origin).toBe(APP);
  });
});

describe('appOrigin', () => {
  it('takes an origin and nothing else', () => {
    expect(appOrigin(APP)).toBe(APP);
    expect(appOrigin('http://localhost:3917')).toBe('http://localhost:3917');
    for (const bad of [undefined, 7, '', 'x', 'http://go-tracker.test', `${APP}/x`, 'javascript:alert(1)']) {
      expect(appOrigin(bad)).toBeUndefined();
    }
  });
});

describe('stopTtl', () => {
  const now = Date.parse('2026-12-24T04:00:00Z');
  const inSeconds = (s: number) => new Date(now + s * 1000).toISOString();

  it('keeps the first word until the stop, and the last a little past it', () => {
    expect(stopTtl('soon', inSeconds(320), now)).toBe(320);
    expect(stopTtl('next', inSeconds(120), now)).toBe(300);
  });

  it('gives a phone out of signal a fair chance, whatever the clock says', () => {
    expect(stopTtl('soon', inSeconds(20), now)).toBe(180);
    expect(stopTtl('soon', undefined, now)).toBe(330);
  });
});
