// === CONTEXT ===
// Purpose:     Interface of Walk Views: two maps with the same ground scale, own places,
//              and the walk of the trip matched to a walk from home.
// Decisions:   Everything shown derives from `saved` and `trip`. update() asks for whatever is
//              missing (want), render() draws whatever is there; services answer in any order.
//              Shapes of the trip are laid over the home map, not the street map itself: two
//              street maps on top of each other are unreadable.
//              Markers are HTML with textContent: names come from OSM, files and the user.
//              The example is never stored, so it cannot be mistaken for own data.
//              Several tabs share one stored list: a tab takes over what another one wrote
//              (sync) before it can write its own, older list back.
// Constraints: Needs the global `maplibregl` (vendor/maplibre-gl.js, loaded before).
//              localStorage may be missing or cleared by the browser; the backup file is the
//              durable copy.
// Invariants:  Both maps keep the same metres per pixel at their centres, whatever moves.
//              Rotation and tilt stay off, or the laid-over shapes lose their meaning.
//              Coordinates of home never go into the page address.
// Related:     core.js (calculations), services.js (requests), index.html (ids used here).
// Tests:       tools/test_page.py
// === END CONTEXT ===
import * as core from './core.js';
import * as services from './services.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const KEY = 'walk-views';
const RINGS = [10, 20, 30];
const STYLE = 'https://tiles.openfreemap.org/styles/positron';
const TRIP = '#c2410c', HOME = '#1d5b94';
const EXAMPLE = {
  saved: {
    home: { name: 'Hamburg Hbf', lat: 53.5527, lon: 10.0066 },
    places: [
      { name: 'Kunsthalle', lat: 53.5553, lon: 10.0025 },
      { name: 'Rathaus', lat: 53.5503, lon: 9.9920 },
      { name: 'Elbphilharmonie', lat: 53.5413, lon: 9.9841 },
      { name: 'Landungsbrücken', lat: 53.5458, lon: 9.9664 },
    ],
  },
  from: { name: 'Roma Termini', lat: 41.9010, lon: 12.5018 },
  to: { name: 'Colosseum', lat: 41.8902, lon: 12.4922 },
};

// --- state -------------------------------------------------------------------------------
let saved = { home: null, places: [], limit: core.DEFAULT_LIMIT };
let trip = { from: null, to: null };
let example = null;     // while the example is shown: the own data it replaces
let ring = 20, tab = 'compare', picking = null, autofit = true;
const data = {};        // answers of the services by name: walk, times, match, reachTrip, reachHome
const asked = {};       // what each of them was asked for
const problems = {};

let lastText = null;    // the stored text as this tab last read or wrote it
function readStored() {
  try {
    const text = localStorage.getItem(KEY);
    if (!text || text === lastText) return false;
    const read = core.parseBackup(text), { times } = JSON.parse(text);
    lastText = text;
    if (example) example = read;
    else {
      saved = read;
      if (typeof times?.key === 'string' && Array.isArray(times.values)) {
        asked.times = times.key;
        data.times = times.values;
      }
    }
    return true;
  } catch { return false; /* nothing usable stored */ }
}
readStored();

function store() {
  if (example) return;
  try {
    const times = data.times ? { key: asked.times, values: data.times } : undefined;
    lastText = JSON.stringify({ v: 1, ...saved, times });
    localStorage.setItem(KEY, lastText);
  } catch {
    problems.store = 'This browser does not store your places. Save them to a file.';
  }
}

// --- asking the services -----------------------------------------------------------------
const id = p => `${p.lat},${p.lon}`;

function want(name, key, ask) {
  if (asked[name] === key) return;
  asked[name] = key;
  data[name] = null;
  delete problems[name];
  if (!key) return;
  const wanted = () => asked[name] === key;
  ask(wanted).then(
    answer => { if (wanted()) { data[name] = answer; update(); } },
    error => { if (wanted()) { problems[name] = error.message; render(); } });
}

function update() {
  const { home, places } = saved, { from, to } = trip;
  want('walk', from && to && `${id(from)}|${id(to)}`, w => services.walk(from, to, w));
  want('times', home && places.length ? [home, ...places].map(id).join('|') : null, w => services.walkTimes(home, places, w));
  const like = match()?.closest;
  want('match', like && `${id(home)}|${id(like)}`, w => services.walk(home, like, w));
  want('reachTrip', from && id(from), w => services.reach(from, RINGS, w));
  want('reachHome', home && id(home), w => services.reach(home, RINGS, w));
  store();
  render();
}

const timed = () => (data.times ? saved.places.map((p, i) => ({ ...p, time: data.times[i] })) : []);
const match = () => (data.walk && data.times ? core.matchWalk(data.walk.time, timed()) : null);

// --- changing the state ------------------------------------------------------------------
function leaveExample() {
  if (!example) return;
  saved = { ...example, limit: saved.limit };
  example = null;
  trip = { from: null, to: null };
}

function setPoint(slot, p) {
  p = { name: slot === 'home' ? 'Home' : p.name.slice(0, 80), lat: p.lat, lon: p.lon };
  FIELDS[slot].found.replaceChildren();
  if (slot === 'home' || slot === 'place') leaveExample();
  delete problems.search;
  if (slot === 'home') saved.home = p;
  else if (slot === 'place') {
    if (saved.places.length >= core.MAX_PLACES) problems.search = `At most ${core.MAX_PLACES} places.`;
    else saved.places.push(p);
  } else trip[slot] = p;
  autofit = true;
  update();
}

function pick(slot) {
  picking = picking === slot ? null : slot;
  render();
  if (picking) mapOf(slot).getContainer().scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// --- search fields -----------------------------------------------------------------------
const FIELDS = {
  from: { label: 'From', hint: 'Hotel or address', near: () => trip.to },
  to: { label: 'To', hint: 'Venue or address', near: () => trip.from },
  home: { label: 'Home', hint: 'Address', near: () => null },
  place: { label: 'Add a place you know the walk to', hint: 'Bakery, park, station', near: () => saved.home },
};
for (const [slot, f] of Object.entries(FIELDS)) {
  const input = el('input', { type: 'search', id: `${slot}-text`, placeholder: f.hint, autocomplete: 'off', enterKeyHint: 'search' });
  const onMap = el('button', { type: 'button', textContent: 'On map', onclick: () => pick(slot) });
  const found = el('ul', { className: 'found' });
  const form = el('form', {}, el('label', { htmlFor: input.id, textContent: f.label }), input, el('button', { textContent: 'Find' }), onMap);
  form.onsubmit = async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    found.replaceChildren(el('li', { className: 'soft', textContent: 'Searching…' }));
    try {
      const hits = await services.search(text, f.near());
      const choose = hit => { input.value = ''; setPoint(slot, hit); };
      if (hits.length === 1) return choose(hits[0]);
      found.replaceChildren(...hits.map(h => el('li', {},
        el('button', { type: 'button', onclick: () => choose(h) }, h.name, el('small', { textContent: h.kind ? `${h.kind} · ${h.detail}` : h.detail })))));
      if (!hits.length) found.append(el('li', { className: 'soft', textContent: 'Nothing found. Try adding the city, or set it on the map.' }));
    } catch (error) {
      found.replaceChildren(el('li', { className: 'soft', textContent: error.message }));
    }
  };
  Object.assign(f, { input, onMap, found });
  $(slot).append(form, found);
}

// --- maps --------------------------------------------------------------------------------
const empty = { type: 'FeatureCollection', features: [] };
function makeMap(container) {
  const map = new maplibregl.Map({
    container, style: STYLE, center: [10, 50], zoom: 3, minZoom: 2, maxZoom: 20,
    dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 110 }), 'top-left');   // bottom belongs to the attribution
  map.on('load', () => {
    const line = (name, color, width, dash) => {
      map.addSource(name, { type: 'geojson', data: empty });
      map.addLayer({ id: name, type: 'line', source: name, layout: { 'line-join': 'round', 'line-cap': dash ? 'butt' : 'round' },
        paint: { 'line-color': color, 'line-width': width, ...(dash && { 'line-dasharray': dash }) } });
    };
    const own = container === 'homemap' ? HOME : TRIP;
    line('reach', own, 2);
    map.addLayer({ id: 'reach-fill', type: 'fill', source: 'reach', paint: { 'fill-color': own, 'fill-opacity': 0.13 } }, 'reach');
    line('ghost-reach', TRIP, 2.5, [2, 1.5]);
    line('ghost-route', TRIP, 4, [1.5, 1]);
    line('route', own, 4);
    map.ready = true;
    render();
  });
  map.on('error', () => { problems.map = 'The map (OpenFreeMap) could not be loaded completely.'; renderProblems(); });
  map.on('sourcedata', e => {   // a map tile arrived again (own shapes are geojson and say nothing about the server)
    if (e.tile && e.source.type !== 'geojson' && problems.map) { delete problems.map; renderProblems(); }
  });
  map.on('click', e => {
    if (!picking || mapOf(picking) !== map) return;
    const slot = picking;
    picking = null;
    const { lng, lat } = e.lngLat.wrap();
    setPoint(slot, { name: slot === 'place' ? 'New place' : 'Point on the map', lat, lon: lng });
  });
  map.on('movestart', e => { if (e.originalEvent) autofit = false; });
  map.markers = [];
  return map;
}
let tripMap, homeMap;
try {
  [tripMap, homeMap] = ['tripmap', 'homemap'].map(makeMap);
} catch (error) {
  $('headline').textContent = 'This browser cannot draw the maps. Is WebGL switched off?';
  throw error;
}
const mapOf = slot => (slot === 'home' || slot === 'place' ? homeMap : tripMap);

// CTX: Keeps the ground scale of both maps equal; equal zoom levels would differ by cos(latitude).
// Invariant: if the other map hits its zoom limit, the moved one is set back, so the scales never part.
let locking = false;
function lock(moved, other) {
  if (locking || !saved.home || !trip.from) return;
  locking = true;
  const [lat, otherLat] = [moved.getCenter().lat, other.getCenter().lat];
  const zoom = core.lockedZoom(moved.getZoom(), lat, otherLat);
  other.jumpTo({ zoom });
  if (Math.abs(other.getZoom() - zoom) > 1e-6) moved.jumpTo({ zoom: core.lockedZoom(other.getZoom(), otherLat, lat) });
  locking = false;
}
tripMap.on('move', () => lock(tripMap, homeMap));
homeMap.on('move', () => lock(homeMap, tripMap));

// Puts home and hotel in the middle of their maps, at one scale that shows all shapes.
function fit() {
  const views = [
    [tripMap, trip.from, [data.reachTrip?.[ring]?.coordinates, data.walk?.line, trip.to && [trip.to.lon, trip.to.lat]]],
    [homeMap, saved.home, [data.reachHome?.[ring]?.coordinates, data.match?.line, ...(tab === 'places' ? saved.places : match()?.places ?? []).map(p => [p.lon, p.lat])]],
  ].filter(v => v[1]);
  let mpp = 1;
  for (const [map, origin, shapes] of views) {
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    if (!w) continue;
    for (const s of shapes) {
      if (!s) continue;
      const [x, y] = core.extent(s, origin);
      mpp = Math.max(mpp, x / (w / 2 - 24), y / (h / 2 - 24));
    }
  }
  if (mpp === 1) mpp = 2400 / 180;   // nothing to show yet: about half an hour's walk to the edge
  locking = true;
  for (const [map, o] of views) map.jumpTo({ center: [o.lon, o.lat], zoom: core.zoomForScale(mpp, o.lat) });
  locking = false;
}

// --- drawing -----------------------------------------------------------------------------
const shape = geometry => (geometry ? { type: 'Feature', properties: {}, geometry } : empty);
const lineShape = line => shape(line && { type: 'LineString', coordinates: line });
const moved = geometry => geometry && { ...geometry, coordinates: core.moveShape(geometry.coordinates, trip.from, saved.home) };

function drawMap(map, shapes, pins) {
  if (map.ready) for (const [name, s] of Object.entries(shapes)) map.getSource(name).setData(s);
  map.markers.forEach(m => m.remove());
  map.markers = pins.filter(p => p[0]).map(([p, cls]) => new maplibregl.Marker({
    element: el('div', { className: `pin ${cls}`, textContent: p.name }), anchor: 'left', offset: [-7, 0],
  }).setLngLat([p.lon, p.lat]).addTo(map));
}

function renderMaps() {
  const both = saved.home && trip.from;
  const line = data.walk?.line;
  const likely = match()?.places ?? [];
  drawMap(tripMap, { reach: shape(data.reachTrip?.[ring]), route: lineShape(line) },
    [[trip.to, 'trip'], [trip.from, 'trip big']]);
  drawMap(homeMap, {
    reach: shape(data.reachHome?.[ring]),
    route: lineShape(data.match?.line),
    'ghost-reach': shape(both && moved(data.reachTrip?.[ring])),
    'ghost-route': lineShape(both && line && core.moveShape(line, trip.from, saved.home)),
  }, [...saved.places.map(p => [p, `home${likely.some(l => id(l) === id(p)) ? '' : ' faint'}`]), [saved.home, 'home big']]);

  $('tripfig').hidden = tab === 'places';
  $('tripcap').replaceChildren(el('b', { className: 'trip', textContent: trip.from ? `Around ${trip.from.name}` : 'Around your hotel' }));
  $('homecap').replaceChildren(el('b', { className: 'home', textContent: `Around ${saved.home?.name || 'home'}` }));
  if (both && tab === 'compare') {
    $('homecap').append(el('span', {}, el('i'), 'from home'), el('span', {}, el('i', { className: 'ghost' }), 'as on the trip'));
  }
  for (const map of [tripMap, homeMap]) {
    map.getContainer().classList.toggle('picking', !!picking && mapOf(picking) === map);
    map.resize();
  }
  if (autofit) fit();
}

const HEADLINE = {
  like: ([a]) => `About like home → ${a}`,
  between: ([a, b]) => `Between home → ${a} and → ${b}`,
  shorter: ([a]) => `Shorter than home → ${a}`,
  longer: ([a], f) => `About ${f.toFixed(1)} times home → ${a}`,
};

function renderAnswer() {
  const { from, to } = trip, { walk } = data, m = match();
  const facts = $('facts'), bars = $('bars');
  bars.replaceChildren();
  facts.replaceChildren();
  if (!walk) {
    const waiting = from && to && !problems.walk;
    $('headline').textContent = waiting ? 'Calculating the walk…' : 'How far is it, compared to home?';
    if (!waiting && !saved.home) {
      facts.append('Set your home and a few places you know under ', el('b', { textContent: 'My places' }), ' first, or ',
        el('button', { textContent: 'try an example', onclick: showExample }));
    } else if (!waiting) facts.append('Enter where you stay and where you want to go.');
    return;
  }
  const length = `${core.fmtMin(walk.time)}, ${core.fmtKm(walk.km)}`;
  $('headline').textContent = m && m.kind !== 'none' ? HEADLINE[m.kind](m.places.map(p => p.name), m.factor).replaceAll('→ ', '→\u00a0') : length;
  const over = core.isOver(walk.time, saved.limit);
  facts.append(el('b', { className: 'trip', textContent: length }), ` from ${from.name} to ${to.name}. `,
    over ? 'Over your walking limit. ' : 'Within your walking limit.');
  if (over) {
    facts.append(el('a', {
      textContent: 'Look up public transport', target: '_blank', rel: 'noopener',
      href: `https://www.google.com/maps/dir/?${new URLSearchParams({ api: 1, origin: id(from), destination: id(to), travelmode: 'transit' })}`,
    }), ' (Google Maps).');
  }
  if (!m && saved.places.length && !problems.times) facts.append(' Comparing with your places…');
  if (m?.kind === 'none' || !saved.places.length) facts.append(' Add places you know under “My places” to compare.');
  if (!m || m.kind === 'none') return;

  const sorted = timed().filter(p => p.time != null).sort((a, b) => a.time - b.time);
  const cut = sorted.filter(p => p.time <= walk.time).length;
  const rows = [...sorted.slice(Math.max(0, cut - 3), cut), { name: 'This walk', time: walk.time, own: true }, ...sorted.slice(cut, cut + 3)];
  const max = Math.max(saved.limit * 60, ...rows.map(r => r.time));
  bars.append(...rows.map(r => {
    const bar = el('i'), mark = el('b', { title: 'Your walking limit' });
    bar.style.width = `${100 * r.time / max}%`;
    mark.style.left = `calc(${100 * saved.limit * 60 / max}% - 2px)`;
    return el('li', { className: r.own ? 'this' : '' }, el('span', { className: 'name', textContent: r.name }),
      el('span', { className: 'bar' }, bar, mark), el('span', { className: 'min', textContent: core.fmtMin(r.time) }));
  }));
}

// Rows are rebuilt only when the places themselves change: a rebuild takes the focus from a name being
// edited and swallows a click that is under way. Row i always belongs to saved.places[i].
let listed = null;
function renderPlaces() {
  const key = saved.places.map(id).join('|'), list = $('list');
  if (key !== listed) {
    listed = key;
    list.replaceChildren(...saved.places.map((_, i) => {
      const name = el('input', { maxLength: 80, ariaLabel: 'Name of the place' });
      name.onchange = () => { saved.places[i].name = name.value.trim() || saved.places[i].name; store(); render(); };
      name.onkeydown = e => { if (e.key === 'Enter') name.blur(); };
      return el('li', {}, name, el('span', { className: 'soft' }),
        el('button', { textContent: 'Remove', onclick: () => { saved.places.splice(i, 1); update(); } }));
    }));
  }
  saved.places.forEach((p, i) => {
    const [name, note, remove] = list.children[i].children, time = data.times?.[i];
    if (name !== document.activeElement) name.value = p.name;
    note.textContent = time != null ? core.fmtMin(time) : data.times ? 'no route' : problems.times || !saved.home ? '' : '…';
    remove.ariaLabel = `Remove ${p.name}`;
  });
}

function renderProblems() {
  const texts = [...new Set(Object.values(problems))];
  $('problemsbox').hidden = !texts.length;
  $('problems').replaceChildren(...texts.map(t => el('p', { textContent: t })));
  if (texts.length) {
    $('problems').append(el('button', { textContent: 'Try again', onclick: () => {
      for (const map of [tripMap, homeMap]) if (!map.ready) map.setStyle(STYLE);
      for (const name of Object.keys(problems)) { delete problems[name]; delete asked[name]; }
      update();
    } }));
  }
}

function render() {
  for (const name of ['compare', 'places']) {
    $(name).hidden = tab !== name;
    $(`tab-${name}`).setAttribute('aria-selected', tab === name);
  }
  const points = { from: trip.from, to: trip.to, home: saved.home, place: null };
  for (const [slot, f] of Object.entries(FIELDS)) {
    f.onMap.setAttribute('aria-pressed', picking === slot);
    f.onMap.textContent = picking === slot ? 'Tap map' : 'On map';
    f.input.toggleAttribute('data-set', !!points[slot]);
    f.input.placeholder = points[slot]?.name ?? f.hint;
  }
  $('limit').value = saved.limit;
  $('limittext').textContent = `My walking limit: ${saved.limit} min`;
  [...$('ring').querySelectorAll('button')].forEach(b => b.setAttribute('aria-pressed', +b.value === ring));
  $('save').disabled = !!example || !(saved.home || saved.places.length);
  renderAnswer();
  renderPlaces();
  renderProblems();
  renderMaps();
}

// --- controls ----------------------------------------------------------------------------
$('ring').append(...RINGS.map(r => el('button', { value: r, textContent: `${r} min`, onclick: () => { ring = r; autofit = true; render(); } })));
for (const name of ['compare', 'places']) $(`tab-${name}`).onclick = () => { tab = name; picking = null; autofit = true; render(); };
$('limit').oninput = e => { saved.limit = +e.target.value; store(); $('limittext').textContent = `My walking limit: ${saved.limit} min`; renderAnswer(); };

function showExample() {
  example ??= saved;
  saved = { ...structuredClone(EXAMPLE.saved), limit: saved.limit };
  trip = { from: EXAMPLE.from, to: EXAMPLE.to };
  autofit = true;
  update();
}

$('save').onclick = () => {
  const url = URL.createObjectURL(new Blob([core.makeBackup(saved)], { type: 'application/json' }));
  el('a', { href: url, download: 'walk-views-places.json' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
$('load').onclick = () => $('file').click();
$('file').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    if (file.size > 1e6) throw new Error('This file is too large for a Walk Views backup.');
    const read = core.parseBackup(await file.text());
    leaveExample();
    saved = read;
    delete problems.file;
    autofit = true;
    update();
  } catch (error) {
    problems.file = error.message;
    render();
  }
};
addEventListener('resize', () => { if (autofit) fit(); });

// CTX: Takes over places written by another tab. A sleeping tab can miss the storage event, hence the second trigger.
// Invariant: writes back the same text, which raises no new storage event, so tabs do not answer each other for ever.
function sync() { if (readStored()) update(); }
addEventListener('storage', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

update();
