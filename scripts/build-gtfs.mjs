/**
 * Builds compact GTFS snapshots used for static data (stops, routes) and
 * scheduled departures. The upstream real-time service only reports live train
 * positions, so the schedule is what gives us bus coverage and the baseline
 * every live delay is applied to.
 *
 *   node scripts/build-gtfs.mjs [--days 14] [--zip path/to/GO_GTFS.zip]
 *
 * Output (git-ignored, regenerate when the feed window expires):
 *   data/gtfs/meta.json
 *   data/gtfs/routes.json
 *   data/gtfs/stops.json
 *   data/gtfs/lines.json
 *   data/gtfs/fares.json
 *   data/gtfs/schedule/YYYYMMDD.json
 */
import AdmZip from 'adm-zip';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GTFS_URL =
  process.env.GTFS_URL ??
  'https://assets.metrolinx.com/raw/upload/Documents/Metrolinx/Open%20Data/GO-GTFS.zip';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const DAYS = Number(argOf('days', '14'));
const ZIP_ARG = argOf('zip', null);
const OUT = new URL('../data/gtfs/', import.meta.url);

const log = (...m) => console.log('[gtfs]', ...m);

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function csvRows(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.length);
  const header = parseCsvLine(lines[0].replace(/^\ufeff/, ''));
  return lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    const row = {};
    header.forEach((h, i) => {
      row[h] = cells[i] ?? '';
    });
    return row;
  });
}

/** GTFS times can exceed 24h ("25:10:00" = 1:10am next day). Keep the raw seconds. */
function toSeconds(hms) {
  const m = /^(\d+):(\d{2}):(\d{2})$/.exec(hms.trim());
  if (!m) return null;
  return +m[1] * 3600 + +m[2] * 60 + +m[3];
}

/**
 * GO dates its route ids ("11260127-LW"), so a line is renamed with every new
 * timetable and appears twice while two overlap. The tail is what is stable.
 * Mirrored in lib/transit/routeId.ts for ids saved before this was done.
 */
const stableRouteId = (id) => id.replace(/^\d{8}-/, '');

const routeType = (t) => (t === '2' ? 'train' : t === '3' ? 'bus' : 'unknown');

/* ---- route geometry ------------------------------------------------------

   shapes.txt is 15 MB of GPS breadcrumbs and the map needs one drawable line
   per route, so two decisions have to be made and neither is obvious.

   WHICH SHAPE. A route has up to seven of them: the full run, the short
   turns, the odd trip that detours via a park-and-ride. Most-used is wrong,
   and measurably so — it drew Lakeshore West as Aldershot to Union and
   Kitchener as Bramalea to Union, because on both lines the short turns
   outnumber the full run. A line on a map is a claim about where the route
   goes, and those two claims were false.

   So: the longest of the shapes the route actually runs, by metres on the
   ground rather than by number of points, since the feed does not sample
   every shape at the same spacing. Shapes carrying a single trip in the
   whole window are left out — that is one bus on one morning, not the shape
   of the route.

   HOW MUCH OF IT. The raw breadcrumbs are spaced metres apart, which no
   screen can show and no phone should download. Douglas-Peucker keeps the
   points that carry the shape and drops the ones between them, to a
   tolerance measured in metres rather than degrees — a degree of longitude
   is 0.73 of a degree of latitude up here, and ignoring that would simplify
   east-west track harder than north-south track.
*/

/** Trips in the window a shape needs before it counts as one the route runs. */
const MIN_TRIPS = 2;
/** Metres a point may be from the line drawn without it. */
const SIMPLIFY_M = 25;
const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LON = 80_900; // at 43.6N

/** Length of a lon/lat path in metres, flat-earth, which is ample locally. */
function pathLengthM(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = (points[i][0] - points[i - 1][0]) * M_PER_DEG_LON;
    const dy = (points[i][1] - points[i - 1][1]) * M_PER_DEG_LAT;
    total += Math.hypot(dx, dy);
  }
  return total;
}

/** Square of the distance from p to the segment ab, in metres. */
function sqSegDistM(p, a, b) {
  let x = a[0];
  let y = a[1];
  let dx = b[0] - x;
  let dy = b[1] - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = b[0];
      y = b[1];
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  dx = (p[0] - x) * M_PER_DEG_LON;
  dy = (p[1] - y) * M_PER_DEG_LAT;
  return dx * dx + dy * dy;
}

/** Douglas-Peucker, iterative so a long shape cannot blow the stack. */
function simplify(points, toleranceM) {
  if (points.length < 3) return points.slice();
  const tol = toleranceM * toleranceM;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let worst = 0;
    let at = -1;
    for (let i = first + 1; i < last; i++) {
      const d = sqSegDistM(points[i], points[first], points[last]);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0 && worst > tol) {
      keep[at] = 1;
      stack.push([first, at], [at, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * Service dates to build, as YYYYMMDD in TORONTO time.
 *
 * "Today" has to be Toronto's today, not the build machine's: Vercel builds in
 * UTC, so from about 8pm Toronto the machine is already on tomorrow, and using
 * its calendar would start the snapshot a day late and drop today's timetable.
 *
 * Starts one day back because trips after midnight ("25:10:00") stay filed
 * under the previous service date until about 4am.
 */
function dateKeys(days) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const [y, m, d] = fmt
    .format(new Date())
    .split('-')
    .map(Number);

  const keys = [];
  for (let i = -1; i < days; i++) {
    // Pure calendar arithmetic in UTC, so it never depends on the host's zone.
    const x = new Date(Date.UTC(y, m - 1, d + i));
    keys.push(
      `${x.getUTCFullYear()}${String(x.getUTCMonth() + 1).padStart(2, '0')}${String(x.getUTCDate()).padStart(2, '0')}`,
    );
  }
  return keys;
}

async function loadZip() {
  if (ZIP_ARG) {
    log('using local zip', ZIP_ARG);
    return new AdmZip(await readFile(ZIP_ARG));
  }
  log('downloading', GTFS_URL);
  const res = await fetch(GTFS_URL, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`GTFS download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  log(`downloaded ${(buf.length / 1e6).toFixed(1)} MB`);
  return new AdmZip(buf);
}

async function main() {
  const zip = await loadZip();
  const text = (name) => zip.readAsText(name, 'utf8');

  const feedInfo = csvRows(text('feed_info.txt'))[0] ?? {};
  const routes = csvRows(text('routes.txt'));
  const stops = csvRows(text('stops.txt'));
  log(`routes=${routes.length} stops=${stops.length} feed=${feedInfo.feed_version ?? '?'}`);

  const routeById = new Map(
    routes.map((r) => [
      stableRouteId(r.route_id),
      {
        id: stableRouteId(r.route_id),
        code: r.route_short_name || r.route_id,
        name: r.route_long_name || r.route_short_name || r.route_id,
        type: routeType(r.route_type),
        color: r.route_color ? `#${r.route_color}` : null,
        textColor: r.route_text_color ? `#${r.route_text_color}` : null,
      },
    ]),
  );

  log(`lines after merging timetables: ${routeById.size}`);

  // Only keep trips inside the requested date window; in this feed service_id is the date.
  const wanted = new Set(dateKeys(DAYS));
  const availableServices = new Set(
    csvRows(text('calendar_dates.txt'))
      .filter((r) => r.exception_type === '1')
      .map((r) => r.service_id),
  );
  const dates = [...wanted].filter((d) => availableServices.has(d));
  if (!dates.length) {
    throw new Error(
      `GTFS feed covers none of the next ${DAYS} days (feed window ${feedInfo.feed_start_date}-${feedInfo.feed_end_date}). Download a fresher feed.`,
    );
  }
  log(`building ${dates.length} days: ${dates[0]}..${dates.at(-1)}`);

  const tripMeta = new Map();
  for (const t of csvRows(text('trips.txt'))) {
    if (!wanted.has(t.service_id)) continue;
    const routeId = stableRouteId(t.route_id);
    if (!routeById.has(routeId)) continue;
    // trip_id looks like 20260920-LW-1639; the tail is the public trip number.
    const tripNumber = t.trip_id.split('-').at(-1) ?? '';
    tripMeta.set(t.trip_id, {
      id: t.trip_id,
      date: t.service_id,
      number: tripNumber,
      routeId,
      headsign: t.trip_headsign,
      // GO runs lettered variants of a route (12, 12B, 12D) that serve
      // different stops — riders need the letter, not just the number.
      variant: (t.route_variant || '').trim(),
      direction: t.direction_id === '1' ? 1 : 0,
      shapeId: t.shape_id || null,
      stops: [],
    });
  }
  log(`trips in window: ${tripMeta.size}`);

  // One drawable line per route: see the note above simplify().
  const useCount = new Map();
  for (const trip of tripMeta.values()) {
    if (!trip.shapeId) continue;
    let per = useCount.get(trip.routeId);
    if (!per) useCount.set(trip.routeId, (per = new Map()));
    per.set(trip.shapeId, (per.get(trip.shapeId) ?? 0) + 1);
  }
  const shapeForRoute = new Map();
  for (const [rid, per] of useCount) {
    const run = [...per].filter(([, n]) => n >= MIN_TRIPS).map(([sid]) => sid);
    shapeForRoute.set(rid, run.length ? run : [...per.keys()]);
  }
  const candidates = new Set([...shapeForRoute.values()].flat());
  log(`shape candidates: ${candidates.size} across ${shapeForRoute.size} routes`);

  /*
    Parsed by hand rather than through csvRows: shapes.txt is 400k rows of
    plain numbers, and turning each into a named object costs a few hundred
    megabytes to throw away a moment later. No field here can contain a
    quoted comma, so splitting on the comma is safe.
  */
  const shapePoints = new Map();
  {
    const lines = text('shapes.txt').split(/\r?\n/);
    const head = parseCsvLine(lines[0].replace(/^\ufeff/, ''));
    const iId = head.indexOf('shape_id');
    const iLat = head.indexOf('shape_pt_lat');
    const iLon = head.indexOf('shape_pt_lon');
    const iSeq = head.indexOf('shape_pt_sequence');
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const c = lines[i].split(',');
      const id = c[iId];
      if (!candidates.has(id)) continue;
      let pts = shapePoints.get(id);
      if (!pts) shapePoints.set(id, (pts = []));
      pts.push([Number(c[iLon]), Number(c[iLat]), Number(c[iSeq])]);
    }
  }

  const lineOut = [];
  for (const [rid, sids] of shapeForRoute) {
    const route = routeById.get(rid);
    if (!route) continue;
    let best = null;
    let bestM = -1;
    for (const sid of sids) {
      const pts = shapePoints.get(sid);
      if (!pts || pts.length < 2) continue;
      const path = pts
        .slice()
        .sort((a, b) => a[2] - b[2])
        .map(([lon, lat]) => [lon, lat])
        .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
      const metres = pathLengthM(path);
      if (metres > bestM) {
        bestM = metres;
        best = path;
      }
    }
    if (!best || best.length < 2) continue;
    const ordered = best;
    const thin = simplify(ordered, SIMPLIFY_M).map(([lon, lat]) => [
      Math.round(lon * 1e5) / 1e5,
      Math.round(lat * 1e5) / 1e5,
    ]);
    // No colour and no mode here on purpose: routes.json already holds both,
    // and getRoutes() repaints every bus to one colour because GTFS gives a
    // bus the same colour as the train corridor it parallels. A second copy
    // of the colour here would be the unrepainted one, and the map would
    // quietly draw bus routes as train lines.
    lineOut.push({ id: rid, points: thin, type: route.type });
  }
  // Buses first so a map drawing them in order puts the train lines on top.
  lineOut.sort((a, b) =>
    a.type === b.type ? a.id.localeCompare(b.id) : a.type === 'train' ? 1 : -1,
  );
  for (const line of lineOut) delete line.type;
  log(
    `lines: ${lineOut.length} (${lineOut.reduce((n, l) => n + l.points.length, 0)} points after simplifying)`,
  );

  // stop_times.txt is ~108 MB, so stream it off disk instead of holding it in memory.
  const tmpName = `gtfs-stop-times-${process.pid}.txt`;
  const tmp = join(tmpdir(), tmpName);
  zip.extractEntryTo('stop_times.txt', tmpdir(), false, true, false, tmpName);
  let header = null;
  let kept = 0;
  const rl = createInterface({ input: createReadStream(tmp, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    if (!header) {
      header = parseCsvLine(line.replace(/^﻿/, ''));
      continue;
    }
    const c = parseCsvLine(line);
    const trip = tripMeta.get(c[0]);
    if (!trip) continue;
    trip.stops.push([c[3], toSeconds(c[1]), toSeconds(c[2]), Number(c[4]) || 0]);
    kept++;
  }
  await rm(tmp, { force: true });
  log(`stop_times kept: ${kept}`);

  // Which modes and routes actually serve each stop, so the UI can filter honestly.
  const stopModes = new Map();
  const stopRoutes = new Map();
  for (const trip of tripMeta.values()) {
    const mode = routeById.get(trip.routeId)?.type ?? 'unknown';
    for (const s of trip.stops) {
      if (!stopModes.has(s[0])) stopModes.set(s[0], new Set());
      if (!stopRoutes.has(s[0])) stopRoutes.set(s[0], new Set());
      stopModes.get(s[0]).add(mode);
      stopRoutes.get(s[0]).add(trip.routeId);
    }
  }

  await mkdir(new URL('schedule/', OUT), { recursive: true });

  const stopOut = stops
    .map((s) => ({
      id: s.stop_id,
      name: s.stop_name,
      lat: Number(s.stop_lat),
      lon: Number(s.stop_lon),
      code: s.stop_code || s.stop_id,
      url: s.stop_url || null,
      wheelchair: s.wheelchair_boarding === '1',
      modes: [...(stopModes.get(s.stop_id) ?? [])].sort(),
      routeIds: [...(stopRoutes.get(s.stop_id) ?? [])].sort(),
    }))
    .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
    .sort((a, b) => a.name.localeCompare(b.name));

  await writeFile(new URL('stops.json', OUT), JSON.stringify(stopOut));
  await writeFile(new URL('routes.json', OUT), JSON.stringify([...routeById.values()]));
  await writeFile(new URL('lines.json', OUT), JSON.stringify(lineOut));

  /*
    GO charges by zone: every stop is in one, and the feed prices every pair of
    them. Kept in cents, so no sum is ever done on 9.7. A feed without its fare
    tables must not stop a deploy, since the timetable matters more than a price.
  */
  const fares = { zones: {}, prices: {} };
  if (zip.getEntry('fare_rules.txt') && zip.getEntry('fare_attributes.txt')) {
    const cents = new Map(
      csvRows(text('fare_attributes.txt'))
        .filter((f) => f.currency_type === 'CAD' && Number(f.price) > 0)
        .map((f) => [f.fare_id, Math.round(Number(f.price) * 100)]),
    );
    for (const s of stops) if (s.zone_id) fares.zones[s.stop_id] = s.zone_id;
    for (const r of csvRows(text('fare_rules.txt'))) {
      const price = cents.get(r.fare_id);
      if (price) (fares.prices[r.origin_id] ??= {})[r.destination_id] = price;
    }
  }
  const farePairs = Object.values(fares.prices).reduce((n, to) => n + Object.keys(to).length, 0);
  if (!farePairs) console.warn('[gtfs] WARNING: no fares in this feed, so the app will show no prices');
  await writeFile(new URL('fares.json', OUT), JSON.stringify(fares));
  log(`fares: ${farePairs} zone pairs`);

  let written = 0;
  for (const date of dates) {
    const trips = [...tripMeta.values()]
      .filter((t) => t.date === date && t.stops.length)
      .map((t) => {
        t.stops.sort((a, b) => a[3] - b[3]);
        return {
          i: t.id,
          n: t.number,
          r: t.routeId,
          h: t.headsign,
          v: t.variant || undefined,
          d: t.direction,
          s: t.stops.map(([stopId, arr, dep]) => [stopId, arr, dep]),
        };
      });
    await writeFile(new URL(`schedule/${date}.json`, OUT), JSON.stringify({ date, trips }));
    written += trips.length;
    log(`  ${date}: ${trips.length} trips`);
  }

  await writeFile(
    new URL('meta.json', OUT),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        feedVersion: feedInfo.feed_version ?? null,
        feedStart: feedInfo.feed_start_date ?? null,
        feedEnd: feedInfo.feed_end_date ?? null,
        publisher: feedInfo.feed_publisher_name ?? 'Metrolinx',
        dates,
        stops: stopOut.length,
        routes: routeById.size,
        lines: lineOut.length,
        trips: written,
      },
      null,
      2,
    ),
  );
  log('done');
}

main().catch((err) => {
  console.error('[gtfs] failed:', err);
  process.exit(1);
});
