# Walk Views

How far is it from the hotel to the venue? Walk Views answers with a walk you know:
"About like home → Rathaus". Two maps, one around your hotel and one around your home, always
show the same ground scale. The area you can reach on foot and the route of the trip are laid
over the map of your home.

## Use

The *Help* tab holds the full manual. English, German, French, Spanish and Italian; the first visit
follows the browser's language. In short:

1. *My places*: set your home (a nearby street corner is enough) and places you know the walk to
2. *Compare*: enter where you stay and where you want to go
3. Save your places to a file: browsers may delete the stored data of pages you rarely visit

## Run locally

```sh
python3 -m http.server -d site 8000     # then open http://localhost:8000/
node --test tools/test_core.js tools/test_texts.js   # calculations, translations
python3 tools/test_page.py shots/       # whole page in Chrome with stand-in services (pip install playwright)
```

Opening `site/index.html` directly does not work, the scripts need a web server.

## Layout

```
site/     the deployed page: index.html, app.js (interface), core.js (calculations),
          services.js (requests), texts.js + lang/ (languages and manual), vendor/ (MapLibre GL JS 5.24.2)
tools/    tests
```

## Add a language

Copy `site/lang/en.js`, translate it, and add it to the imports and `LANGUAGES` in `site/texts.js`.
`tools/test_texts.js` reports missing texts.

## Privacy

Home and places are stored in your browser only. Their coordinates are sent to the public routing
server, typed addresses to the address search, and the visible map section to the map server.
“Suggest places” also asks Wikipedia for landmarks, with the position of home rounded to about 1 km.

## Deployment (GitHub Pages)

`.github/workflows/pages.yml` publishes `site/` on pushes to `main`.
One-time setting: *Settings → Pages → Build and deployment → Source: GitHub Actions*.

## Services and licences

- Code: MIT (`LICENSE`). MapLibre GL JS: BSD-3-Clause (`site/vendor/maplibre-LICENSE.txt`)
- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL; map by [OpenFreeMap](https://openfreemap.org)
- Walking times and routes: [Valhalla](https://github.com/valhalla/valhalla), public server run by [FOSSGIS e.V.](https://www.fossgis.de) under fair use
- Suggested places: [Wikipedia](https://www.wikipedia.org) (GeoSearch of the MediaWiki API), only on request
- Address search: [Nominatim](https://nominatim.org), at most one request per second, none while typing

These are donated services. For heavier use, run your own Valhalla and change the address in `site/services.js` and in the security policy of `site/index.html`.
