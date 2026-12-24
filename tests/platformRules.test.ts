import { describe, expect, it } from 'vitest';
import {
  type PlatformTold,
  decidePlatform,
  platformMoved,
  platformMessage,
  platformTags,
  platformTold,
  samePlatform,
  serviceName,
} from '@/lib/transit/platformRules';

const MIN = 60_000;
const NOW = Date.parse('2026-12-23T21:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * MIN).toISOString();
const told = (platform: string, ago = 5, before?: string[]): PlatformTold => ({ platform, at: NOW - ago * MIN, before });

describe('the same platform', () => {
  it('is not news when Union adds or drops the other side of the track', () => {
    expect(samePlatform('Platform 7', 'Platforms 7 & 8')).toBe(true);
    expect(samePlatform('Platforms 7 & 8', 'Platform 8')).toBe(true);
    expect(samePlatform('Platform 7', 'Bay 7')).toBe(true);
  });

  it('is news when the rider has to walk', () => {
    expect(samePlatform('Platform 1', 'Platform 12')).toBe(false);
    expect(samePlatform('Platforms 7 & 8', 'Platforms 8 & 9')).toBe(false);
    expect(samePlatform('Platform 4', 'Platform 4A')).toBe(false);
    expect(samePlatform('North Loop', 'South Loop')).toBe(false);
  });
});

describe('a platform change', () => {
  const watch = { departsAt: at(12), told: told('Platform 12') };

  it('is sent, with where it was', () => {
    expect(decidePlatform(watch, { platform: 'Platform 5' }, NOW)).toEqual({
      do: 'send',
      say: 'changed',
      platform: 'Platform 5',
      from: 'Platform 12',
    });
  });

  it('is not a board going blank, or saying the same thing again', () => {
    expect(decidePlatform(watch, { platform: 'Platform 12' }, NOW)).toEqual({ do: 'wait' });
    expect(decidePlatform(watch, {}, NOW)).toEqual({ do: 'wait' });
    expect(decidePlatform(watch, undefined, NOW)).toEqual({ do: 'wait' });
  });

  it('does not send anybody back on the word of a board that is behind', () => {
    const moved = { departsAt: at(12), told: told('Platform 5', 1, ['Platform 12']) };
    expect(decidePlatform(moved, { platform: 'Platform 12' }, NOW)).toEqual({ do: 'wait' });
    // A third platform is nobody's old copy.
    expect(decidePlatform(moved, { platform: 'Platform 9' }, NOW)).toMatchObject({ say: 'changed' });
    // And past the age of any copy, it really has gone back.
    const later = { departsAt: at(12), told: told('Platform 5', 6, ['Platform 12']) };
    expect(decidePlatform(later, { platform: 'Platform 12' }, NOW)).toMatchObject({ say: 'changed' });
  });

  it('is still told about a cancellation after the platform', () => {
    expect(decidePlatform(watch, { platform: 'Platform 12', cancelled: true }, NOW)).toEqual({
      do: 'send',
      say: 'cancelled',
    });
  });

  it('is over once the train has gone, but not before a late one has', () => {
    const due = { departsAt: at(-6), told: told('Platform 12', 20) };
    expect(decidePlatform(due, { platform: 'Platform 5', leaves: at(-6) }, NOW)).toEqual({ do: 'expire' });
    expect(decidePlatform(due, { platform: 'Platform 5', leaves: at(4) }, NOW)).toMatchObject({ say: 'changed' });
    expect(decidePlatform({ ...due, departsAt: at(-11) }, undefined, NOW)).toEqual({ do: 'expire' });
  });

  it('gives up on a feed that cannot make up its mind', () => {
    let known = platformTold('Platform 1', undefined, NOW);
    let sent = 0;
    for (let i = 0; i < 40; i++) {
      const now = NOW + i * 6 * MIN;
      const action = decidePlatform(
        { departsAt: at(300), told: known },
        { platform: `Platform ${(i % 2) + 1}` },
        now,
      );
      if (action.do === 'expire') break;
      if (action.do !== 'send' || action.say === 'cancelled') continue;
      sent += 1;
      known = platformTold(action.platform, known, now);
    }
    expect(sent).toBe(6);
  });
});

it('does not take tonight\'s 1639 for tomorrow\'s', () => {
  const tomorrow = { departsAt: at(24 * 60) };
  expect(decidePlatform(tomorrow, { platform: 'Platform 3' }, NOW)).toEqual({ do: 'wait' });
  expect(decidePlatform(tomorrow, { cancelled: true }, NOW)).toEqual({ do: 'wait' });
});

it('remembers every platform given up', () => {
  const second = platformTold('Platform 5', told('Platform 12', 5, ['Platform 3']), NOW);
  expect(second).toEqual({ platform: 'Platform 5', at: NOW, before: ['Platform 3', 'Platform 12'] });
  expect(platformMoved(second, 'Platform 3', NOW + MIN)).toBe(false);
});

// Under one tag a phone may swap the text without a sound.
it('is a new notification each time, and clears the last away', () => {
  const posted = platformTags({ say: 'posted', platform: 'Platform 12' }, '1639', 'UN');
  const moved = platformTags({ say: 'changed', platform: 'Platforms 7 & 8', from: 'Platform 12' }, '1639', 'UN');
  expect(posted.replaces).toBeUndefined();
  expect(moved.tag).not.toBe(posted.tag);
  expect(moved.replaces).toBe(posted.tag);
  expect(platformTags({ say: 'cancelled' }, '1639', 'UN', told('Platform 12')).replaces).toBe(posted.tag);
});

it('reads on a lock screen', () => {
  const train = { where: 'Union', service: 'LW 1639 at 4:39 p.m.' };
  expect(platformMessage({ say: 'posted', platform: 'Platform 12' }, train)).toMatchObject({
    title: '🟢 GO TO PLATFORM 12',
    body: '🚆 LW 1639 at 4:39 p.m. from Union\n🔔 You will be told if it changes.',
  });
  expect(platformMessage({ say: 'changed', platform: 'Platform 5', from: 'Platform 12' }, train)).toMatchObject({
    title: '⚠️ PLATFORM CHANGED: NOW 5',
    body: '👉 Go to Platform 5, not Platform 12.\n🚆 LW 1639 at 4:39 p.m. from Union',
  });
  const bus = { where: 'Union', service: '21C bus at 4:39 p.m.' };
  expect(platformMessage({ say: 'changed', platform: 'Platforms 7 & 8', from: 'Platform 3' }, bus)).toMatchObject({
    title: '⚠️ PLATFORM CHANGED: NOW 7 & 8',
    body: expect.stringContaining('🚌 21C bus'),
  });
  expect(platformMessage({ say: 'cancelled' }, train)).toMatchObject({
    title: '❌ CANCELLED: LW 1639 AT 4:39 P.M.',
    body: expect.stringContaining('not running from Union'),
  });
  expect(serviceName('LW', 'train', '1639')).toBe('LW 1639');
  expect(serviceName('21C', 'bus', '16421')).toBe('21C bus');
});
