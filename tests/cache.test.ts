import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cached, clearCache, peek } from '@/lib/transit/cache';

const down = () => Promise.reject(new Error('feed down'));

describe('cached', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearCache();
  });
  afterEach(() => vi.useRealTimers());

  it('covers a hiccup with the last good value', async () => {
    await cached('k', 15, async () => 'good');
    vi.advanceTimersByTime(60_000);
    const result = await cached('k', 15, down);
    expect(result.value).toBe('good');
    expect(result.ageSeconds).toBe(60);
    expect(result.error).toBe('feed down');
  });

  // Seen live: a train put back three stations by a server that had been idle.
  it('will not pass off a quarter of an hour ago as the last good value', async () => {
    await cached('k', 15, async () => 'good');
    vi.advanceTimersByTime(15 * 60_000);
    await expect(cached('k', 15, down)).rejects.toThrow('feed down');
    expect(peek('k')).toBeNull();
  });

  it('does not keep a rider waiting on a slow feed when it has a recent value', async () => {
    await cached('k', 15, async () => 'old');
    vi.advanceTimersByTime(20_000);
    let finish = (_: string) => {};
    const waiting = cached('k', 15, () => new Promise<string>((resolve) => (finish = resolve)));
    await vi.advanceTimersByTimeAsync(2_600);
    expect((await waiting).value).toBe('old');
    // And the slow answer is there for whoever asks next.
    finish('new');
    await vi.advanceTimersByTimeAsync(0);
    expect((await cached('k', 15, down)).value).toBe('new');
  });

  it('waits when it has nothing at all, and asks upstream once', async () => {
    const loader = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return 'first';
    });
    const both = Promise.all([cached('k', 15, loader), cached('k', 15, loader)]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await both).map((r) => r.value)).toEqual(['first', 'first']);
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
