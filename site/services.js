// === CONTEXT ===
// Purpose:     All requests to foreign services: walking times, routes and reach areas
//              (Valhalla), address search (Nominatim), landmarks near home (Wikipedia).
// Decisions:   One request per second and service, in order. Nominatim's policy demands it;
//              the public Valhalla server is donated and rate-limited.
//              A waiting request is dropped when its answer is no longer wanted, so quick
//              edits do not pile up.
//              GET with ?json= instead of POST: a plain request without CORS preflight.
// Constraints: Nominatim forbids search while typing: call search() on submit only.
//              It identifies the app by the Referer header, so the page must not suppress it.
//              Hosts here must also be listed in the Content-Security-Policy of index.html.
// Invariants:  To use an own Valhalla server, VALHALLA (and the policy) is all that changes.
// Related:     app.js calls this; line decoding is in core.js.
// Limitations: The limit holds per open page. Nominatim counts all users of an app together, so many
//              visitors at once would exceed it.
// === END CONTEXT ===
import { decodeLine, landmarks, Problem, toLocal } from './core.js';

const VALHALLA = 'https://valhalla1.openstreetmap.de';
const NOMINATIM = 'https://nominatim.openstreetmap.org';
const GAP_MS = 1000;
const TIMEOUT_MS = 20000;
const MAX_TIMES_M = 29000;                 // the server refuses the whole table if one place is over 30 km away (seen 2026-12-27)

const queues = {};
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Resolves to undefined when the answer is no longer wanted.
// CTX: The only place that calls fetch. service is 'routing', 'search' or 'wiki' and builds the message keys <service>Down,
// <service>Busy, <service>Error; a search for these keys in the code finds nothing.
// Depends: site/lang/en.js:routingDown, site/lang/en.js:searchDown, site/lang/en.js:wikiDown (and Busy, Error), site/index.html:connect-src
function get(host, service, path, wanted = () => true) {
  const q = queues[host] ??= { tail: Promise.resolve(), last: -Infinity };
  const run = q.tail.then(async () => {
    if (!wanted()) return undefined;
    await sleep(q.last + GAP_MS - performance.now());
    if (!wanted()) return undefined;
    q.last = performance.now();
    let res;
    try {
      res = await fetch(host + path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new Problem(`${service}Down`);
    }
    if (res.status === 429) throw new Problem(`${service}Busy`);
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      // Valhalla: 154 = too far apart, 170/171/442 = no walkable connection
      if ([154, 170, 171, 442].includes(body?.error_code)) throw new Problem('noRouteFound');
      throw new Problem(`${service}Error`, { status: res.status });
    }
    return body;
  });
  q.tail = run.catch(() => {});
  return run;
}

const at = ({ lat, lon }) => ({ lat, lon });
const valhalla = (action, body, wanted) =>
  get(VALHALLA, 'routing', `/${action}?json=${encodeURIComponent(JSON.stringify({ ...body, costing: 'pedestrian' }))}`, wanted);

// -> {time (s), km, line [[lon, lat]]}
export async function walk(from, to, wanted) {
  const r = await valhalla('route', { locations: [at(from), at(to)], directions_type: 'none' }, wanted);
  return r && { time: r.trip.summary.time, km: r.trip.summary.length, line: r.trip.legs.flatMap(l => decodeLine(l.shape)) };
}

// -> seconds per target, null where there is no way on foot
export async function walkTimes(from, targets, wanted) {
  const near = targets.filter(t => Math.hypot(...toLocal([t.lon, t.lat], from)) < MAX_TIMES_M);
  if (!near.length) return targets.map(() => null);
  const r = await valhalla('sources_to_targets', { sources: [at(from)], targets: near.map(at) }, wanted);
  return r && targets.map(t => r.sources_to_targets[0][near.indexOf(t)]?.time ?? null);
}

// -> {10: geometry, 20: ..., 30: ...}
export async function reach(from, minutes, wanted) {
  const r = await valhalla('isochrone',
    { locations: [at(from)], contours: minutes.map(time => ({ time })), polygons: true, generalize: 20 }, wanted);
  return r && Object.fromEntries(r.features.map(f => [f.properties.contour, f.geometry]));
}

// near: optional {lat, lon} that ranks close results first; rounded, as Nominatim need not know it exactly.
// OSM knows a station also by the points where trains stop on the tracks, under the same name. Walks from there
// can be minutes longer (Bologna: 22 instead of 15), so they go last and are named as what they are.
export async function search(text, near, language) {
  const q = new URLSearchParams({ format: 'jsonv2', limit: 10, q: text, 'accept-language': language });
  if (near) {
    const [x, y] = [Math.round(near.lon * 5) / 5, Math.round(near.lat * 5) / 5];
    q.set('viewbox', [x - 0.3, y + 0.3, x + 0.3, y - 0.3].join());
  }
  const r = await get(NOMINATIM, 'search', `/search?${q}`);
  const isStop = p => p.category === 'railway' && p.type === 'stop';
  return [...r.filter(p => !isStop(p)), ...r.filter(isStop)].slice(0, 5).map(p => ({
    name: p.name || p.display_name.split(',').slice(0, 2).join(','),
    type: isStop(p) ? 'stop' : p.type,
    detail: p.display_name, lat: +p.lat, lon: +p.lon,
  }));
}

// CTX: Landmarks around home with walking times, nearest first; asked for only when the user presses the button.
// Invariant: Wikipedia gets home rounded to 0.01 degrees (about 1 km), which is enough for a search within 3 km.
// Rejected: sorting by distance (the default) — in a city the nearest 50 articles lie around one corner.
export async function suggest(home, language, wanted) {
  const q = new URLSearchParams({
    action: 'query', format: 'json', formatversion: 2, origin: '*', list: 'geosearch', gsprop: 'type',
    gscoord: `${+home.lat.toFixed(2)}|${+home.lon.toFixed(2)}`, gsradius: 3000, gslimit: 50, gssort: 'relevance',
  });
  const r = await get(`https://${language}.wikipedia.org`, 'wiki', `/w/api.php?${q}`, wanted);
  if (!r) return undefined;
  const found = landmarks(r.query?.geosearch ?? []);
  const times = await walkTimes(home, found, wanted);
  return times && found.map((p, i) => ({ ...p, time: times[i] })).filter(p => p.time != null).sort((a, b) => a.time - b.time);
}
