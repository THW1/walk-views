// === CONTEXT ===
// Purpose:     Interface of Walk Views: two maps with the same ground scale, own places,
//              and the walk of the trip matched to a walk from home.
// Decisions:   Everything shown derives from `saved` and `trip`. update() asks for whatever is
//              missing (want), render() draws whatever is there; services answer in any order.
//              Shapes of the trip are laid over the home map, not the street map itself: two
//              street maps on top of each other are unreadable.
//              Markers are HTML with textContent: names come from OSM, files and the user.
//              The example is never stored, so it cannot be mistaken for own data. It sets the own
//              places and trip aside (`example`) and gives them back.
//              On touch screens one finger scrolls the page and two move the map (cooperative
//              gestures); not with a mouse, where MapLibre would then demand Ctrl for zooming.
//              Several tabs share one stored list: a tab takes over what another one wrote
//              (sync) before it can write its own, older list back.
// Constraints: Needs the global `maplibregl` (vendor/maplibre-gl.js, loaded before).
//              localStorage may be missing or cleared by the browser; the backup file is the
//              durable copy.
// Invariants:  Both maps keep the same metres per pixel at their centres, whatever moves.
//              Rotation and tilt stay off, or the laid-over shapes lose their meaning.
//              Coordinates of home never go into the page address.
// Related:     core.js (calculations), services.js (requests), texts.js (languages), index.html (ids used here).
// Tests:       tools/test_page.py
// === END CONTEXT ===
import * as core from './core.js';
import * as services from './services.js';
import { help, kind, language, LANGUAGES, setLanguage, t } from './texts.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const KEY = 'walk-views';
const TABS = ['compare', 'places', 'help'];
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
let example = null;     // while the example is shown: the own { saved, trip } it replaces
let ring = 20, tab = 'compare', picking = null, autofit = true, suggesting = false;
const data = {};        // answers of the services by name: walk, times, match, reachTrip, reachHome, hints
const asked = {};       // what each of them was asked for
const problems = {};    // by cause: core.Problem

// CTX: Reads and writes localStorage 'walk-views': the backup format plus `times` (walking times from home).
// Depends: site/core.js::parseBackup (the same check for stored data and files), site/core.js::makeBackup
// Invariant: a format change must still read what is stored; parseBackup throwing here means all places are lost.
let lastText = null;    // the stored text as this tab last read or wrote it
function readStored() {
  try {
    const text = localStorage.getItem(KEY);
    if (!text || text === lastText) return false;
    const read = core.parseBackup(text), { times } = JSON.parse(text);
    lastText = text;
    if (example) example.saved = read;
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
    problems.store = new core.Problem('storeOff');
  }
}

// --- asking the services -----------------------------------------------------------------
const id = p => `${p.lat},${p.lon}`;

// CTX: Asks a service once per key. The key says what the answer is for, so a late answer to an old question is dropped.
// Used-by: site/app.js::update   | Depends: site/services.js::get (drops waiting requests by the same `wanted`)
// Invariant: a failed key stays asked, so nothing is retried by itself against donated servers; "Try again" forgets the key.
function want(name, key, ask) {
  if (asked[name] === key) return;
  asked[name] = key;
  data[name] = null;
  delete problems[name];
  if (!key) return;
  const wanted = () => asked[name] === key;
  ask(wanted).then(
    answer => { if (wanted()) { data[name] = answer; update(); } },
    error => { if (wanted()) { problems[name] = error; render(); } });
}

function update() {
  const { home, places } = saved, { from, to } = trip;
  want('walk', from && to && `${id(from)}|${id(to)}`, w => services.walk(from, to, w));
  want('times', home && places.length ? [home, ...places].map(id).join('|') : null, w => services.walkTimes(home, places, w));
  const like = match()?.closest;
  want('match', like && `${id(home)}|${id(like)}`, w => services.walk(home, like, w));
  want('reachTrip', from && id(from), w => services.reach(from, RINGS, w));
  want('reachHome', home && id(home), w => services.reach(home, RINGS, w));
  want('hints', suggesting && home && !example && `${id(home)}|${language()}`, w => services.suggest(home, language(), w).then(newOnes));
  store();
  render();
}

// Leaves out what stands next to a place the user already has, probably under another name. Done once, when the
// list arrives: later the rows must not move under the finger.
const newOnes = hints => hints?.filter(h => !saved.places.some(p => id(p) !== id(h) && Math.hypot(...core.toLocal([p.lon, p.lat], h)) < 100));

const timed = () => (data.times ? saved.places.map((p, i) => ({ ...p, time: data.times[i] })) : []);
const match = () => (data.walk && data.times ? core.matchWalk(data.walk.time, timed()) : null);

// --- changing the state ------------------------------------------------------------------
function leaveExample() {
  if (!example) return;
  saved = { ...example.saved, limit: saved.limit };
  trip = example.trip;
  example = null;
}

function setPoint(slot, p) {
  p = { name: slot === 'home' ? 'Home' : p.name.slice(0, 80), lat: p.lat, lon: p.lon };
  FIELDS[slot].found.replaceChildren();
  if (slot === 'home' || slot === 'place') leaveExample();
  delete problems.search;
  if (slot === 'home') saved.home = p;
  else if (slot === 'place') {
    if (saved.places.length >= core.MAX_PLACES) problems.search = new core.Problem('tooMany', { n: core.MAX_PLACES });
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

const words = error => (error instanceof core.Problem ? t(error.key, error.values) : error.message);

// --- search fields -----------------------------------------------------------------------
const FIELDS = {
  from: { label: 'from', hint: 'hintFrom', near: () => trip.to },
  to: { label: 'to', hint: 'hintTo', near: () => trip.from },
  home: { label: 'home', hint: 'hintHome', near: () => null },
  place: { label: 'add', hint: 'hintAdd', near: () => (example ? example.saved.home : saved.home) },
};
for (const [slot, f] of Object.entries(FIELDS)) {
  const input = el('input', { type: 'search', id: `${slot}-text`, autocomplete: 'off', enterKeyHint: 'search' });
  const onMap = el('button', { type: 'button', onclick: () => pick(slot) });
  const found = el('ul', { className: 'found' });
  const label = el('label', { htmlFor: input.id }), find = el('button');
  label.dataset.t = f.label;
  find.dataset.t = 'find';
  const form = el('form', {}, label, input, find, onMap);
  form.onsubmit = async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    found.replaceChildren(el('li', { className: 'soft', textContent: t('searching') }));
    try {
      const hits = await services.search(text, f.near(), language());
      const choose = hit => { input.value = ''; setPoint(slot, hit); };
      if (hits.length === 1) return choose(hits[0]);
      found.replaceChildren(...hits.map(h => el('li', {}, el('button', { type: 'button', onclick: () => choose(h) },
        h.name, el('small', { textContent: [kind(h.type), h.detail].filter(Boolean).join(' · ') })))));
      if (!hits.length) found.append(el('li', { className: 'soft', textContent: t('nothingFound') }));
    } catch (error) {
      found.replaceChildren(el('li', { className: 'soft', textContent: words(error) }));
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
    cooperativeGestures: matchMedia('(pointer: coarse)').matches,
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
  map.on('error', () => { problems.map = new core.Problem('mapDown'); renderProblems(); });
  map.on('sourcedata', e => {   // a map tile arrived again (own shapes are geojson and say nothing about the server)
    if (e.tile && e.source.type !== 'geojson' && problems.map) { delete problems.map; renderProblems(); }
  });
  map.on('click', e => {
    if (!picking || mapOf(picking) !== map) return;
    const slot = picking;
    picking = null;
    const { lng, lat } = e.lngLat.wrap();
    setPoint(slot, { name: t(slot === 'place' ? 'newPlace' : 'mapPoint'), lat, lon: lng });
  });
  map.on('movestart', e => { if (e.originalEvent) autofit = false; });
  map.markers = [];
  return map;
}
let tripMap, homeMap;
renderTexts();   // before the maps, so the page is labelled even if they fail
try {
  [tripMap, homeMap] = ['tripmap', 'homemap'].map(makeMap);
} catch (error) {
  $('headline').textContent = t('webgl');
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
  }, [...saved.places.map(p => [p, `home${likely.some(l => id(l) === id(p)) ? '' : ' faint'}`]), [saved.home && { ...saved.home, name: example ? saved.home.name : t('home') }, 'home big']]);

  $('tripfig').hidden = tab === 'places';
  $('tripcap').replaceChildren(el('b', { className: 'trip', textContent: trip.from ? t('around', trip.from) : t('aroundHotel') }));
  $('homecap').replaceChildren(el('b', { className: 'home', textContent: example ? t('around', saved.home) : t('aroundHome') }));
  if (both && tab === 'compare') {
    $('homecap').append(el('span', {}, el('i'), t('fromHome')), el('span', {}, el('i', { className: 'ghost' }), t('asOnTrip')));
  }
  for (const map of [tripMap, homeMap]) {
    map.getContainer().classList.toggle('picking', !!picking && mapOf(picking) === map);
    map.resize();
  }
  if (autofit) fit();
}

function headline({ kind: how, places: [a, b], factor }) {
  const values = { a: a.name, b: b?.name, f: factor && core.fmtNumber(factor, language()) };
  return t(how, values).replaceAll('→ ', '→\u00a0');
}

function renderAnswer() {
  const { from, to } = trip, { walk } = data, m = match();
  const facts = $('facts'), bars = $('bars');
  bars.replaceChildren();
  facts.replaceChildren();
  if (!walk) {
    const waiting = from && to && !problems.walk;
    $('headline').textContent = t(waiting ? 'calculating' : 'start');
    if (waiting) return;
    facts.append(t(saved.home ? 'startTrip' : 'startSetup'));
    if (!example) facts.append(' ', el('button', { textContent: t('tryExample'), onclick: showExample }));
    return;
  }
  const length = `${core.fmtMin(walk.time)}, ${core.fmtKm(walk.km, language())}`;
  $('headline').textContent = m && m.kind !== 'none' ? headline(m) : length;
  const over = core.isOver(walk.time, saved.limit);
  facts.append(el('b', { className: 'trip', textContent: length }), ` ${t('fromTo', { from: from.name, to: to.name })} ${t(over ? 'over' : 'within')} `);
  if (over) {
    facts.append(el('a', {
      textContent: t('transit'), target: '_blank', rel: 'noopener',
      href: `https://www.google.com/maps/dir/?${new URLSearchParams({ api: 1, origin: id(from), destination: id(to), travelmode: 'transit' })}`,
    }), ' (Google Maps). ');
  }
  if (!m && saved.places.length && !problems.times) facts.append(t('comparing'));
  if (m?.kind === 'none' || !saved.places.length) facts.append(t('addPlaces'));
  if (!m || m.kind === 'none') return;

  const sorted = timed().filter(p => p.time != null).sort((a, b) => a.time - b.time);
  const cut = sorted.filter(p => p.time <= walk.time).length;
  const rows = [...sorted.slice(Math.max(0, cut - 3), cut), { name: t('thisWalk'), time: walk.time, own: true }, ...sorted.slice(cut, cut + 3)];
  const max = Math.max(saved.limit * 60, ...rows.map(r => r.time));
  bars.append(...rows.map(r => {
    const bar = el('i'), mark = el('b', { title: t('yourLimit') });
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
      const name = el('input', { maxLength: 80 });
      name.onchange = () => { saved.places[i].name = name.value.trim() || saved.places[i].name; store(); render(); };
      name.onkeydown = e => { if (e.key === 'Enter') name.blur(); };
      return el('li', {}, name, el('span', { className: 'soft' }),
        el('button', { onclick: () => { saved.places.splice(i, 1); update(); } }));
    }));
  }
  saved.places.forEach((p, i) => {
    const [name, note, remove] = list.children[i].children, time = data.times?.[i];
    if (name !== document.activeElement) name.value = p.name;
    name.ariaLabel = t('placeName');
    remove.textContent = t('remove');
    note.textContent = time != null ? core.fmtMin(time) : data.times ? t('noRoute') : problems.times || !saved.home ? '' : '…';
    remove.ariaLabel = t('removeOf', p);
  });
}

// The list is rebuilt only when it is a new one, for the same reason as in renderPlaces().
let hinted = null;
function renderHints() {
  const { hints } = data, own = h => saved.places.findIndex(p => id(p) === id(h));
  const [note, list] = $('hints').children;
  $('suggest').disabled = !saved.home || !!example;
  $('suggest').textContent = t(suggesting ? 'hideHints' : 'suggest');
  $('hints').hidden = !suggesting || !!example || !!problems.hints;
  note.textContent = t(!hints ? 'searching' : hints.length ? 'hintsNote' : 'noHints');
  if (hints !== hinted) {
    hinted = hints;
    list.replaceChildren(...(hints ?? []).map(h => {
      const tick = el('input', { type: 'checkbox' });
      tick.onchange = () => {
        if (own(h) < 0) setPoint('place', h);
        else { saved.places.splice(own(h), 1); update(); }
      };
      return el('li', {}, el('label', {}, tick, el('span', { textContent: h.name }), el('span', { className: 'soft', textContent: core.fmtMin(h.time) })));
    }));
  }
  hints?.forEach((h, i) => { list.children[i].querySelector('input').checked = own(h) >= 0; });
}

function renderProblems() {
  const texts = [...new Set(Object.values(problems).map(words))];
  $('problemsbox').hidden = !texts.length;
  $('problems').replaceChildren(...texts.map(t => el('p', { textContent: t })));
  if (texts.length) {
    $('problems').append(el('button', { textContent: t('retry'), onclick: () => {
      for (const map of [tripMap, homeMap]) if (!map.ready) map.setStyle(STYLE);
      for (const name of Object.keys(problems)) { delete problems[name]; delete asked[name]; }
      update();
    } }));
  }
}

function render() {
  document.body.dataset.tab = tab;
  $('examplebar').hidden = !example || tab === 'help';
  for (const name of TABS) {
    $(name).hidden = tab !== name;
    $(`tab-${name}`).setAttribute('aria-selected', tab === name);
  }
  const points = { from: trip.from, to: trip.to, home: saved.home && { name: example ? saved.home.name : t('home') }, place: null };
  for (const [slot, f] of Object.entries(FIELDS)) {
    f.onMap.setAttribute('aria-pressed', picking === slot);
    f.onMap.textContent = t(picking === slot ? 'tapMap' : 'onMap');
    f.input.toggleAttribute('data-set', !!points[slot]);
    f.input.placeholder = points[slot]?.name ?? t(f.hint);
  }
  $('limit').value = saved.limit;
  $('limittext').textContent = t('limit', { n: saved.limit });
  [...$('ring').querySelectorAll('button')].forEach(b => b.setAttribute('aria-pressed', +b.value === ring));
  $('save').disabled = !!example || !(saved.home || saved.places.length);
  renderAnswer();
  renderPlaces();
  renderHints();
  renderProblems();
  renderMaps();
}

// --- language ----------------------------------------------------------------------------
// Fills in the fixed texts; everything else gets its words in render().
// Depends: site/vendor/maplibre-gl.js (class maplibregl-mobile-message; MapLibre offers no way to change this text later)
function renderTexts() {
  document.documentElement.lang = language();
  document.querySelectorAll('[data-t]').forEach(e => { e.textContent = t(e.dataset.t); });
  document.querySelectorAll('[data-label]').forEach(e => { e.ariaLabel = t(e.dataset.label); });
  document.querySelectorAll('.maplibregl-mobile-message').forEach(e => { e.textContent = t('twoFingers'); });
  $('manual').replaceChildren(...help().flatMap(([title, items]) => [
    el('h2', { textContent: title }), el('ul', {}, ...items.map(textContent => el('li', { textContent }))),
  ]));
}
$('language').append(...Object.entries(LANGUAGES).map(([value, { name }]) => el('option', { value, textContent: name })));
$('language').value = language();
$('language').onchange = e => {
  setLanguage(e.target.value);
  for (const f of Object.values(FIELDS)) f.found.replaceChildren();
  renderTexts();
  update();   // suggestions come from the Wikipedia of the language
};

// --- controls ----------------------------------------------------------------------------
$('ring').append(...RINGS.map(r => el('button', { value: r, textContent: `${r} min`, onclick: () => { ring = r; autofit = true; render(); } })));
function show(name) { tab = name; picking = null; autofit = true; render(); }
for (const name of TABS) $(`tab-${name}`).onclick = () => show(name);
$('limit').oninput = e => { saved.limit = +e.target.value; store(); $('limittext').textContent = t('limit', { n: saved.limit }); renderAnswer(); };

function showExample() {
  example ??= { saved, trip };
  saved = { ...structuredClone(EXAMPLE.saved), limit: saved.limit };
  trip = { from: EXAMPLE.from, to: EXAMPLE.to };
  show('compare');
  update();
  scrollTo(0, 0);
}
$('helpexample').onclick = showExample;
$('endexample').onclick = () => { leaveExample(); autofit = true; update(); };

$('suggest').onclick = () => { suggesting = !suggesting; update(); };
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
    if (file.size > 1e6) throw new core.Problem('fileTooLarge');
    const read = core.parseBackup(await file.text());
    leaveExample();
    saved = read;
    delete problems.file;
    autofit = true;
    update();
  } catch (error) {
    problems.file = error;
    render();
  }
};
addEventListener('resize', () => { if (autofit) fit(); });

// CTX: Takes over places written by another tab. A sleeping tab can miss the storage event, hence the second trigger.
// Invariant: writes back the same text, which raises no new storage event, so tabs do not answer each other for ever.
function sync() { if (readStored()) update(); }
addEventListener('storage', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

renderTexts();
update();
