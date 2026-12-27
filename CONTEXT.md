# Project context: Walk Views
Verified-at: 598b423 (plus context-only comments)

## Purpose
Static web page that judges a walk at a travel destination by a walk known from home: two maps at the
same ground scale, the trip's reach area and route laid over the home map, walking time matched to own places.
Live: https://thw1.github.io/walk-views/

## Layout (load-bearing files only)
```
site/index.html       page, styles, Content-Security-Policy
site/app.js           state, maps, everything shown
site/core.js          pure calculations and the backup format; no browser, no network
site/services.js      requests to Valhalla (routing), Nominatim (search) and Wikipedia (suggested places)
site/texts.js         choice of language; site/lang/*.js = texts and manual per language, en.js is the reference
site/vendor/          MapLibre GL JS 5.24.2, unchanged except for the removed source map line
tools/test_core.js    calculations; tools/fixtures/ holds real answers of Valhalla and Wikipedia
tools/test_texts.js   translations complete, manual names the buttons as they are
tools/test_page.py    whole page in Chrome with stand-in services (by hand, not in CI)
.github/workflows/pages.yml   tests on push/PR, versions the files, deploys site/ from main
```

## Flow
1. A user action changes `saved` (own places) or `trip` in `site/app.js` and calls `update()`.
2. `update()` asks through `want()` for what is missing: walk, times, match, reachTrip, reachHome, hints.
3. `site/services.js::get` sends at most one request per second and service.
4. Each answer calls `update()` again; `store()` writes own data, `render()` draws what is there.
5. `site/core.js::matchWalk` picks the comparison; `lock()` and `fit()` keep both maps at one scale.

## Relationships
- site/index.html:connect-src ↔ site/services.js::VALHALLA, site/services.js::NOMINATIM, site/app.js::STYLE, the Wikipedias in site/services.js::suggest (every host must be allowed)
- site/index.html:data-t → site/lang/en.js (keys, filled in by site/app.js::renderTexts)
- site/services.js::get → site/lang/en.js:routingDown and the like (keys built from two halves)
- site/services.js::search → site/lang/en.js:kinds (OSM type as key; `stop` is set by us)
- site/core.js::matchWalk → site/app.js::headline (`kind` = key of the sentence)
- site/core.js::parseBackup ↔ site/app.js::readStored (one format for files and localStorage `walk-views`)
- site/texts.js::setLanguage → localStorage `walk-views-language`
- .github/workflows/pages.yml → import lines in site/*.js (rewritten with the commit on deployment)
- tools/test_page.py::CATCH → `maplibregl.Map` (wraps it to reach the maps; app.js has no test hook)

## Run and test
```sh
python3 -m http.server -d site 8000
node --test tools/test_core.js tools/test_texts.js
python3 tools/test_page.py shots/      # some minutes; pip install playwright, needs Chrome; PWDEBUG=1 to watch
```

## Conventions
- Design rationale lives in the file headers (`=== CONTEXT ===`) and `CTX:` blocks; this file only maps.
- Points are `{lat, lon}`, coordinates in shapes `[lon, lat]`; times in seconds, the walking limit in minutes.
- User-facing words only in site/lang/*.js, also for errors (`core.Problem`); inserted with textContent.
- Orange = trip, blue = home, everywhere.
- The repository uses Git's SHA-256 format: clone it; a folder made with plain `git init` cannot push to it.
- Pages: Settings → Pages → Source = GitHub Actions, and `main` allowed in the environment `github-pages`.

## Known limitations
See the `Limitations:` fields in site/core.js, site/services.js and tools/test_page.py. In short: 15 % as "alike"
is a guess, walking times are model values, the request limit holds per open page only.
