import { describe, expect, it } from 'vitest';
import { DARK_LIFT, liftHex } from '@/lib/client/color';

/** Relative luminance, the same measure contrast ratios are built on. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const channel = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255)
  );
}

/** Every GO line colour, as the feed publishes them. */
const LINE_COLOURS = [
  '#003767', // Barrie
  '#6f298d', // (bus corridor)
  '#98002e', // Lakeshore West
  '#794500', // Stouffville
  '#00853e', // Kitchener
  '#ff0d00', // Lakeshore East
  '#0099c7', // Richmond Hill
  '#f57f25', // Milton
  '#c2410c', // every GO Bus
];

describe('liftHex', () => {
  it('leaves a colour alone when nothing is being lifted', () => {
    expect(liftHex('#98002e', 0)).toBe('#98002e');
  });

  it('returns white at full lift', () => {
    expect(liftHex('#003767', 1)).toBe('#ffffff');
  });

  it('lifts halfway to white', () => {
    // #000000 halfway to #ffffff is 127.5, rounded to 128 = 0x80.
    expect(liftHex('#000000', 0.5)).toBe('#808080');
  });

  it('keeps the hue, moving every channel toward white by the same share', () => {
    const lifted = liftHex('#003767', 0.5);
    const n = parseInt(lifted.slice(1), 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    // Blue started highest and must still be highest; red started at zero.
    expect(b).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(r);
  });

  it('pads a channel that needs a leading zero', () => {
    // A tiny lift of pure black must not produce a five-digit string.
    expect(liftHex('#000000', 0.001)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('accepts a hex without the hash, and surrounding space', () => {
    expect(liftHex('  98002e  ', 0)).toBe('  98002e  ');
    expect(liftHex('98002e', 1)).toBe('#ffffff');
  });

  it('hands back anything that is not a six-digit hex, untouched', () => {
    // MapLibre cannot read these either, but mangling them would turn a
    // colour the caller might handle into one nobody can.
    for (const value of ['var(--accent)', 'rebeccapurple', '#abc', '', '#1234567']) {
      expect(liftHex(value, 0.5)).toBe(value);
    }
  });

  it('clamps a lift past 1 instead of overflowing past white', () => {
    expect(liftHex('#98002e', 4)).toBe('#ffffff');
  });

  it('pulls every GO line colour clear of the dark basemap', () => {
    // #171a16 is the dark theme's page colour and the basemap is close to
    // it. Unlifted, four of these lines sit under 0.08 luminance and the
    // dot disappears into the ground it is drawn on.
    const ground = luminance('#171a16');
    for (const colour of LINE_COLOURS) {
      const lifted = luminance(liftHex(colour, DARK_LIFT));
      const contrast = (lifted + 0.05) / (ground + 0.05);
      expect(contrast, `${colour} against the dark basemap`).toBeGreaterThan(3);
    }
  });
});
