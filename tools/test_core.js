// === CONTEXT ===
// Purpose:   Tests for the pure calculations in site/core.js.
// Decisions: The true distance is an independent haversine written here, so a shared mistake
//            in core.js cannot confirm itself.
// Tests:     node --test tools/test_core.js
// === END CONTEXT ===
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as c from '../site/core.js';

const HH = { lat: 53.5527, lon: 10.0066 }, SG = { lat: 1.3521, lon: 103.8198 }, FJ = { lat: -17.8, lon: 179.99 };
const rad = Math.PI / 180;
function haversine([lon1, lat1], [lon2, lat2]) {
  const h = Math.sin((lat2 - lat1) * rad / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}
const near = (a, b, rel) => assert.ok(Math.abs(a / b - 1) < rel, `${a} vs ${b}`);

test('locked zoom gives the same metres per pixel', () => {
  for (const [a, b] of [[HH, SG], [SG, HH], [HH, FJ]]) {
    const z = c.lockedZoom(14, a.lat, b.lat);
    near(c.metresPerPixel(z, b.lat), c.metresPerPixel(14, a.lat), 1e-9);
  }
  assert.ok(Math.abs(c.lockedZoom(14, HH.lat, SG.lat) - 14 - 0.75) < 0.01);
  near(c.metresPerPixel(c.zoomForScale(7.5, HH.lat), HH.lat), 7.5, 1e-9);
});

test('a moved shape keeps its distances within 5 km', () => {
  for (const [from, to] of [[HH, SG], [SG, HH], [HH, FJ]]) {
    const pts = [[0, 0]];
    for (let k = 0; k < 12; k++) pts.push([5000 * Math.sin(k * 30 * rad), 5000 * Math.cos(k * 30 * rad)]);
    const src = pts.map(p => c.fromLocal(p, from));
    const dst = c.moveShape(src, from, to);
    for (let i = 1; i < pts.length; i++) {
      near(haversine(dst[0], dst[i]), haversine(src[0], src[i]), 0.005);
      near(haversine(dst[1], dst[i === 1 ? 2 : i]), haversine(src[1], src[i === 1 ? 2 : i]), 0.005);
    }
  }
});

test('moveShape handles nested polygon coordinates', () => {
  const poly = [[[10, 53], [10.01, 53], [10, 53.01], [10, 53]]];
  const back = c.moveShape(c.moveShape(poly, HH, SG), SG, HH);
  back[0].forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - poly[0][i][k]) < 1e-9)));
});

test('offsets across the 180th meridian are short', () => {
  const [x] = c.toLocal([-179.995, -17.8], { lat: -17.8, lon: 179.995 });
  near(x, haversine([179.995, -17.8], [-179.995, -17.8]), 0.005);
});

test('decodes a line recorded from Valhalla', () => {
  const { trip } = JSON.parse(readFileSync(new URL('./fixtures/route_sample.json', import.meta.url)));
  const line = c.decodeLine(trip.legs[0].shape);
  assert.ok(haversine(line[0], [HH.lon, HH.lat]) < 100);
  let len = 0;
  for (let i = 1; i < line.length; i++) len += haversine(line[i - 1], line[i]);
  near(len, trip.summary.length * 1000, 0.01);
});

const P = [{ name: 'A', time: 360 }, { name: 'B', time: 1080 }, { name: 'C', time: 1860 }];
test('matching covers all cases', () => {
  assert.deepEqual(pick(c.matchWalk(1140, P)), ['like', 'B']);
  assert.deepEqual(pick(c.matchWalk(1380, P)), ['between', 'B', 'C']);
  assert.deepEqual(pick(c.matchWalk(200, P)), ['shorter', 'A']);
  const long = c.matchWalk(2976, P);
  assert.deepEqual(pick(long), ['longer', 'C']);
  assert.equal(long.factor.toFixed(1), '1.6');
  // 86 s is 14 % off, 115.5 s is 15.5 % off: the one within the limit must win
  assert.deepEqual(pick(c.matchWalk(100, [{ name: 'near', time: 86 }, { name: 'far', time: 115.5 }])), ['like', 'near']);
  // the walk to draw is the closer one, whichever side it is on
  assert.equal(c.matchWalk(1380, P).closest.name, 'B');
  assert.equal(c.matchWalk(1560, P).closest.name, 'C');
  assert.equal(long.closest.name, 'C');
  assert.equal(c.matchWalk(600, []).kind, 'none');
  assert.equal(c.matchWalk(600, [{ name: 'X', time: null }]).kind, 'none');
  assert.equal(c.matchWalk(0, P).kind, 'shorter');
  assert.deepEqual(pick(c.matchWalk(1080, [...P].reverse())), ['like', 'B']);
  function pick(m) { return [m.kind, ...m.places.map(p => p.name)]; }
});

test('backup files: round trip, and refusal of broken ones', () => {
  const data = { home: { name: 'Home', ...HH }, places: [{ name: '<img onerror=x>', lat: 53, lon: 10 }], limit: 30 };
  assert.deepEqual(c.parseBackup(c.makeBackup(data)), data);
  assert.deepEqual(c.parseBackup('{"v":1,"home":null,"places":[]}'), { home: null, places: [], limit: 25 });
  const bad = ['', 'null', '[]', '{}', '{"v":2,"home":null,"places":[]}', '{"v":1,"home":null,"places":{}}',
    '{"v":1,"home":{"name":"x","lat":"53","lon":10},"places":[]}',
    '{"v":1,"home":{"name":"x","lat":95,"lon":10},"places":[]}',
    '{"v":1,"home":null,"places":[null]}', '{"v":1,"home":null,"places":[{"name":5,"lat":1,"lon":1}]}'];
  for (const t of bad) assert.throws(() => c.parseBackup(t), e => e instanceof c.Problem && e.key.startsWith('backup'), t);
  const many = { v: 1, home: null, places: Array(51).fill({ name: 'x', lat: 1, lon: 1 }) };
  assert.throws(() => c.parseBackup(JSON.stringify(many)), e => e.key === 'backupMany' && e.values.n === 50);
  const long = c.parseBackup(JSON.stringify({ v: 1, home: null, places: [{ name: 'y'.repeat(500), lat: 1, lon: 1, evil: 1 }], limit: 9999 }));
  assert.equal(long.places[0].name.length, 80);
  assert.deepEqual(Object.keys(long.places[0]), ['name', 'lat', 'lon']);
  assert.equal(long.limit, 25);
});

test('landmarks from a real Wikipedia answer', () => {
  const { query } = JSON.parse(readFileSync(new URL('./fixtures/wikipedia_sample.json', import.meta.url)));
  const names = c.landmarks(query.geosearch).map(p => p.name);
  assert.deepEqual(names, ['Universität Hamburg', 'Deutsches Schauspielhaus', 'Thalia Theater', 'Rowohlt Verlag',
    'Hamburger Kunsthalle', 'Hamburg Hauptbahnhof', 'Elbphilharmonie', 'Hauptkirche Sankt Michaelis']);
  assert.deepEqual(Object.keys(c.landmarks(query.geosearch)[0]), ['name', 'lat', 'lon']);
  const many = Array.from({ length: 40 }, (_, i) => ({ title: `L${i}`, lat: 1, lon: i / 100, type: null }));
  assert.equal(c.landmarks(many).length, 20);
  assert.equal(c.landmarks([{ title: '(Untitled)', lat: 1, lon: 1 }])[0].name, '(Untitled)');
});

test('home is always called Home, and points up to the edge of the map are kept', () => {
  const text = JSON.stringify({ v: 1, home: { name: 'Some Street 1', lat: 53, lon: 10 }, places: [{ name: 'N', lat: 85.05, lon: 10 }] });
  assert.equal(c.parseBackup(text).home.name, 'Home');
  assert.equal(c.parseBackup(text).places.length, 1);
});

test('the limit is compared as shown', () => {
  assert.equal(c.isOver(1506, 25), false);    // shown as 25 min
  assert.equal(c.isOver(1535, 25), true);     // shown as 26 min
});

test('formatting', () => {
  assert.equal(c.fmtMin(870), '15 min');
  assert.equal(c.fmtMin(20), '1 min');
  assert.equal(c.fmtMin(5400), '1 h 30 min');
  assert.equal(c.fmtMin(7190), '2 h');
  assert.equal(c.fmtKm(0.43), '430 m');
  assert.equal(c.fmtKm(1.156, 'en'), '1.2 km');
  assert.equal(c.fmtKm(1.156, 'de'), '1,2 km');
});
