/**
 * Splitting a value into cells that can roll.
 *
 * The one animation that runs through every panel of the reference video is
 * the numbers: a time, a percentage, a headway never simply swaps, it rolls
 * to its new value. Doing that well is almost entirely a keying problem, so
 * the keying lives here where it can be tested without a browser.
 *
 * Two rules:
 *
 * Only digits roll. Letters, spaces and punctuation are drawn plainly, so
 * "14 min" rolls the 4 and leaves " min" alone, and "Departed" does nothing
 * at all rather than cartwheeling a word that has no numeric meaning.
 *
 * Cells are keyed from the right. "10 min" follows "9 min" with the 9 rolling
 * to a 0 and a 1 appearing beside it — which is what the eye expects from a
 * counter. Keyed from the left, React would reuse the 9's cell for the 1 and
 * the whole string would shuffle sideways, every character animating because
 * every character moved.
 */
export interface RollCell {
  /** Stable across renders: its position counted from the right-hand end. */
  key: string;
  char: string;
  /** 0-9 when this cell rolls, null when it is drawn as plain text. */
  digit: number | null;
}

export function rollCells(value: string): RollCell[] {
  const chars = [...value];
  return chars.map((char, index) => {
    const code = char.charCodeAt(0) - 48;
    const digit = code >= 0 && code <= 9 ? code : null;
    return { key: String(chars.length - 1 - index), char, digit };
  });
}

/**
 * How long a cell waits before it rolls.
 *
 * The least significant digit goes first and the rest follow leftwards, which
 * is the direction the change actually travels: a minute ticking over moves
 * the units, and only sometimes carries. The cascade is capped so a long
 * string does not end with one character still rolling a second later.
 */
export function rollDelayMs(cell: RollCell, stepMs = 45, cap = 3): number {
  return Math.min(Number(cell.key), cap) * stepMs;
}
