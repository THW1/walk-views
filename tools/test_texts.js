// === CONTEXT ===
// Purpose:     Guards the translations: every language complete, every key used and defined.
// Limitations: Says nothing about the quality of a translation.
// Tests:       node --test tools/test_texts.js
// === END CONTEXT ===
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LANGUAGES, t, kind, help, language, setLanguage } from '../site/texts.js';

const { en } = LANGUAGES;
const read = f => readFileSync(new URL(`../site/${f}`, import.meta.url), 'utf8');
const holes = text => (text.match(/\{\w+\}/g) ?? []).sort();
const keys = o => Object.keys(o).sort();

for (const [code, l] of Object.entries(LANGUAGES)) {
  test(`${code} is complete`, () => {
    assert.deepEqual(keys(l), keys(en));
    assert.deepEqual(keys(l.kinds), keys(en.kinds));
    for (const [key, text] of Object.entries(en)) {
      if (typeof text === 'string') { assert.ok(l[key].trim(), key); assert.deepEqual(holes(l[key]), holes(text), key); }
    }
    assert.deepEqual(l.help.map(([, items]) => items.length), en.help.map(([, items]) => items.length));
    assert.ok(!/[<>]/.test(JSON.stringify(l)), 'texts are plain text, not HTML');
  });
  // The manual quotes buttons and tabs; a renamed button must not leave it behind.
  test(`${code}: the manual names the buttons as they are`, () => {
    const manual = JSON.stringify(l.help);
    for (const key of ['places', 'compare', 'save', 'suggest', 'onMap', 'noRoute', 'from', 'to']) assert.ok(manual.includes(l[key]), `${key}: ${l[key]}`);
    assert.ok(manual.includes(l.kinds.station));
    assert.ok(manual.includes(l.like.split(' → ')[0]));
  });
}

test('every key is used, and every used key exists', () => {
  const code = ['app.js', 'services.js', 'core.js', 'index.html'].map(read).join('\n');
  const built = ['routing', 'search', 'wiki'].flatMap(s => ['Down', 'Busy', 'Error'].map(e => s + e));
  for (const key of keys(en)) {
    if (['name', 'kinds', 'help', ...built].includes(key)) continue;
    assert.match(code, new RegExp(`['"]${key}['"]|\\b${key}\\b: \\(|kind: '${key}'`), `unused: ${key}`);
  }
  for (const m of code.matchAll(/\bt\('(\w+)'|Problem\('(\w+)'|fail\('(\w+)'|data-(?:t|label)="(\w+)"/g)) {
    assert.ok(m.slice(1).find(Boolean) in en, m[0]);
  }
});

test('choosing a language', () => {
  assert.equal(language(), 'en');
  setLanguage('de');
  assert.equal(t('limit', { n: 25 }), 'Meine Gehgrenze: 25 min');
  assert.equal(kind('station'), 'Bahnhof');
  assert.equal(kind('constructor'), '');
  assert.equal(help()[0][0], 'Wozu es dient');
  setLanguage('constructor');
  assert.equal(language(), 'de');
  assert.equal(t('fromTo', { from: '$&', to: '{from}' }), 'von $& nach {from}.');
});
