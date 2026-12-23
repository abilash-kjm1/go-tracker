'use client';

import 'maplibre-gl/dist/maplibre-gl.css';

import maplibregl, { type GeoJSONSource, type Map as MapLibreMap, type Marker } from 'maplibre-gl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatClockParts } from '@/lib/transit/time';
import { basemapBackground, basemapStyle } from '@/components/map/mapStyle';
import { vehicleWord } from '@/components/ui/primitives';
import { useTheme } from '@/lib/client/theme';
import { useTransit } from '@/lib/client/useTransit';
import { pathForTrip } from '@/lib/transit/geo';
import { isStaleFix, markerMotion } from '@/lib/transit/liveness';
import type { RouteLine, TripDetail } from '@/lib/transit/types';

type Point = [number, number];
type View = 'follow' | 'route' | 'free';

const FOLLOW_ZOOM = 12.6;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The trip's own map: the road or track it runs on, its stops, and the vehicle.
 * Small, always visible on the trip page, and it keeps the vehicle centred — no
 * hunting for it among every other service.
 */
export function TripMap({ trip }: { trip: TripDetail }) {
  // Fitting the whole corridor makes a moving vehicle look frozen — it covers
  // about a pixel a minute at that scale. Default to riding with it.
  const [view, setView] = useState<View>('follow');
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const fixRef = useRef<{ fixAt: number; lat: number; lon: number } | null>(null);
  const viewRef = useRef<View>(view);
  viewRef.current = view;
  const { resolved } = useTheme();
  const styledFor = useRef(resolved);

  const { data: lines } = useTransit<RouteLine[]>('/api/transit/lines');

  const located = trip.stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  const stopKey = located.map((s) => s.stopId).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const points = useMemo(() => located.map((s) => [s.lon!, s.lat!] as Point), [stopKey]);

  // The published path where it is this trip's; the stops joined up where not.
  const path = useMemo(() => {
    const line = lines?.find((l) => l.id === trip.routeId);
    return (line && pathForTrip(line.points, points)) ?? points;
  }, [lines, trip.routeId, points]);

  const nextIndex = Math.max(
    located.findIndex((s) => s.status === 'next'),
    located.findIndex((s) => s.status === 'current'),
    located.findIndex((s) => s.status !== 'departed'),
  );
  const journey = {
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'LineString' as const, coordinates: path },
  };
  const stops = {
    type: 'FeatureCollection' as const,
    features: located.map((s, i) => {
      const clock = formatClockParts(s.estimatedDeparture ?? s.scheduledDeparture ?? s.scheduledArrival);
      return {
        type: 'Feature' as const,
        properties: {
          name: s.stopName.replace(/\s+GO(\s+Bus)?$/i, ''),
          time: clock.time ? `${clock.time} ${clock.suffix}`.trim() : '',
          state: s.status === 'departed' ? 'past' : i === nextIndex ? 'next' : 'ahead',
        },
        geometry: { type: 'Point' as const, coordinates: [s.lon as number, s.lat as number] },
      };
    }),
  };

  const vehicle = trip.vehicle;
  const lat = vehicle?.latitude;
  const lon = vehicle?.longitude;
  const updatedAt = vehicle?.updatedAt;
  const hasVehicle = Number.isFinite(lat) && Number.isFinite(lon);
  const word = vehicleWord(trip.vehicleType);

  const frame = useCallback(
    (duration: number) => {
      const map = mapRef.current;
      if (!map) return;
      const at = fixRef.current;
      if (viewRef.current === 'follow' && at) {
        map.easeTo({ center: [at.lon, at.lat], zoom: FOLLOW_ZOOM, duration });
      } else if (points.length > 1) {
        const bounds = points.reduce(
          (acc, p) => acc.extend(p),
          new maplibregl.LngLatBounds(points[0], points[0]),
        );
        map.fitBounds(bounds, { padding: 36, duration });
      }
    },
    [points],
  );

  /*
    Draws the journey, building its layers if the style has none.

    Run on every style load, not just the first. Switching theme replaces the
    whole style, layers included, and these used to be added once on the map's
    own load event — so changing to dark left a bare map with a dot on it.
  */
  const draw = useRef<() => void>(() => {});
  draw.current = () => {
    const map = mapRef.current;
    if (!map || !map.getStyle()) return;
    const existing = map.getSource('journey') as GeoJSONSource | undefined;
    if (existing) {
      existing.setData(journey);
      (map.getSource('journey-stops') as GeoJSONSource).setData(stops);
      return;
    }
    const dark = resolved === 'dark';
    const ground = basemapBackground(resolved);
    const color = trip.routeColor ?? '#0b4fd6';
    map.addSource('journey', { type: 'geojson', data: journey });
    map.addSource('journey-stops', { type: 'geojson', data: stops });
    map.addLayer({
      id: 'journey-casing',
      type: 'line',
      source: 'journey',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': dark ? '#eff4fa' : '#ffffff', 'line-width': 7, 'line-opacity': dark ? 0.35 : 1 },
    });
    map.addLayer({
      id: 'journey-line',
      type: 'line',
      source: 'journey',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': 4 },
    });
    map.addLayer({
      id: 'journey-stops',
      type: 'circle',
      source: 'journey-stops',
      paint: {
        'circle-radius': ['match', ['get', 'state'], 'next', 7, 4.5],
        'circle-color': ['match', ['get', 'state'], 'past', '#94a4b6', 'next', dark ? '#7db0ff' : '#0b4fd6', ground],
        'circle-stroke-color': ['match', ['get', 'state'], 'past', ground, 'next', '#ffffff', color],
        'circle-stroke-width': ['match', ['get', 'state'], 'next', 2.5, 2],
      },
    });
    // Every stop is named, so a moving vehicle can be read against the map.
    map.addLayer({
      id: 'journey-stop-labels',
      type: 'symbol',
      source: 'journey-stops',
      layout: {
        'text-field': ['format', ['get', 'name'], {}, '\n', {}, ['get', 'time'], { 'font-scale': 0.85 }],
        'text-font': ['noto_sans_regular'],
        'text-size': 12,
        'text-anchor': 'top',
        'text-offset': [0, 0.9],
        'text-optional': true,
      },
      paint: {
        'text-color': dark ? '#eff4fa' : '#0c1b2e',
        'text-halo-color': ground,
        'text-halo-width': 1.6,
      },
    });
  };

  // ---- create ------------------------------------------------------------
  const drawable = points.length > 1;
  useEffect(() => {
    if (!containerRef.current || !drawable) return;
    styledFor.current = resolved;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: basemapStyle(resolved),
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      // A map in the middle of a page must not swallow the page's own scroll.
      cooperativeGestures: false,
      scrollZoom: false,
    });
    mapRef.current = map;
    map.on('style.load', () => draw.current());
    // Dragging hands the camera back to the rider.
    map.on('dragstart', () => setView('free'));
    frame(0);

    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      fixRef.current = null;
    };
    // Rebuilt only when the journey itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip.id, drawable]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || styledFor.current === resolved) return;
    styledFor.current = resolved;
    map.setStyle(basemapStyle(resolved));
  }, [resolved]);

  // Passed, next and ahead follow the vehicle; the path arrives a moment late.
  const states = stops.features.map((f) => f.properties.state + f.properties.time).join();
  useEffect(() => {
    if (mapRef.current?.getSource('journey')) draw.current();
  }, [states, path]);

  useEffect(() => {
    if (view !== 'free') frame(600);
  }, [view, frame]);

  // ---- vehicle -----------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !hasVehicle) return;
    const next = { fixAt: Date.parse(updatedAt ?? '') || Date.now(), lat: lat!, lon: lon! };
    const previous = fixRef.current;
    fixRef.current = next;

    if (!markerRef.current) {
      const el = document.createElement('div');
      el.className = 'live-dot';
      el.style.cssText =
        'width:22px;height:22px;border-radius:999px;background:var(--accent);border:3px solid #fff;box-shadow:0 2px 8px rgb(0 0 0 /.35);--pulse:var(--accent)';
      el.setAttribute('role', 'img');
      markerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([next.lon, next.lat])
        .addTo(map);
      frame(0);
      return;
    }

    // The same rule the live map follows: ease onto the reported position and
    // stand on it, and never glide across a gap no vehicle could have driven.
    const marker = markerRef.current;
    const from = marker.getLngLat();
    const { teleported, durationMs } = previous
      ? markerMotion(previous, next)
      : { teleported: true, durationMs: 1 };
    const place = (at: Point) => {
      marker.setLngLat(at);
      if (viewRef.current === 'follow') map.jumpTo({ center: at });
    };
    if (teleported || reducedMotion()) {
      place([next.lon, next.lat]);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / durationMs));
      const eased = 1 - (1 - t) ** 3;
      place([from.lng + (next.lon - from.lng) * eased, from.lat + (next.lat - from.lat) * eased]);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [lat, lon, updatedAt, hasVehicle, frame]);

  const stale = hasVehicle && isStaleFix(updatedAt);
  useEffect(() => {
    const el = markerRef.current?.getElement();
    if (!el) return;
    el.style.opacity = stale ? '0.55' : '1';
    el.setAttribute('aria-label', stale ? `Where the ${word} last reported` : `Live ${word} position`);
  }, [stale, word, lat, lon]);

  if (!drawable) return null;

  return (
    <div
      className="relative h-[220px] w-full overflow-hidden rounded-3xl border hairline"
      style={{ background: basemapBackground(resolved) }}
    >
      <div ref={containerRef} className="size-full" />

      {hasVehicle ? (
        <button
          type="button"
          onClick={() => setView((v) => (v === 'follow' ? 'route' : 'follow'))}
          className="absolute top-2 right-2 min-h-10 rounded-full px-4 text-small font-semibold surface"
        >
          {view === 'follow' ? 'Whole route' : `Follow ${word}`}
        </button>
      ) : (
        <p className="absolute inset-x-2 bottom-2 rounded-xl px-3 py-2 text-center text-tiny surface">
          No live position yet. The route and times are from the timetable.
        </p>
      )}
    </div>
  );
}
