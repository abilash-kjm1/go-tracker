import type { StyleSpecification } from 'maplibre-gl';

/**
 * The basemap, authored here rather than fetched.
 *
 * It used to be two hosted VersaTiles styles, which are good general-purpose
 * maps and exactly the wrong thing underneath this one: 266 layers of roads,
 * buildings, shops, address points and place names, every one of them
 * competing with the live data drawn on top. On a 375px screen the corridors
 * and the vehicles lost that fight.
 *
 * So the tiles are still VersaTiles' — same source, same attribution — but
 * the styling is ours and it is deliberately almost nothing: water, parks,
 * three weights of road and a handful of city names. Everything that remains
 * is there to answer "where am I", at the lowest contrast that still does it.
 *
 * Two palettes, one geometry. Midnight and Paper differ only in colour, so a
 * rider switching theme gets the same map rather than a different one.
 */

const TILES = 'https://tiles.versatiles.org/tiles/osm-vector/{z}/{x}/{y}';
const GLYPHS = 'https://tiles.versatiles.org/assets/glyphs/{fontstack}/{range}.pbf';
const ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank">&copy; OpenStreetMap contributors</a>';

interface Palette {
  ground: string;
  water: string;
  park: string;
  /** Residential and unclassified, only once close in. */
  roadMinor: string;
  /** Secondary and tertiary. */
  roadMid: string;
  /** Motorway, trunk, primary — the shape of the region. */
  roadMajor: string;
  label: string;
  labelHalo: string;
  boundary: string;
}

const MIDNIGHT: Palette = {
  ground: '#0E1116',
  water: '#0A1922',
  park: '#111A12',
  roadMinor: '#171C23',
  roadMid: '#1B212A',
  roadMajor: '#232B36',
  label: '#7B8695',
  labelHalo: '#0E1116',
  boundary: '#262E39',
};

const PAPER: Palette = {
  ground: '#F2EFE9',
  water: '#D9E6EA',
  park: '#E3EADC',
  roadMinor: '#FAF8F4',
  roadMid: '#FBFAF7',
  roadMajor: '#FFFFFF',
  label: '#6B675F',
  labelHalo: '#F7F5F1',
  boundary: '#E2DED5',
};

/** A road's width in pixels across the zoom range it is drawn at. */
const width = (stops: Array<[number, number]>) =>
  ['interpolate', ['linear'], ['zoom'], ...stops.flat()] as unknown as number;

const kinds = (...values: string[]) =>
  ['in', ['get', 'kind'], ['literal', values]] as unknown as never;

function style(palette: Palette): StyleSpecification {
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: {
      shortbread: {
        type: 'vector',
        tiles: [TILES],
        maxzoom: 14,
        attribution: ATTRIBUTION,
      },
    },
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': palette.ground } },
      {
        id: 'ocean',
        type: 'fill',
        source: 'shortbread',
        'source-layer': 'ocean',
        paint: { 'fill-color': palette.water },
      },
      {
        id: 'water',
        type: 'fill',
        source: 'shortbread',
        'source-layer': 'water_polygons',
        paint: { 'fill-color': palette.water },
      },
      {
        id: 'green',
        type: 'fill',
        source: 'shortbread',
        'source-layer': 'land',
        filter: kinds(
          'park',
          'village_green',
          'recreation_ground',
          'forest',
          'grass',
          'grassland',
          'meadow',
          'garden',
          'golf_course',
          'cemetery',
        ),
        paint: { 'fill-color': palette.park },
      },
      /*
        Three weights of road and nothing else. Rail is deliberately left
        out: a faint grey line following the same corridor as a GO line is
        read as a second service, and the one drawn in colour is the one
        that matters.
      */
      {
        id: 'road-minor',
        type: 'line',
        source: 'shortbread',
        'source-layer': 'streets',
        minzoom: 13,
        filter: kinds('residential', 'unclassified', 'living_street'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': palette.roadMinor,
          'line-width': width([
            [13, 0.6],
            [16, 4],
          ]),
        },
      },
      {
        id: 'road-mid',
        type: 'line',
        source: 'shortbread',
        'source-layer': 'streets',
        minzoom: 10,
        filter: kinds('secondary', 'tertiary'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': palette.roadMid,
          'line-width': width([
            [10, 0.5],
            [14, 2.4],
            [16, 6],
          ]),
        },
      },
      {
        id: 'road-major',
        type: 'line',
        source: 'shortbread',
        'source-layer': 'streets',
        filter: kinds('motorway', 'trunk', 'primary'),
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': palette.roadMajor,
          'line-width': width([
            [6, 0.5],
            [10, 1.6],
            [14, 5],
            [16, 11],
          ]),
        },
      },
      {
        id: 'boundary',
        type: 'line',
        source: 'shortbread',
        'source-layer': 'boundaries',
        filter: ['<=', ['get', 'admin_level'], 4],
        paint: {
          'line-color': palette.boundary,
          'line-width': 1,
          'line-dasharray': [3, 3],
        },
      },
      /*
        Place names only, and only the big ones. Street names, shop names
        and transit-station names from OSM are all left out — the last of
        those especially, because the app draws GO's own stations and two
        sets of station labels on one map is a mess that argues with itself.
      */
      {
        id: 'place',
        type: 'symbol',
        source: 'shortbread',
        'source-layer': 'place_labels',
        minzoom: 6,
        /*
          And gone again once you are close enough for station names to
          matter. Past this zoom "Mississauga" is not telling anyone
          anything they cannot see, and it is one more word lying across a
          corridor.
        */
        maxzoom: 13,
        filter: kinds('city', 'town', 'state_capital', 'capital'),
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['noto_sans_regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 6, 10.5, 12, 13],
          'text-max-width': 7,
          'text-padding': 6,
          'text-optional': true,
        },
        paint: {
          'text-color': palette.label,
          'text-halo-color': palette.labelHalo,
          'text-halo-width': 1.4,
        },
      },
    ],
  };
}

export const MIDNIGHT_STYLE = style(MIDNIGHT);
export const PAPER_STYLE = style(PAPER);

export function basemapStyle(theme: 'light' | 'dark'): StyleSpecification {
  return theme === 'dark' ? MIDNIGHT_STYLE : PAPER_STYLE;
}

/** Painted behind the tiles so the pane never flashes the wrong colour. */
export const basemapBackground = (theme: 'light' | 'dark') =>
  theme === 'dark' ? MIDNIGHT.ground : PAPER.ground;

/** The ground colour, for anything that has to knock a hole in the map. */
export const basemapGround = basemapBackground;
