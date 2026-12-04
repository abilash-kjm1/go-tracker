import { describe, expect, it } from 'vitest';
import { rollCells, rollDelayMs } from '@/lib/client/roll';

describe('rollCells', () => {
  it('rolls digits and leaves everything else alone', () => {
    const cells = rollCells('14 min');
    expect(cells.map((c) => c.digit)).toEqual([1, 4, null, null, null, null]);
  });

  it('does not roll a word', () => {
    expect(rollCells('Departed').every((c) => c.digit == null)).toBe(true);
  });

  it('reads a digit as its numeric value, not its character code', () => {
    expect(rollCells('0369').map((c) => c.digit)).toEqual([0, 3, 6, 9]);
  });

  it('keys from the right so a suffix survives a change of length', () => {
    const nine = rollCells('9 min');
    const ten = rollCells('10 min');
    // " min" occupies the same four keys in both, so React reuses those cells
    // and nothing about them animates.
    expect(nine.slice(1).map((c) => c.key)).toEqual(ten.slice(2).map((c) => c.key));
  });

  it('carries the tens into a cell that did not exist before', () => {
    const nine = rollCells('9 min');
    const ten = rollCells('10 min');
    // "9 min" is five cells, so its 9 is key "4". In "10 min" that key holds
    // the 0, and the two therefore share a cell: the 9 rolls into the 0. The
    // leading 1 is key "5", which "9 min" never had, so it arrives whole.
    expect(nine.find((c) => c.key === '4')?.char).toBe('9');
    expect(ten.find((c) => c.key === '4')?.char).toBe('0');
    expect(nine.some((c) => c.key === '5')).toBe(false);
    expect(ten.find((c) => c.key === '5')?.char).toBe('1');
  });

  it('gives every cell a distinct key', () => {
    const cells = rollCells('+12 min late');
    expect(new Set(cells.map((c) => c.key)).size).toBe(cells.length);
  });

  it('handles the empty string', () => {
    expect(rollCells('')).toEqual([]);
  });

  it('counts an astral character as one cell', () => {
    // Splitting on code units would cut a surrogate pair in half and render
    // two replacement characters.
    expect(rollCells('🚆 2').map((c) => c.char)).toEqual(['🚆', ' ', '2']);
  });
});

describe('rollDelayMs', () => {
  it('moves the least significant digit first', () => {
    const [tens, units] = rollCells('14');
    expect(rollDelayMs(units)).toBe(0);
    expect(rollDelayMs(tens)).toBeGreaterThan(rollDelayMs(units));
  });

  it('caps the cascade so a long value does not trail', () => {
    const cells = rollCells('123456789');
    const delays = cells.map((c) => rollDelayMs(c, 45, 3));
    expect(Math.max(...delays)).toBe(135);
  });
});
