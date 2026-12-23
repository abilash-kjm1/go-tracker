'use client';

import 'maplibre-gl/dist/maplibre-gl.css';

import clsx from 'clsx';
import maplibregl, { type GeoJSONSource, type Map as MapLibreMap, type Marker } from 'maplibre-gl';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { basemapBackground, basemapStyle, GTHA_BOUNDS, GTHA_CENTER } from './mapStyle';
import { NearbySheet } from './NearbySheet';
import { VehicleSheet } from '@/components/vehicles/VehicleSheet';
import { LiveIndicator } from '@/components/ui/LiveIndicator';
import { ModeIcon, Segmented, vehicleWord } from '@/components/ui/primitives';
import { useActiveTrip } from '@/lib/client/activeTrip';
import { motionLabel } from '@/lib/client/motion';
import { useLiveTrip } from '@/lib/client/useLiveTrip';
import { useCurrentLeg } from '@/lib/client/useCurrentLeg';
import { DARK_LIFT, liftHex } from '@/lib/client/color';
import { useTheme } from '@/lib/client/theme';
import { useLiveVehicles } from '@/lib/client/useLiveVehicles';
import { FRESH_MS, LOST_MS, fixAgeMs, markerMotion } from '@/lib/transit/liveness';
import { formatAge, formatClockParts } from '@/lib/transit/time';
import type {
  LiveVehicle,
  RouteLine,
  TransitRoute,
  TransitStop,
  TripDetail,
  VehicleType,
} from '@/lib/transit/types';

type ModeFilter = 'all' | VehicleType;

/**
 * Which way round a service is running.
 *
 * GO is a radial network: everything either runs into Union or out of it,
 * and that — not a compass bearing — is how a rider holds direction in their
 * head. Taken straight from the feed's own origin and destination, so a
 * service that touches Union at neither end belongs to neither and is only
 * ever shown under "all".
 */
type Direction = 'all' | 'to' | 'from';

const UNION = /\bunion\b/i;

export function runsToward(vehicle: LiveVehicle, direction: Direction): boolean {
  if (direction === 'all') return true;
  const end = direction === 'to' ? vehicle.destination : vehicle.origin;
  return UNION.test(end ?? '');
}

/** The station colour for a stop no single train line can claim. */
const DEFAULT_STATION = '#0b4fd6';

interface MarkerEntry {
  marker: Marker;
  el: HTMLElement;
  from: [number, number];
  to: [number, number];
  startedAt: number;
  /** How long the marker takes to reach `to`. */
  durationMs: number;
  updatedAt: number;
  /** When GO fixed the position in `to` — upstream time, not ours. */
  fixAt: number;
  vehicle: LiveVehicle;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The live map. Vehicles are DOM markers tweened between polls so they glide
 * instead of jumping every 15 seconds; stations are a GeoJSON source
 * so the map stays fast when every stop is shown.
 */
export function LiveMap({ stops, routes }: { stops: TransitStop[]; routes: TransitRoute[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markersRef = useRef(new Map<string, MarkerEntry>());
  const routeColorRef = useRef(new Map<string, string>());
  /** The geometry last handed to the map, so styledata cannot re-feed it. */
  const lineDataRef = useRef<unknown>(null);
  const frameRef = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [mode, setMode] = useState<ModeFilter>('all');
  const [routeId, setRouteId] = useState<string>('all');
  const [direction, setDirection] = useState<Direction>('all');
  const [selected, setSelected] = useState<LiveVehicle | null>(null);
  const [showStations, setShowStations] = useState(true);
  const [showLines, setShowLines] = useState(true);
  const [lines, setLines] = useState<RouteLine[]>([]);
  const { resolved } = useTheme();
  const routeColors = useMemo(
    () => new Map(routes.filter((r) => r.color).map((r) => [r.id, r.color as string])),
    [routes],
  );
  routeColorRef.current = routeColors;

  // ?trip=<gtfs trip id> arrives from a trip page's "Follow on the live map".
  const params = useSearchParams();
  const followTripId = params.get('trip');
  // The journey in progress, so its vehicle stands out without being asked for.
  const { trip: activeTrip } = useActiveTrip();
  const { leg: activeLeg } = useCurrentLeg(activeTrip);
  const myTripIds = useMemo(
    () => new Set((activeTrip?.legs ?? []).map((leg) => leg.tripId)),
    [activeTrip],
  );
  const myTripIdsRef = useRef(myTripIds);
  myTripIdsRef.current = myTripIds;
  const [following, setFollowing] = useState<string | null>(followTripId);
  const hasCentredRef = useRef(false);
  // While locked, the camera rides with the followed train every frame.
  const [locked, setLocked] = useState(true);
  const lockedRef = useRef(true);
  lockedRef.current = locked;
  const followingRef = useRef<string | null>(following);
  followingRef.current = following;
  const settleUntilRef = useRef(0);

  const { data: vehicles, meta, freshness, error } = useLiveVehicles(
    '/api/transit/vehicles/live',
    { intervalMs: 15_000 },
  );

  const visible = useMemo(() => {
    const now = Date.now();
    const list = (vehicles ?? []).filter(
      (v) => Number.isFinite(v.latitude) && Number.isFinite(v.longitude),
    );
    return list.filter((v) => {
      // A followed vehicle stays visible whatever the filters say.
      if (following && v.tripId === following) return true;
      // And a fix this old says nothing about where the vehicle is now, so
      // the map does not claim one. Hiding it is the honest answer: the
      // alternative was a bus parked on a road it left half an hour ago.
      if (fixAgeMs(v.updatedAt, now) > LOST_MS) return false;
      return (
        (mode === 'all' || v.vehicleType === mode) &&
        (routeId === 'all' || v.routeId === routeId) &&
        runsToward(v, direction)
      );
    });
  }, [vehicles, mode, routeId, following, direction]);

  /** Only offer filters for services that actually appear in the live data. */
  const activeRoutes = useMemo(() => {
    const ids = new Set((vehicles ?? []).map((v) => v.routeId).filter(Boolean) as string[]);
    return routes.filter((r) => ids.has(r.id));
  }, [vehicles, routes]);

  const activeModes = useMemo(() => {
    const set = new Set((vehicles ?? []).map((v) => v.vehicleType));
    return [...set];
  }, [vehicles]);

  /*
    Which way a vehicle is pointing.

    Taken from where it says it is to the stop it says it is heading for —
    not from the bearing between its last two fixes, which was the old
    source and is wrong twice over. Two fixes thirty metres apart on a
    train doing 90 produce a bearing that swings wildly poll to poll, and
    after a gap in reporting the line between them points across whatever
    the vehicle drove around. The next stop is published, it does not
    flicker, and pointing at it is a claim the feed already makes.
  */
  const stopPoint = useMemo(
    () => new Map(stops.map((s) => [s.id, [s.lon, s.lat] as [number, number]])),
    [stops],
  );
  const courseOf = useCallback(
    (vehicle: LiveVehicle): number | null => {
      const next = vehicle.nextStopId ? stopPoint.get(vehicle.nextStopId) : undefined;
      if (!next || !Number.isFinite(vehicle.latitude) || !Number.isFinite(vehicle.longitude)) {
        return null;
      }
      return bearing([vehicle.longitude, vehicle.latitude], next);
    },
    [stopPoint],
  );

  const followed = useMemo(
    () => (following ? (vehicles ?? []).find((v) => v.tripId === following) : undefined),
    [vehicles, following],
  );

  // The trip being watched (followed, or tapped): its route and stops are drawn.
  const focusTripId = following ?? selected?.tripId ?? activeLeg?.tripId ?? null;
  const { data: focusTrip } = useLiveTrip(focusTripId);
  const focusRef = useRef<TripDetail | null>(null);
  focusRef.current = focusTrip && focusTrip.id === focusTripId ? focusTrip : null;

  // ---- map setup ---------------------------------------------------------

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: basemapStyle(resolved),
      center: GTHA_CENTER,
      zoom: 8.4,
      maxBounds: GTHA_BOUNDS,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    map.addControl(
      new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true } }),
      'bottom-right',
    );
    map.on('load', () => setReady(true));
    // Labels are useful up close but pile up across the whole GTHA, so markers
    // collapse to their icon when zoomed out.
    const applyDensity = () => {
      const compact = map.getZoom() < 10;
      for (const entry of markersRef.current.values()) {
        entry.el.dataset.compact = compact ? 'true' : 'false';
      }
    };
    map.on('zoomend', applyDensity);
    map.on('load', applyDensity);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      setReady(false);
    };
    // Style changes are handled separately so the map is not rebuilt on theme switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setStyle(basemapStyle(resolved));
    // Re-adding sources after a style swap happens on styledata below.
  }, [resolved, ready]);

  // ---- route lines -------------------------------------------------------

  /*
    Fetched once, not polled and not server-rendered into the page.

    It is about 110 kB of geometry that changes only when the GTFS snapshot
    is rebuilt, so putting it in the page's HTML would delay the first paint
    of the map by the weight of lines nobody can see yet, every single
    visit. The map is perfectly usable in the moment before it lands.
  */
  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/transit/lines', { signal: abort.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (Array.isArray(body?.data)) setLines(body.data as RouteLine[]);
      })
      // A map without its lines is the map we had yesterday, so a failure
      // here is not worth a message.
      .catch(() => {});
    return () => abort.abort();
  }, []);

  /*
    The route of the trip being traced, when the feed's own geometry covers
    it. Having the real track available changes what the trace should be:
    see the note in syncFocus.
  */
  const focusLineId = useMemo(() => {
    const id = focusTrip?.routeId ?? followed?.routeId;
    return id && lines.some((l) => l.id === id) ? id : null;
  }, [focusTrip?.routeId, followed?.routeId, lines]);

  const lineGeoJson = useMemo(
    () => ({
      type: 'FeatureCollection' as const,
      features: lines.map((line) => ({
        type: 'Feature' as const,
        geometry: { type: 'LineString' as const, coordinates: line.points },
        properties: { id: line.id, mode: line.type, color: line.color ?? '#7a8699' },
      })),
    }),
    [lines],
  );

  /*
    Builds the layers if they are missing, then paints them. One callback
    rather than two effects, and subscribed to styledata the way syncFocus
    is, because the two-effect version had an ordering trap that cost an
    hour: on a cold load the style is not ready when the effects first run,
    so the layers are created later by the styledata event — by which time
    the effect that would have lit them has already run and given up. They
    were on the map the whole time at zero opacity.
  */
  const syncLines = useCallback(() => {
    const map = mapRef.current;
    /*
      isStyleLoaded, not getStyle. getStyle answers yes the moment a style
      object exists, including while one is being swapped out — and the
      theme effect calls setStyle the instant the map fires load, so the
      natural place to add this source is right in the middle of a reload.
      A source added there ends up attached to the style being discarded:
      getSource still finds it afterwards, so nothing ever re-adds it, and
      it sits in the map holding all forty-four routes and never tiling one
      of them. That cost an hour, and from the outside it looked exactly
      like bad geometry.
    */
    if (!map || !map.isStyleLoaded() || !lines.length) return;

    if (!map.getSource('routes')) {
      map.addSource('routes', { type: 'geojson', data: lineGeoJson });
      lineDataRef.current = lineGeoJson;

      /*
        MapLibre allows exactly one zoom expression per property, so the
        mode test cannot wrap two interpolations — it has to sit inside the
        stops of a single one. The other way round throws at addLayer and
        the lines never appear.
      */
      const byMode = (forTrain: number, forBus: number) => [
        'case',
        ['==', ['get', 'mode'], 'train'],
        forTrain,
        forBus,
      ];
      const byZoom = (stops: Array<[number, [number, number]]>): unknown => [
        'interpolate',
        ['linear'],
        ['zoom'],
        ...stops.flatMap(([zoom, [t, b]]) => [zoom, byMode(t, b)]),
      ];

      /*
        Under the stations, never over them: a station the line covers is a
        station nobody can tap, and the point of drawing the corridor is to
        show what sits on it.
      */
      const below = map.getLayer('station-points') ? 'station-points' : undefined;

      /*
        The bloom. A blurred, fattened copy beneath the line itself, which
        is the only way to get a glow out of MapLibre — a line layer has no
        shadow. On the light basemap the same blur is not a glow but colour
        bleeding into white, so it drops to a third of the strength there
        and reads as a soft edge instead.
      */
      map.addLayer(
        {
          id: 'route-glow',
          type: 'line',
          source: 'routes',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': ['get', 'color'],
            'line-blur': resolved === 'dark' ? 10 : 5,
            'line-width': byZoom([
              [7, [6, 3]],
              [11, [11, 7]],
              [15, [18, 10]],
            ]) as number,
            'line-opacity': 0,
          },
        },
        below,
      );

      /*
        The traced trip's own corridor, bright, over the dimmed network.
        Same source and so the same track — the point is that it is the
        real one.
      */
      map.addLayer(
        {
          id: 'route-focus',
          type: 'line',
          source: 'routes',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          filter: ['==', ['get', 'id'], '__no-route__'],
          paint: {
            'line-color': ['get', 'color'],
            'line-width': byZoom([
              [7, [2.6, 2]],
              [11, [5, 4]],
              [15, [8, 6]],
            ]) as number,
            'line-opacity': 0.95,
          },
        },
        below,
      );

      map.addLayer(
        {
          id: 'route-line',
          type: 'line',
          source: 'routes',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': ['get', 'color'],
            'line-width': byZoom([
              [7, [1.8, 0.8]],
              [11, [3.6, 2]],
              [15, [6, 3]],
            ]) as number,
            'line-opacity': 0,
          },
        },
        below,
      );
    } else if (lineDataRef.current !== lineGeoJson) {
      /*
        Only when the geometry has genuinely changed, and this guard is the
        whole difference between lines and no lines.

        styledata fires on every sprite, glyph and tile the basemap resolves
        — dozens of times during a load and again on every pan. Calling
        setData on each one restarts the source's tiling before it can
        finish, so isSourceLoaded never goes true and not one line is ever
        drawn. The source had all 44 routes in it the entire time.
      */
      (map.getSource('routes') as GeoJSONSource).setData(lineGeoJson);
      lineDataRef.current = lineGeoJson;
    }

    const filter =
      routeId !== 'all'
        ? (['==', ['get', 'id'], routeId] as unknown as maplibregl.FilterSpecification)
        : mode !== 'all'
          ? (['==', ['get', 'mode'], mode] as unknown as maplibregl.FilterSpecification)
          : null;

    /*
      While a trip is being followed everything else drops right back. Its
      own route is traced stop by stop just above, and two lines along the
      same corridor at similar weight read as two services.
    */
    const dim = following ? 0.22 : 1;
    const glow = (resolved === 'dark' ? 0.42 : 0.16) * dim;

    /*
      Bus corridors fade in rather than being drawn at every zoom: all
      thirty-seven across the GTHA at regional zoom is a ball of wool and
      none of it can be read. Seven train lines is a network you can take in
      at a glance, so those are always drawn.

      One route picked out is a deliberate choice, though, so it comes up to
      full strength whatever mode it is and whatever the zoom.
    */
    const fade = (forTrain: number, forBus: number): unknown =>
      routeId !== 'all'
        ? forTrain
        : [
            'interpolate',
            ['linear'],
            ['zoom'],
            9,
            ['case', ['==', ['get', 'mode'], 'train'], forTrain, 0],
            10.8,
            ['case', ['==', ['get', 'mode'], 'train'], forTrain, forBus],
          ];

    for (const id of ['route-glow', 'route-line']) {
      map.setLayoutProperty(id, 'visibility', showLines ? 'visible' : 'none');
      map.setFilter(id, filter);
    }
    // A MapLibre filter has no way to say "match nothing", so it is said
    // with an id no GTFS route can have.
    map.setFilter('route-focus', [
      '==',
      ['get', 'id'],
      focusLineId ?? '__no-route__',
    ] as unknown as maplibregl.FilterSpecification);
    map.setPaintProperty('route-line', 'line-opacity', fade(0.92 * dim, 0.55 * dim));
    map.setPaintProperty('route-glow', 'line-opacity', fade(glow, glow * 0.7));
    map.setPaintProperty('route-glow', 'line-blur', resolved === 'dark' ? 10 : 5);
  }, [lineGeoJson, lines.length, resolved, routeId, mode, showLines, following, focusLineId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    // A style swap throws the source away with everything else on it.
    lineDataRef.current = null;
    syncLines();
    map.on('styledata', syncLines);
    return () => {
      map.off('styledata', syncLines);
    };
  }, [ready, syncLines]);

  // ---- stations ----------------------------------------------------------

  const trainRouteIds = useMemo(
    () => new Set(routes.filter((r) => r.type === 'train').map((r) => r.id)),
    [routes],
  );

  /*
    A station painted in the colour of the line that calls there, which is
    how every transit map in the world says which line a stop is on.

    Lifted toward white in the dark theme for the same reason the markers
    are: Barrie's navy measures 0.04 relative luminance and the basemap
    behind it is nearly as dark, so the unlifted dot is a hole rather than a
    station. The light theme leaves the colour exactly as GO publishes it.
  */
  const stationTint = useMemo(() => {
    const lift = resolved === 'dark' ? DARK_LIFT : 0;
    const byRoute = new Map<string, string>();
    for (const route of routes) {
      if (route.type !== 'train') continue;
      byRoute.set(route.id, liftHex(route.color ?? DEFAULT_STATION, lift));
    }
    return byRoute;
  }, [routes, resolved]);

  /*
    Which side of the track each station's name goes on.

    Every label used to sit directly under its dot, which is fine until the
    track runs north to south — and most of GO does. Then "under the dot" is
    on the line, and the name lies along the corridor it is naming.

    So the name goes perpendicular to the track: beside a line running up
    the screen, below one running across it. The angle comes from the
    route's own geometry, measured at the nearest point to the station, so
    it follows the real curve of the corridor rather than a guess.
  */
  const stationSide = useMemo(() => {
    const side = new Map<string, 'left' | 'top'>();
    if (!lines.length) return side;
    const byId = new Map(lines.map((l) => [l.id, l]));

    for (const stop of stops) {
      let bestSq = Infinity;
      let bestAngle = 0;
      for (const routeId of stop.routeIds) {
        const line = byId.get(routeId);
        if (!line) continue;
        for (let i = 1; i < line.points.length; i++) {
          const a = line.points[i - 1];
          const b = line.points[i];
          const sq = sqSegDist(stop.lon, stop.lat, a, b);
          if (sq < bestSq) {
            bestSq = sq;
            // Longitude is compressed at this latitude; without the
            // correction a diagonal corridor measures as flatter than it is.
            bestAngle = Math.abs(
              (Math.atan2((b[1] - a[1]) * LAT_PER_LON, b[0] - a[0]) * 180) / Math.PI,
            );
          }
        }
      }
      if (bestSq === Infinity) continue;
      // Within 35 degrees of horizontal the track runs across the screen and
      // the clear space is above or below. Otherwise it is to the side.
      const flat = bestAngle < 35 || bestAngle > 145;
      side.set(stop.id, flat ? 'top' : 'left');
    }
    return side;
  }, [stops, lines]);

  const stationGeoJson = useMemo(
    () => ({
      type: 'FeatureCollection' as const,
      features: stops.map((s) => ({
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
        properties: {
          id: s.id,
          name: s.name,
          label: s.name.replace(/\s+GO(\s+Bus)?$/i, ''),
          isStation: s.modes.includes('train') ? 1 : 0,
          // One line calling here names the colour. None or several and
          // there is no single line to name, so it keeps the neutral one —
          // several is an interchange and is drawn white anyway.
          tint:
            s.routeIds.filter((id) => stationTint.has(id)).length === 1
              ? stationTint.get(s.routeIds.find((id) => stationTint.has(id))!)!
              : liftHex(DEFAULT_STATION, resolved === 'dark' ? DARK_LIFT : 0),
          /*
            Where you can change trains, drawn the way every transit map
            draws it. Counted from the routes actually scheduled to call
            there, not from a list of names someone typed: two corridors
            through one station is an interchange, one is a stop.
          */
          interchange:
            s.routeIds.filter((id) => trainRouteIds.has(id)).length >= 2 ? 1 : 0,
          // 'top' anchors the text's top edge at the dot, so the name sits
          // below it; 'left' sits it to the right. Both are off the track.
          side: stationSide.get(s.id) ?? 'top',
          /*
            Collision order. Where two names cannot both fit, the one that
            matters wins: an interchange over a station, a station over a
            bus stop. Lower sorts first, and first drawn is kept.
          */
          rank: s.routeIds.filter((id) => trainRouteIds.has(id)).length >= 2
            ? 0
            : s.modes.includes('train')
              ? 1
              : 2,
        },
      })),
    }),
    [stops, trainRouteIds, stationTint, resolved, stationSide],
  );

  const addStationLayers = useCallback(() => {
    const map = mapRef.current;
    if (!map || map.getSource('stations')) return;

    map.addSource('stations', {
      type: 'geojson',
      data: stationGeoJson,
    });

    const inter = ['==', ['get', 'interchange'], 1] as unknown as maplibregl.ExpressionSpecification;

    // Train stations at every zoom; bus stops only once close enough to read.
    const dot = (id: string, isStation: number, minzoom: number) =>
      map.addLayer({
        id,
        type: 'circle',
        source: 'stations',
        minzoom,
        filter: ['==', ['get', 'isStation'], isStation],
        paint: {
          'circle-radius': isStation ? (['case', inter, 7, 5.5] as unknown as number) : 3.5,
          'circle-color': isStation
            ? (['case', inter, '#ffffff', ['get', 'tint']] as unknown as string)
            : resolved === 'dark'
              ? '#7f8b9e'
              : '#5a6579',
          'circle-stroke-color': isStation
            ? (['case', inter, resolved === 'dark' ? '#0a0f15' : '#1f2735', resolved === 'dark' ? '#0b1420' : '#ffffff'] as unknown as string)
            : resolved === 'dark'
              ? '#0b1420'
              : '#ffffff',
          'circle-stroke-width': isStation ? (['case', inter, 3, 1.5] as unknown as number) : 1.5,
        },
      });
    dot('station-points', 1, 0);
    dot('stop-points', 0, 12);

    // Names: stations from the regional view down, every stop once zoomed in.
    map.addLayer({
      id: 'station-labels',
      type: 'symbol',
      source: 'stations',
      minzoom: 9.2,
      filter: ['==', ['get', 'isStation'], 1],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': ['noto_sans_bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 9, 10.5, 13, 12.5],
        'text-anchor': ['get', 'side'],
        'text-offset': offsetForSide,
        'text-padding': 4,
        'text-optional': true,
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: {
        'text-color': resolved === 'dark' ? '#EDF1F6' : '#1F1E1B',
        /*
          The halo is the map's own ground, thick enough to knock a clean
          hole in a corridor where a name has to cross one. Any other colour
          and the gap reads as a break in the service.
        */
        'text-halo-color': basemapBackground(resolved),
        'text-halo-width': 2.4,
      },
    });
    map.addLayer({
      id: 'stop-labels',
      type: 'symbol',
      source: 'stations',
      minzoom: 13.2,
      filter: ['==', ['get', 'isStation'], 0],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': ['noto_sans_regular'],
        'text-size': 11,
        'text-anchor': ['get', 'side'],
        'text-offset': offsetForSide,
        'text-padding': 4,
        'text-optional': true,
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: {
        'text-color': resolved === 'dark' ? '#9AA5B3' : '#5B574F',
        'text-halo-color': basemapBackground(resolved),
        'text-halo-width': 2,
      },
    });

    for (const layer of ['station-points', 'stop-points']) {
      map.on('click', layer, (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (typeof id === 'string') window.location.assign(`/stations/${encodeURIComponent(id)}`);
      });
    }
    for (const layer of ['station-points', 'stop-points']) {
      map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
    }
  }, [stationGeoJson, resolved]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    addStationLayers();
    const onStyleData = () => addStationLayers();
    map.on('styledata', onStyleData);
    return () => {
      map.off('styledata', onStyleData);
    };
  }, [ready, addStationLayers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    for (const id of ['station-points', 'stop-points', 'station-labels', 'stop-labels']) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', showStations ? 'visible' : 'none');
      }
    }
  }, [showStations, ready]);

  // ---- watched trip: its route line and named stops ----------------------

  const syncFocus = useCallback(() => {
    const map = mapRef.current;
    if (!map || !map.getStyle()) return;

    const trip = focusRef.current;
    const located = (trip?.stops ?? []).filter(
      (st) => Number.isFinite(st.lat) && Number.isFinite(st.lon),
    );
    const next = Math.max(
      located.findIndex((st) => st.status === 'next'),
      located.findIndex((st) => st.status === 'current'),
      located.findIndex((st) => st.status !== 'departed'),
    );
    const color = trip?.routeColor ?? '#0b4fd6';
    const line = {
      type: 'Feature' as const,
      properties: {},
      geometry: {
        type: 'LineString' as const,
        coordinates: located.map((st) => [st.lon as number, st.lat as number]),
      },
    };
    const stopData = {
      type: 'FeatureCollection' as const,
      features: located.map((st, i) => {
        const clock = formatClockParts(
          st.estimatedDeparture ?? st.scheduledDeparture ?? st.scheduledArrival,
        );
        return {
          type: 'Feature' as const,
          properties: {
            name: st.stopName.replace(/\s+GO(\s+Bus)?$/i, ''),
            time: clock.time ? `${clock.time} ${clock.suffix}`.trim() : '',
            state: st.status === 'departed' ? 'past' : i === next ? 'next' : 'ahead',
          },
          geometry: { type: 'Point' as const, coordinates: [st.lon as number, st.lat as number] },
        };
      }),
    };

    if (!map.getSource('focus-line')) {
      map.addSource('focus-line', { type: 'geojson', data: line });
      map.addSource('focus-stops', { type: 'geojson', data: stopData });
      map.addLayer({
        id: 'focus-line-casing',
        type: 'line',
        source: 'focus-line',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': resolved === 'dark' ? '#0b1420' : '#ffffff',
          'line-width': 9,
          'line-opacity': 0.9,
        },
      });
      map.addLayer({
        id: 'focus-line',
        type: 'line',
        source: 'focus-line',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': color, 'line-width': 5 },
      });
      map.addLayer({
        id: 'focus-stops',
        type: 'circle',
        source: 'focus-stops',
        paint: {
          'circle-radius': ['match', ['get', 'state'], 'next', 8, 5],
          'circle-color': [
            'match',
            ['get', 'state'],
            'past',
            '#9aa4b5',
            'next',
            '#8a5a08',
            resolved === 'dark' ? '#0b1420' : '#ffffff',
          ],
          'circle-stroke-color': [
            'match',
            ['get', 'state'],
            'past',
            '#9aa4b5',
            'next',
            '#ffffff',
            color,
          ],
          'circle-stroke-width': ['match', ['get', 'state'], 'next', 3, 2.5],
        },
      });
      map.addLayer({
        id: 'focus-stop-labels',
        type: 'symbol',
        source: 'focus-stops',
        layout: {
          'text-field': ['format', ['get', 'name'], {}, '\n', {}, ['get', 'time'], { 'font-scale': 0.85 }],
          'text-font': ['noto_sans_bold'],
          'text-size': 12.5,
          'text-anchor': 'top',
          'text-offset': [0, 1],
          'text-optional': true,
        },
        paint: {
          'text-color': resolved === 'dark' ? '#ffffff' : '#111827',
          'text-halo-color': resolved === 'dark' ? '#0b1420' : '#ffffff',
          'text-halo-width': 2,
        },
      });
    }

    (map.getSource('focus-line') as GeoJSONSource).setData(line);
    (map.getSource('focus-stops') as GeoJSONSource).setData(stopData);
    map.setPaintProperty('focus-line', 'line-color', color);

    /*
      This line joins the trip's stops with straight segments, which is a
      fair sketch of a journey and not the track. Once the feed's own
      geometry for the route is on the map underneath it, the difference
      shows: the sketch cut straight across the lake between Mimico and
      Exhibition while the real corridor followed the shore, and the bright
      line was the wrong one.

      So where the corridor is known it is lit instead (route-focus above),
      and this falls back to the sketch only for a route whose geometry the
      snapshot does not carry. Stop circles and times are unaffected — they
      are positions, not a path.
    */
    const sketch = focusLineId == null ? 'visible' : 'none';
    for (const id of ['focus-line-casing', 'focus-line']) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', sketch);
    }
  }, [resolved, focusLineId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    syncFocus();
    map.on('styledata', syncFocus);
    return () => {
      map.off('styledata', syncFocus);
    };
  }, [ready, syncFocus, focusTrip, focusTripId]);

  // ---- vehicle markers ---------------------------------------------------

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const seen = new Set<string>();
    for (const vehicle of visible) {
      seen.add(vehicle.id);
      const target: [number, number] = [vehicle.longitude, vehicle.latitude];
      const existing = markersRef.current.get(vehicle.id);

      if (existing) {
        const moved = existing.to[0] !== target[0] || existing.to[1] !== target[1];
        if (moved) {
          const now = performance.now();
          const current = existing.marker.getLngLat();

          /*
            How the marker crosses the gap between two fixes.

            It used to glide the whole way over the time until the next poll,
            which looked smooth and was wrong twice over. It left the marker a
            full interval behind the truth at every single moment — the
            position shown was always the one the vehicle held fifteen seconds
            ago — and when a bus went quiet for three minutes and came back
            four kilometres on, it drew that as a serene 580 km/h cruise down
            a road the bus may never have taken.

            So: the two fixes are real, the line between them is not. The
            marker eases onto the reported position in well under a second and
            then stands there, which halves the average error and spends most
            of its time on a position GO actually reported. And a jump no
            vehicle could have driven is not a journey — it is placed, not
            animated.
          */
          const fixAt = Date.parse(vehicle.updatedAt);
          const { teleported, durationMs } = markerMotion(
            { fixAt: existing.fixAt, lat: existing.to[1], lon: existing.to[0] },
            { fixAt: Number.isNaN(fixAt) ? existing.fixAt : fixAt, lat: target[1], lon: target[0] },
          );

          existing.from = teleported ? target : [current.lng, current.lat];
          existing.to = target;
          existing.fixAt = Number.isNaN(fixAt) ? Date.now() : fixAt;
          existing.durationMs = durationMs;
          existing.startedAt = now;
          existing.updatedAt = now;
          existing.vehicle = vehicle;
          if (teleported) existing.marker.setLngLat(target);
          updateMarkerEl(
            existing.el,
            vehicle,
            courseOf(vehicle),
            routeColorRef.current.get(vehicle.routeId ?? ''),
            Boolean(vehicle.tripId && myTripIdsRef.current.has(vehicle.tripId)),
          );
          // Without the tween loop the marker would otherwise never move at all.
          if (prefersReducedMotion()) existing.marker.setLngLat(target);
        } else {
          existing.vehicle = vehicle;
          updateMarkerEl(
            existing.el,
            vehicle,
            courseOf(vehicle),
            routeColorRef.current.get(vehicle.routeId ?? ''),
            Boolean(vehicle.tripId && myTripIdsRef.current.has(vehicle.tripId)),
          );
        }
      } else {
        const el = createMarkerEl(
          vehicle,
          map.getZoom() < 10,
          courseOf(vehicle),
          routeColorRef.current.get(vehicle.routeId ?? ''),
          Boolean(vehicle.tripId && myTripIdsRef.current.has(vehicle.tripId)),
        );
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          setSelected(markersRef.current.get(vehicle.id)?.vehicle ?? vehicle);
        });
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat(target)
          .addTo(map);
        markersRef.current.set(vehicle.id, {
          marker,
          el,
          from: target,
          to: target,
          startedAt: performance.now(),
          durationMs: 1,
          updatedAt: performance.now(),
          fixAt: Date.parse(vehicle.updatedAt) || Date.now(),
          vehicle,
        });
      }
    }

    // The followed train is icon-only: its details are on the card, and a big
    // label would sit on top of the stop names it is passing.
    for (const entry of markersRef.current.values()) {
      entry.el.dataset.followed =
        following && entry.vehicle.tripId === following ? 'true' : 'false';
    }

    for (const [id, entry] of markersRef.current) {
      if (!seen.has(id)) {
        entry.marker.remove();
        markersRef.current.delete(id);
      }
    }
  }, [visible, ready, following, courseOf]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !followed) return;
    if (!Number.isFinite(followed.latitude) || !Number.isFinite(followed.longitude)) return;

    if (!hasCentredRef.current) {
      // First lock-on: fly in close enough to read the stop names around it.
      settleUntilRef.current = performance.now() + 1100;
      map.easeTo({ center: [followed.longitude, followed.latitude], zoom: 12.8, duration: 900 });
      hasCentredRef.current = true;
      setLocked(true);
      // Deliberately not opening the detail sheet: it would cover the vehicle
      // we just flew to. The follow card names it; tapping the marker opens it.
    }
  }, [followed, ready]);

  // Dragging the map hands control back to the rider.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const release = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) setLocked(false);
    };
    map.on('dragstart', release);
    return () => {
      map.off('dragstart', release);
    };
  }, [ready]);

  useEffect(() => {
    if (!following) hasCentredRef.current = false;
  }, [following]);

  // Glide markers continuously toward their latest fix. Linear over the gap to
  // the next poll, so a train keeps moving instead of hopping and then waiting.
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const step = () => {
      const now = performance.now();
      const map = mapRef.current;
      for (const entry of markersRef.current.values()) {
        const t = Math.min(1, (now - entry.startedAt) / entry.durationMs);
        if (t < 1) {
          entry.marker.setLngLat([
            entry.from[0] + (entry.to[0] - entry.from[0]) * t,
            entry.from[1] + (entry.to[1] - entry.from[1]) * t,
          ]);
        }
        // Ride along: the map slides past the named stops as the train travels.
        if (
          map &&
          lockedRef.current &&
          followingRef.current &&
          entry.vehicle.tripId === followingRef.current &&
          now > settleUntilRef.current
        ) {
          map.jumpTo({ center: entry.marker.getLngLat() });
        }
      }
      frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
  }, []);

  useEffect(() => {
    const markers = markersRef.current;
    return () => {
      for (const entry of markers.values()) entry.marker.remove();
      markers.clear();
    };
  }, []);

  // ---- chrome ------------------------------------------------------------

  return (
    /*
      The map stops where the tab bar starts.

      It used to be 100dvh minus 4rem, but the tab bar is 4rem *plus* the home
      indicator, so on any iPhone with one the map ran about 34px underneath
      it — taking the zoom buttons, the locate button and the bottom of the
      follow card with it. The controls were not missing, they were behind the
      navigation.
    */
    <div
      /*
        While a journey is on, the active-trip bar is pinned over the bottom
        of the map, and everything the map keeps down there was underneath
        it: the zoom buttons, the locate button, the key, the follow card.
        The map is told how much room that bar needs and moves its own
        furniture up, rather than each piece guessing.
      */
      style={
        {
          // The sheet's collapsed height, plus the active-trip bar when
          // there is one, so the key and the follow card clear both.
          '--map-chrome-bottom': activeTrip ? '5rem' : '7rem',
          // Markers are outlined in the map's own ground so they separate
          // from whatever they are sitting on, including their own line.
          '--gt-ground': basemapBackground(resolved),
        } as React.CSSProperties
      }
      className="relative h-[calc(100dvh-4rem-env(safe-area-inset-bottom))] w-full md:h-dvh">
      {/* size-full, not absolute: maplibre-gl.css forces position:relative on .maplibregl-map. */}
      <div
        ref={containerRef}
        className="size-full"
        style={{ background: basemapBackground(resolved) }}
        aria-label="Live GO vehicle map"
        role="application"
      />

      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 space-y-1.5 p-3 pt-safe">
        <div className="pointer-events-auto inline-flex items-center gap-2 rounded-full py-1.5 pr-3 pl-2.5 surface">
          <LiveIndicator
            freshness={error && !vehicles ? 'unavailable' : freshness}
            updatedAt={meta?.updatedAt ?? null}
            compact
          />
          {/* Nothing has been counted yet while the first answer is on its way. */}
          {vehicles ? (
            <>
              <span aria-hidden className="h-3 w-px bg-[var(--border)]" />
              <span className="tabular text-tiny font-semibold text-muted">
                {visible.length} shown
              </span>
            </>
          ) : null}
        </div>

        {/*
          Direction first, above the mode and route chips.

          GO is radial: every service runs into Union or out of it, and that
          is how a rider holds the network in their head — not as forty-four
          routes. One tap here halves what is on screen and answers the
          question the map was silent on.
        */}
        <div className="pointer-events-auto">
          <Segmented<Direction>
            value={direction}
            onChange={setDirection}
            ariaLabel="Direction of travel"
            options={[
              { value: 'all', label: 'All' },
              { value: 'to', label: 'To Union' },
              { value: 'from', label: 'From Union' },
            ]}
          />
        </div>

        <div className="map-fade relative">
        <div className="no-scrollbar pointer-events-auto flex gap-1.5 overflow-x-auto px-0.5 py-0.5">
          <FilterChip active={mode === 'all'} onClick={() => setMode('all')}>
            All
          </FilterChip>
          {activeModes.map((m) => (
            <FilterChip key={m} active={mode === m} onClick={() => setMode(m)}>
              <ModeIcon type={m} className="size-4" />
              {m === 'train' ? 'Trains' : m === 'bus' ? 'Buses' : 'Other'}
            </FilterChip>
          ))}
          <span className="mx-1 w-px shrink-0 bg-[var(--border)]" aria-hidden />
          <FilterChip active={routeId === 'all'} onClick={() => setRouteId('all')}>
            All services
          </FilterChip>
          {activeRoutes.map((route) => (
            <FilterChip key={route.id} active={routeId === route.id} onClick={() => setRouteId(route.id)}>
              <span className="size-2 rounded-full" style={{ background: route.color ?? '#888' }} aria-hidden />
              {route.name}
            </FilterChip>
          ))}
          <span className="mx-1 w-px shrink-0 bg-[var(--border)]" aria-hidden />
          <FilterChip active={showStations} onClick={() => setShowStations((v) => !v)}>
            Stations
          </FilterChip>
          <FilterChip active={showLines} onClick={() => setShowLines((v) => !v)}>
            Lines
          </FilterChip>
        </div>
        </div>
      </div>

      <MapLegend routes={routes} showStations={showStations} showLines={showLines} />

      {following ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-[calc(1.5rem+var(--map-chrome-bottom,0px))] z-10 flex justify-center px-4">
          <div className="pointer-events-auto w-full max-w-sm rounded-2xl p-3 text-small surface">
            {followed ? (
              <FollowCard
                vehicle={followed}
                trip={focusTrip && focusTrip.id === following ? focusTrip : null}
                locked={locked}
                onRecentre={() => {
                  const map = mapRef.current;
                  if (map) map.easeTo({ center: [followed.longitude, followed.latitude], zoom: Math.max(map.getZoom(), 12.5), duration: 600 });
                  settleUntilRef.current = performance.now() + 700;
                  setLocked(true);
                }}
                onStop={() => setFollowing(null)}
              />
            ) : (
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted">That trip is not reporting a position right now</span>
                <button
                  type="button"
                  onClick={() => setFollowing(null)}
                  aria-label="Stop following"
                  className="grid size-7 place-items-center rounded-full bg-[var(--bg-sunken)] text-[var(--fg-muted)]"
                >
                  ✕
                </button>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {error && !vehicles ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-[calc(1.5rem+var(--map-chrome-bottom,0px))] z-10 flex justify-center px-4">
          <p className="pointer-events-auto max-w-xs rounded-2xl px-4 py-3 text-center text-small surface">
            <span className="block font-semibold">GO real-time data is temporarily unavailable.</span>
            <span className="mt-1 block text-muted">
              {meta?.updatedAt
                ? `Last successful update ${new Date(meta.updatedAt).toLocaleTimeString()}.`
                : 'Stations and schedules are still available.'}
            </span>
          </p>
        </div>
      ) : null}

      {vehicles && visible.length === 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-[calc(1.5rem+var(--map-chrome-bottom,0px))] z-10 flex justify-center px-4">
          <p className="pointer-events-auto rounded-full px-4 py-2 text-center text-small text-muted surface">
            {vehicles.length === 0
              ? 'No vehicles are reporting positions right now.'
              : 'No vehicles match these filters.'}
          </p>
        </div>
      ) : null}

      {/* Already on a journey, the bottom edge belongs to the trip bar. The two
          were stacked, and the bar covered the only words on this sheet. */}
      {activeTrip ? null : (
        <NearbySheet
          onFocusStop={(lon, lat) => {
            const map = mapRef.current;
            if (!map) return;
            setLocked(false);
            map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 13), duration: 600 });
          }}
        />
      )}

      <VehicleSheet vehicle={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

function FollowCard({
  vehicle,
  trip,
  locked,
  onRecentre,
  onStop,
}: {
  vehicle: LiveVehicle;
  trip: TripDetail | null;
  locked: boolean;
  onRecentre: () => void;
  onStop: () => void;
}) {
  const upcoming = (trip?.stops ?? []).filter((st) => st.status === 'next' || st.status === 'upcoming');
  const next = upcoming[0];
  const nextClock = next
    ? formatClockParts(next.estimatedDeparture ?? next.scheduledDeparture ?? next.scheduledArrival)
    : null;
  const delayMin = vehicle.delaySeconds != null ? Math.trunc(vehicle.delaySeconds / 60) : 0;
  // "Moving" is a claim about now, and a four-minute-old fix cannot support
  // one. When the vehicle has gone quiet the card says that instead, because
  // a rider standing at a stop needs to know the difference between a bus
  // that is late and a bus the map has lost.
  const stale = fixAgeMs(vehicle.updatedAt) > FRESH_MS;

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 font-semibold">
            <span
              className={clsx(
                'size-2 shrink-0 rounded-full',
                stale ? 'bg-[var(--color-warn-500)]' : 'live-dot bg-signal-500',
              )}
              aria-hidden
            />
            <span className="truncate">
              {vehicle.routeName ?? 'Service'}
              {vehicle.tripNumber ? ` ${vehicle.tripNumber}` : ''}
              {vehicle.destination ? ` to ${vehicle.destination.replace(/\s+GO$/i, '')}` : ''}
            </span>
          </p>
          <p className="mt-0.5 text-muted">
            {delayMin >= 1 ? `${delayMin} min late` : 'On time'}
            {stale ? '' : `, ${motionLabel(vehicle, Date.now()).toLowerCase()}`}
          </p>
        </div>
        <button
          type="button"
          onClick={onStop}
          aria-label="Stop following"
          className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--bg-sunken)] text-[var(--fg-muted)]"
        >
          ✕
        </button>
      </div>

      {stale ? (
        <p
          className="rounded-xl px-3 py-2 text-small"
          style={{ background: 'var(--status-delayed-bg)', color: 'var(--status-delayed-fg)' }}
        >
          No position reported for {formatAge(vehicle.updatedAt)}. The marker is where it
          last said it was, not where it is now.
        </p>
      ) : null}

      {next ? (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-[var(--bg-sunken)] px-3 py-2">
          <div className="min-w-0">
            <p className="text-tiny font-medium text-faint">Next stop</p>
            <p className="truncate font-semibold">{next.stopName.replace(/\s+GO(\s+Bus)?$/i, '')}</p>
          </div>
          <div className="shrink-0 text-right">
            {nextClock?.time ? (
              <p className="tabular font-semibold">
                {nextClock.time} {nextClock.suffix}
              </p>
            ) : null}
            <p className="text-mini text-muted">
              {upcoming.length} stop{upcoming.length === 1 ? '' : 's'} left
            </p>
          </div>
        </div>
      ) : null}

      {!locked ? (
        <button
          type="button"
          onClick={onRecentre}
          className="w-full rounded-full bg-[var(--accent)] px-3 py-2 text-small font-semibold text-[var(--accent-fg)]"
        >
          Re-centre on this {vehicleWord(vehicle.vehicleType)}
        </button>
      ) : null}
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={[
        'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-small font-medium whitespace-nowrap transition-colors hairline',
        active
          ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent'
          : 'bg-[var(--bg-elevated)] text-[var(--fg-muted)]',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

function MapLegend({
  routes,
  showStations,
  showLines,
}: {
  routes: TransitRoute[];
  showStations: boolean;
  showLines: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { trip } = useActiveTrip();
  // Every bus route wears the same orange, so they are one entry and not
  // thirty; a train line is worth naming because its colour is its own.
  const trains = routes.filter((route) => route.type === 'train');
  const bus = routes.find((route) => route.type === 'bus');

  return (
    <div className="pointer-events-none absolute bottom-[calc(6rem+var(--map-chrome-bottom,0px))] left-3 z-10 flex flex-col items-start gap-1.5">
      {open ? (
        <div className="pointer-events-auto max-h-[46vh] w-[236px] overflow-y-auto rounded-2xl p-3 surface">
          <p className="pb-2 text-tiny font-medium text-faint">On this map</p>

          <ul className="space-y-1.5">
            {[...trains, ...(bus ? [{ ...bus, name: 'GO buses' }] : [])].map((route) => (
              <li key={route.id} className="flex items-center gap-2 text-tiny">
                <span
                  aria-hidden
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ background: route.color ?? '#4a5a6e' }}
                />
                <span className="min-w-0 truncate">{route.name}</span>
              </li>
            ))}
          </ul>

          <ul className="mt-2.5 space-y-1.5 border-t pt-2.5 text-tiny hairline">
            <li className="flex items-center gap-2">
              <svg aria-hidden viewBox="0 0 12 12" className="size-3 shrink-0 fill-[var(--fg-muted)]">
                <path d="M6 0.8 11 11 6 8.6 1 11Z" />
              </svg>
              Moving, pointing the way it is going
            </li>
            <li className="flex items-center gap-2">
              <span aria-hidden className="size-3 shrink-0 rounded-full bg-[var(--fg-muted)]" />
              Stopped, or direction unknown
            </li>
            <li className="flex items-center gap-2">
              <span
                aria-hidden
                className="size-3 shrink-0 rounded-full border-[1.5px] border-dashed border-[var(--fg-muted)]"
              />
              Has not reported for a while
            </li>
          </ul>

          {trip ? (
            <p className="mt-2 flex items-center gap-2 text-tiny">
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full"
                style={{ background: 'transparent', boxShadow: '0 0 0 2px var(--accent-ink)' }}
              />
              Your own service
            </p>
          ) : null}

          {showLines ? (
            <p className="mt-2 flex items-center gap-2 text-tiny">
              <span
                aria-hidden
                className="h-[3px] w-4 shrink-0 rounded-full bg-[var(--fg-muted)]"
              />
              The track the route runs on
            </p>
          ) : null}

          {showStations ? (
            <>
              <p className="mt-2 flex items-center gap-2 text-tiny">
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-[var(--fg-faint)]" />
                Station or stop
              </p>
              <p className="mt-2 flex items-center gap-2 text-tiny">
                <span
                  aria-hidden
                  className="size-2.5 shrink-0 rounded-full bg-white"
                  style={{ boxShadow: '0 0 0 2px var(--fg)' }}
                />
                Change trains here
              </p>
            </>
          ) : null}
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="pointer-events-auto flex min-h-11 items-center gap-1.5 rounded-full px-3.5 text-tiny font-bold surface"
      >
        <span aria-hidden>{open ? '\u00d7' : '\u25cf'}</span>
        {open ? 'Close' : 'Key'}
      </button>
    </div>
  );
}

function createMarkerEl(
  vehicle: LiveVehicle,
  compact: boolean,
  course: number | null,
  lineColor?: string,
  mine = false,
): HTMLElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'gt-marker';
  el.dataset.compact = compact ? 'true' : 'false';
  /*
    No chrome, and no `position`, ever.

    The pill this used to be — background, border, shadow, padding — existed
    to hold a three-line label: route, destination, lateness. Zoomed in to a
    street, a dozen of those pile on each other and on the corridor they are
    running along, and the thing you came to see is underneath them. The
    marker is an arrowhead at every zoom now; everything the label said is
    one tap away in the sheet, and still on the marker for a screen reader.

    MapLibre places a marker by writing a translate transform onto this
    very element, and that only lands where it should while the element is
    out of flow. Setting position:relative puts it back into flow and the
    translate is then measured from wherever the document happened to lay
    it out — which drew a Barrie train sitting in the middle of Lake
    Ontario. Anything inside the marker that needs a positioned ancestor
    hangs off .gt-marker-icon instead, which has one already.
  */
  // Padding, not size: the arrowhead stays 24px but the thing you have to
  // hit is 44, which is the smallest target a thumb should be asked for.
  // It is symmetrical, so the marker stays centred on its position.
  el.style.cssText =
    'display:flex;align-items:center;padding:10px;border:0;background:none;cursor:pointer;transition:transform .15s ease';
  updateMarkerEl(el, vehicle, course, lineColor, mine);
  return el;
}

/** Degrees of latitude per degree of longitude at 43.6N. */
const LAT_PER_LON = 0.726;

/** Squared distance from a point to a segment, in corrected degrees. */
function sqSegDist(
  lon: number,
  lat: number,
  a: [number, number],
  b: [number, number],
): number {
  let x = a[0];
  let y = a[1] / LAT_PER_LON;
  let dx = b[0] - x;
  let dy = b[1] / LAT_PER_LON - y;
  const py = lat / LAT_PER_LON;
  if (dx !== 0 || dy !== 0) {
    const t = ((lon - x) * dx + (py - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = b[0];
      y = b[1] / LAT_PER_LON;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  return (lon - x) ** 2 + (py - y) ** 2;
}

/** Where the name sits once its anchor has decided which side it is on. */
const offsetForSide = [
  'case',
  ['==', ['get', 'side'], 'left'],
  ['literal', [0.9, 0]],
  ['literal', [0, 0.8]],
] as unknown as [number, number];

/** Compass bearing between two positions, for the direction-of-travel arrow. */
function bearing(from: [number, number], to: [number, number]): number | null {
  const dLon = to[0] - from[0];
  const dLat = to[1] - from[1];
  // Below this the vehicle has effectively not moved; keep the previous arrow.
  if (Math.abs(dLon) < 1e-5 && Math.abs(dLat) < 1e-5) return null;
  const rad = Math.atan2(dLon * Math.cos((((to[1] + from[1]) / 2) * Math.PI) / 180), dLat);
  return ((rad * 180) / Math.PI + 360) % 360;
}

function updateMarkerEl(
  el: HTMLElement,
  vehicle: LiveVehicle,
  heading?: number | null,
  lineColor?: string,
  /** The vehicle carrying the rider's own journey. */
  mine = false,
) {
  const delayMin = vehicle.delaySeconds != null ? Math.trunc(vehicle.delaySeconds / 60) : 0;
  const late = delayMin >= 1;
  // Each line keeps its own colour so trains are told apart at a glance; lateness
  // is a separate amber tag, never a change of the line colour.
  //
  // On the dark basemap a dark line colour — Barrie's navy, Lakeshore West's
  // burgundy — sits almost on top of the map itself. --lift pulls it toward
  // white by 38% in the dark theme and 0% in the light one, so the marker
  // separates from the ground at night while the hue stays the line's own and
  // daytime is untouched.
  const tint = lineColor
    ? `color-mix(in srgb, ${lineColor} calc(100% - var(--lift)), white)`
    : 'var(--color-signal-500)';

  // The rider's own vehicle keeps its line colour — that is still how you know
  // which service it is — but gains a bright ring and a label, so it is findable
  // among a hundred others without hunting.
  el.dataset.mine = mine ? 'true' : 'false';
  el.dataset.mode = vehicle.vehicleType;

  // Whether this is where the vehicle is, or where it was when it last said.
  // A marker drawn from a four-minute-old fix is not live and must not look
  // it — that difference is the whole of "the bus is not moving accurately".
  const stale = fixAgeMs(vehicle.updatedAt) > FRESH_MS;
  el.dataset.stale = stale ? 'true' : 'false';

  /*
    The marker is the direction.

    A train covers about a pixel per poll at regional zoom, so "which way is
    it going" cannot be answered by watching it move — it has to be stated.
    It used to be stated by a 12px tick welded to the side of a circle,
    which at the size these are drawn is not a shape anyone can read. The
    marker is now the arrowhead itself: one form, pointing.

    A vehicle reporting itself stopped is drawn as a plain dot, because a
    stationary train has no heading to claim. A fix minutes old is drawn in
    outline, dashed, keeping whichever shape it had — the same language the
    rest of the app uses for a position that is the best answer available
    rather than a current one.
  */
  if (heading != null) el.dataset.heading = String(Math.round(heading));
  const course = el.dataset.heading ? Number(el.dataset.heading) : null;
  const points = vehicle.isMoving !== false && course != null;
  const spin = points ? ` transform="rotate(${course})"` : '';
  const ARROW = 'M0 -10 L8.6 8 L0 3.4 L-8.6 8 Z';
  const body = stale
    ? points
      ? `<path d="${ARROW}" fill="none" stroke="${tint}" stroke-width="2.2" stroke-dasharray="3.4 2.6" stroke-linejoin="round"${spin}/>`
      : `<circle r="6.6" fill="none" stroke="${tint}" stroke-width="2.2" stroke-dasharray="3.4 2.6"/>`
    : points
      ? `<path d="${ARROW}" fill="${tint}" stroke="var(--gt-ground)" stroke-width="1.7" stroke-linejoin="round"${spin}/>`
      : `<circle r="6.8" fill="${tint}" stroke="var(--gt-ground)" stroke-width="1.7"/>`;

  /*
    The trip number, in a box beside the marker, for the one vehicle being
    followed. Hidden by CSS for everyone else — a hundred of these at once
    would be a wall of numbers, but on the vehicle you are actually tracking
    it is the thing that tells you you are looking at the right train.

    It is GO's own trip number, not a label invented for the map.
  */
  const code = vehicle.tripNumber
    ? `<span class="gt-marker-code" style="--gt-code:${tint}">${escapeHtml(vehicle.tripNumber)}</span>`
    : '';

  el.innerHTML = `
    <span class="gt-marker-icon" style="position:relative;display:grid;place-items:center;width:24px;height:24px;flex:none">
      <svg viewBox="-12 -12 24 24" width="24" height="24" aria-hidden>${body}</svg>
      ${code}
    </span>`;

  el.setAttribute(
    'aria-label',
    `${vehicle.vehicleType === 'bus' ? 'GO Bus' : 'GO Train'} ${vehicle.routeName ?? ''} to ${
      vehicle.destination ?? 'unknown destination'
    }${late ? `, ${delayMin} minutes late` : ''}${
      stale ? `, last reported its position ${formatAge(vehicle.updatedAt)}` : ''
    }`,
  );
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
