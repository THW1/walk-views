// === CONTEXT ===
// Purpose:     Texts of the interface and the manual in the chosen language.
// Decisions:   One plain file per language (lang/*.js), no translation library: some 100 short texts.
//              First visit: the browser's language if we have it, otherwise English.
//              Error messages travel as core.Problem (key + values) and become text only when
//              shown, so switching the language also changes messages already on screen.
// Invariants:  All languages have the same keys, placeholders and manual sections.
//              Texts are plain text, never HTML; the page inserts them with textContent.
// Related:     app.js and index.html (data-t) use the keys. A new language = one file + one line here.
// Tests:       node --test tools/test_texts.js
// === END CONTEXT ===
import en from './lang/en.js';
import de from './lang/de.js';
import fr from './lang/fr.js';
import es from './lang/es.js';
import it from './lang/it.js';

export const LANGUAGES = { en, de, fr, es, it };
const KEY = 'walk-views-language';
const known = code => Object.hasOwn(LANGUAGES, code);

let stored = null;
try { stored = localStorage.getItem(KEY); } catch { /* no storage: decide by the browser's language */ }
let current = [stored, ...(navigator.languages ?? []).map(l => l.slice(0, 2).toLowerCase())].find(l => l && known(l)) ?? 'en';

export const language = () => current;
export function setLanguage(code) {
  if (!known(code)) return;
  current = code;
  try { localStorage.setItem(KEY, code); } catch { /* holds until the page is closed */ }
}

export const t = (key, values = {}) => LANGUAGES[current][key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
export const help = () => LANGUAGES[current].help;
// OSM has hundreds of kinds of places; those without a text here are left out rather than shown in English.
export const kind = type => (Object.hasOwn(LANGUAGES[current].kinds, type) ? LANGUAGES[current].kinds[type] : '');
