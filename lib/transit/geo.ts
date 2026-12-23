/** Great-circle distance in kilometres. Used for "nearby" sorting. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function formatDistance(km: number): string {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

/** Distance in km from a point to the segment a-b, on a local flat approximation. */
export function distanceToSegmentKm(
  lat: number,
  lon: number,
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180);
  const ky = 110.57;
  const px = (lon - a.lon) * kx;
  const py = (lat - a.lat) * ky;
  const bx = (b.lon - a.lon) * kx;
  const by = (b.lat - a.lat) * ky;
  const len2 = bx * bx + by * by;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
  return Math.hypot(px - t * bx, py - t * by);
}

/**
 * How far along the leg a-b a point is, 0 at `a` and 1 at `b`, by projecting it
 * onto the leg. Used to place a moving vehicle between two stops.
 */
export function progressAlongLeg(
  lat: number,
  lon: number,
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180);
  const ky = 110.57;
  const px = (lon - a.lon) * kx;
  const py = (lat - a.lat) * ky;
  const bx = (b.lon - a.lon) * kx;
  const by = (b.lat - a.lat) * ky;
  const len2 = bx * bx + by * by;
  return len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
}

/**
 * The stretch of a route's published path that one trip covers, or null when
 * the path is not really this trip's.
 *
 * Joining stops with straight lines draws the Lakeshore trains across the
 * water and a highway coach over farmland. The feed carries one path per
 * route, so a trip on another branch of it can stray off that path — and then
 * a sketch that visits the right stops beats a precise line that does not.
 */
export function pathForTrip(
  path: Array<[number, number]>,
  stops: Array<[number, number]>,
  toleranceKm = 1,
): Array<[number, number]> | null {
  if (path.length < 2 || stops.length < 2) return null;
  const nearest = (stop: [number, number]) => {
    let index = 0;
    let km = Infinity;
    for (let i = 0; i < path.length; i++) {
      const d = distanceKm(stop[1], stop[0], path[i][1], path[i][0]);
      if (d < km) {
        km = d;
        index = i;
      }
    }
    // Between two far-apart vertices the line can still run through the stop.
    for (const i of [index - 1, index]) {
      const a = path[i];
      const b = path[i + 1];
      if (!a || !b) continue;
      km = Math.min(
        km,
        distanceToSegmentKm(stop[1], stop[0], { lat: a[1], lon: a[0] }, { lat: b[1], lon: b[0] }),
      );
    }
    return { index, km };
  };
  const hits = stops.map(nearest);
  if (hits.some((hit) => hit.km > toleranceKm)) return null;
  const from = Math.min(hits[0].index, hits[hits.length - 1].index);
  const to = Math.max(hits[0].index, hits[hits.length - 1].index);
  return to > from ? path.slice(from, to + 1) : null;
}
