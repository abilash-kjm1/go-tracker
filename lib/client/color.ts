/**
 * Colour maths for places CSS cannot reach.
 *
 * Everywhere else in the app a line's colour is lifted with
 * `color-mix(in srgb, <colour> calc(100% - var(--lift)), white)`, which lets
 * the theme decide the amount and costs nothing. MapLibre paint properties
 * are the exception: MapLibre parses colours itself, has never heard of a
 * custom property or of color-mix, and silently drops what it cannot read —
 * so a station dot written that way simply does not appear.
 */

/** How far a colour is lifted toward white on the dark basemap. */
export const DARK_LIFT = 0.38;

/**
 * A hex colour mixed toward white, the same move `--lift` makes in CSS.
 *
 * Needed because GO's line colours are dark by design: Barrie's navy sits at
 * 0.04 relative luminance and the dark basemap behind it is barely lighter,
 * so an unlifted dot reads as a hole rather than as a station. Anything that
 * is not a six-digit hex — `var(--accent)`, a named colour, a malformed
 * value — comes back untouched rather than mangled, because a colour this
 * function does not understand is one the caller should keep.
 */
export function liftHex(hex: string, amount: number): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match || amount <= 0) return hex;
  const clamped = Math.min(1, amount);
  const value = parseInt(match[1], 16);
  const mix = (channel: number) => Math.round(channel + (255 - channel) * clamped);
  const r = mix((value >> 16) & 255);
  const g = mix((value >> 8) & 255);
  const b = mix(value & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}
