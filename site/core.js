// === CONTEXT ===
// Purpose:     Calculations of Walk Views without any browser or network code: equal ground
//              scale on two maps, moving a shape from one city to another, matching a walk.
// Decisions:   Match on walking time, not on distance: rivers, rail lines and
//              detours decide whether a walk feels short.
//              Shapes move through a local flat plane (metres east/north) instead of map
//              pixels; pixels would stretch them by cos(latitude) between cities.
// Constraints: MapLibre counts zoom for 512 px tiles (Leaflet/OSM raster: 256).
//              Valhalla encodes lines with 6 digits, Google's polyline format uses 5.
// Invariants:  Points are {lat, lon}; coordinates in shapes are [lon, lat] as in GeoJSON.
// Tests:       node --test tools/test_core.js
// Limitations: Flat plane is good to 0.5 % within 5 km; not meant for longer distances.
//              A reach area crossing the 180th meridian has not been tried.
// === END CONTEXT ===
const R = 6371008.8;                       // mean Earth radius in m
const C = 40075016.686;                    // equator in m, as used by the web Mercator tiles
const rad = Math.PI / 180;
export const SAME = 0.15;                  // up to this time difference two walks count as alike (a guess, to be corrected after use)
export const DEFAULT_LIMIT = 25;           // minutes
export const MAX_PLACES = 50;

// An error for the user: key and values of a text in lang/*.js, put into words by app.js.
export class Problem extends Error {
  constructor(key, values = {}) { super(key); Object.assign(this, { key, values }); }
}

export const metresPerPixel = (zoom, lat) => C * Math.cos(lat * rad) / (512 * 2 ** zoom);
export const zoomForScale = (mpp, lat) => Math.log2(C * Math.cos(lat * rad) / (512 * mpp));
export const lockedZoom = (zoom, lat, otherLat) => zoom + Math.log2(Math.cos(otherLat * rad) / Math.cos(lat * rad));

const shortWay = degrees => (degrees + 540) % 360 - 180;   // across the 180th meridian instead of around the Earth
export const toLocal = ([lon, lat], o) => [shortWay(lon - o.lon) * rad * R * Math.cos(o.lat * rad), (lat - o.lat) * rad * R];
export const fromLocal = ([x, y], o) => [o.lon + x / (rad * R * Math.cos(o.lat * rad)), o.lat + y / (rad * R)];

export function moveShape(coords, from, to) {
  return typeof coords[0] === 'number'
    ? fromLocal(toLocal(coords, from), to)
    : coords.map(part => moveShape(part, from, to));
}

// Largest east/north offsets of a shape from its origin, in metres.
export function extent(coords, origin) {
  if (typeof coords[0] === 'number') return toLocal(coords, origin).map(Math.abs);
  return coords.map(p => extent(p, origin)).reduce((a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1])], [0, 0]);
}

export function decodeLine(text) {
  const line = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let shift = 0, value = 0, byte;
    do {
      byte = text.charCodeAt(i++) - 63;
      value |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < text.length) {
    lat += next();
    lon += next();
    line.push([lon / 1e6, lat / 1e6]);
  }
  return line;
}

// Wikipedia's hits ({title, lat, lon, type}, most relevant first) -> up to 20 places one can walk to
// (with 15, Hamburg lost the Elbphilharmonie to publishers and universities).
// Towns, rivers and the like have a point too, but it stands for an area. Publishers and courts are
// "landmark" like a museum and stay in: the user ticks what is known.
const AREAS = ['country', 'state', 'adm1st', 'adm2nd', 'adm3rd', 'city', 'isle', 'waterbody', 'river', 'mountain', 'forest', 'glacier', 'event', 'satellite'];
export const landmarks = hits => hits.filter(h => !AREAS.includes(h.type)).slice(0, 20)
  .map(({ title, lat, lon }) => ({ name: title.replace(/ \([^()]*\)$/, ''), lat, lon }));

// CTX: Decides the headline and which walk is drawn.
// Used-by: site/app.js::headline (`kind` is also the key of the sentence in site/lang/en.js), site/app.js::update (`closest`)
// Invariant: SAME and the choice of the best place use the same measure, or a place within the limit can lose.
// time in seconds; places [{name, time}], time null = not reachable on foot.
// places of the answer: the ones to name, short to long; closest: the one to draw.
export function matchWalk(time, places) {
  const known = places.filter(p => p.time != null).sort((a, b) => a.time - b.time);
  if (!known.length) return { kind: 'none', places: [] };
  const off = p => Math.abs(p.time - time);   // same measure as SAME below, or a place within the limit can lose
  const best = known.reduce((a, b) => (off(b) < off(a) ? b : a));
  if (off(best) <= SAME * time) return { kind: 'like', places: [best], closest: best };
  const lower = known.filter(p => p.time < time).pop();
  const upper = known.find(p => p.time > time);
  if (lower && upper) return { kind: 'between', places: [lower, upper], closest: best };
  if (upper) return { kind: 'shorter', places: [upper], closest: best };
  return { kind: 'longer', places: [lower], closest: best, factor: time / lower.time };
}

// CTX: One format for backup files and for the browser's storage; v is its version.
// Used-by: site/app.js::readStored, site/app.js::store
// Invariant: input may be hostile (a file from anywhere): only known fields pass, names stay plain text.
export const makeBackup = ({ home, places, limit }) => JSON.stringify({ v: 1, home, places, limit }, null, 1);

export function parseBackup(text) {
  const fail = (key, values) => { throw new Problem(key, values); };
  let d;
  try { d = JSON.parse(text); } catch { fail('backupJson'); }
  if (d?.v !== 1 || !Array.isArray(d.places)) fail('backupFormat');
  if (d.places.length > MAX_PLACES) fail('backupMany', { n: MAX_PLACES });
  const point = p => {
    if (typeof p?.name !== 'string' || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)
      || Math.abs(p.lat) > 85.06 || Math.abs(p.lon) > 180) fail('backupPlace');
    return { name: p.name.slice(0, 80), lat: p.lat, lon: p.lon };
  };
  return {
    home: d.home ? { ...point(d.home), name: 'Home' } : null,   // never the address: it would show on every screenshot
    places: d.places.map(point),
    limit: Number.isInteger(d.limit) && d.limit >= 5 && d.limit <= 90 ? d.limit : DEFAULT_LIMIT,
  };
}

const minutes = seconds => Math.max(1, Math.round(seconds / 60));
export const isOver = (seconds, limit) => minutes(seconds) > limit;   // compares what is shown, not the seconds
export function fmtMin(seconds) {
  const m = minutes(seconds);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
export const fmtNumber = (x, language) => x.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const fmtKm = (km, language) => (km < 0.95 ? `${Math.round(km * 100) * 10} m` : `${fmtNumber(km, language)} km`);
