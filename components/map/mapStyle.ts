import type { StyleSpecification } from 'maplibre-gl';
import { basemapStyle as authored, basemapBackground as authoredBackground } from './basemap';

/**
 * Basemap selection.
 *
 * The styles themselves live in ./basemap and are authored in this repo —
 * see the note there for why a hosted general-purpose style was the wrong
 * thing underneath live transit data.
 *
 * The tiles still come from VersaTiles, which serves OpenStreetMap vector
 * tiles with no API key and no sign-up. NEXT_PUBLIC_MAP_STYLE_LIGHT and
 * _DARK remain as an escape hatch: set either to a style URL (a keyed
 * provider, say) and that is used instead of ours, unchanged from before.
 */

export function basemapStyle(theme: 'light' | 'dark'): StyleSpecification | string {
  const override =
    theme === 'dark'
      ? process.env.NEXT_PUBLIC_MAP_STYLE_DARK
      : process.env.NEXT_PUBLIC_MAP_STYLE_LIGHT;
  return override || authored(theme);
}

/** Painted behind the tiles so the pane never flashes the wrong colour. */
export const basemapBackground = authoredBackground;

/** Greater Toronto and Hamilton Area, where GO operates. */
export const GTHA_CENTER: [number, number] = [-79.55, 43.71];
export const GTHA_BOUNDS: [[number, number], [number, number]] = [
  [-81.2, 42.8],
  [-77.6, 44.6],
];
