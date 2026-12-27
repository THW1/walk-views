#!/usr/bin/env python3
# === CONTEXT ===
# Purpose:     Run the whole page in a browser against stand-in services (no network needed),
#              at phone and desktop width, then one check per fault found so far; writes screenshots to the folder given as argument.
# Decisions:   Services are answered here, so results repeat and the donated servers are spared.
#              Times = straight distance * 1.3 at 1.4 m/s.
#              The maps are caught by wrapping maplibregl.Map, so app.js needs no test hook.
# Constraints: pip install playwright; uses installed Chrome (CHROME=/path) with software WebGL.
#              Runs without a window; PWDEBUG=1 shows it step by step.
# Limitations: No real map tiles (the map is one plain colour) and no Safari; touch is simulated in Chrome.
# Tests:       python3 tools/test_page.py [screenshot folder]
# === END CONTEXT ===
import base64, functools, http.server, json, math, os, sys, threading, time
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

SITE = Path(__file__).parent.parent / "site"
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else None
EVIL = "<img src=x onerror=window.hacked=1>"

def dist(a, b):
    k = math.pi / 180 * 6371008.8
    return math.hypot((b["lat"] - a["lat"]) * k, (b["lon"] - a["lon"]) * k * math.cos(a["lat"] * math.pi / 180))

def encode(points):
    out, last = "", [0, 0]
    for p in points:
        for i, v in enumerate((round(p["lat"] * 1e6), round(p["lon"] * 1e6))):
            d, last[i] = v - last[i], v
            d = ~(d << 1) if d < 0 else d << 1
            while d >= 32:
                out += chr((32 | d & 31) + 63); d >>= 5
            out += chr(d + 63)
    return out

class Services:
    def __init__(self): self.calls, self.fail = [], None
    def __call__(self, route):
        u = urlparse(route.request.url); q = parse_qs(u.query)
        if u.hostname in ("127.0.0.1",) or u.scheme in ("blob", "data"): return route.continue_()
        name = u.path.strip("/").split("/")[-1]
        self.calls.append((time.monotonic(), u.hostname, name, q))
        head = {"access-control-allow-origin": "*"}
        send = lambda body, status=200: route.fulfill(status=status, headers=head, content_type="application/json", body=json.dumps(body))
        if "/tile/" in u.path:
            if self.fail == "tile": return route.fulfill(status=500, headers=head)
            return route.fulfill(headers=head, content_type="image/png", body=PIXEL)
        if self.fail == name: return send({"error": "Too many requests"}, 429)
        if u.hostname == "tiles.openfreemap.org":
            return send({"version": 8, "sources": {"t": {"type": "raster", "tileSize": 256, "tiles": ["https://tiles.openfreemap.org/tile/{z}/{x}/{y}"]}},
                         "layers": [{"id": "bg", "type": "background", "paint": {"background-color": "#eef0ee"}},
                                    {"id": "t", "type": "raster", "source": "t"}]})
        if u.hostname.endswith(".wikipedia.org"):
            near = lambda title, m, type: {"title": title, "lat": 53.55 + m / 111195, "lon": 10.0, "type": type}
            return send({"query": {"geosearch": [near("Town", 100, "city"), near("Far Tower (Town)", 2000, "landmark"), near("Town Hall", 800, "building"),
                                                 near("Same as A", 560, "landmark"), near(EVIL, 1200, None)]}})
        if name == "search":
            hits = {"hotel": [{"name": "Hotel One", "display_name": "Hotel One, Prague", "lat": "50.0870", "lon": "14.4200"},
                              {"name": EVIL, "display_name": EVIL, "lat": "50.09", "lon": "14.43"}],
                    "station": [{"name": "Central", "display_name": "Central, Track 9", "category": "railway", "type": "stop", "lat": "50.0870", "lon": "14.4240"},
                                {"name": "Central", "display_name": "Central, Main Square", "category": "railway", "type": "station", "lat": "50.0870", "lon": "14.4200"}],
                    "venue": [{"name": "Venue", "display_name": "Venue, Prague", "lat": "50.0980", "lon": "14.4300"}]}
            return send(hits.get(q["q"][0], []))
        b = json.loads(q["json"][0]); assert b["costing"] == "pedestrian"
        t = lambda m: m * 1.3 / 1.4
        if name == "sources_to_targets":
            if any(dist(b["sources"][0], p) > 30000 for p in b["targets"]):   # as the real server does
                return send({"error_code": 154, "error": "Path distance exceeds the max distance limit: 30000 meters"}, 400)
            return send({"sources_to_targets": [[{"time": t(dist(b["sources"][0], p))} for p in b["targets"]]]})
        if name == "route":
            a, z = b["locations"]; mid = {"lat": a["lat"], "lon": z["lon"]}
            return send({"trip": {"summary": {"time": t(dist(a, z)), "length": dist(a, z) * 1.3 / 1000}, "legs": [{"shape": encode([a, mid, z])}]}})
        o = b["locations"][0]
        def ring(m):
            r = m * 60 * 1.4 / 1.3 / 6371008.8 * 180 / math.pi
            return [[[o["lon"] + r * (1 - .25 * (k % 2)) * math.sin(k * math.pi / 8) / math.cos(o["lat"] * math.pi / 180),
                      o["lat"] + r * (1 - .25 * (k % 2)) * math.cos(k * math.pi / 8)] for k in range(17)]]
        return send({"features": [{"properties": {"contour": c["time"]}, "geometry": {"type": "Polygon", "coordinates": ring(c["time"])}} for c in reversed(b["contours"])]})

PIXEL = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")
SCALES = """() => window.caught.map(m => 40075016.686 * Math.cos(m.getCenter().lat * Math.PI/180) / (512 * 2 ** m.getZoom()))"""
CATCH = """let g; Object.defineProperty(window, 'maplibregl', {configurable: true, get: () => g, set: v => {
  g = {...v, Map: class extends v.Map { constructor(o) { super(o); (window.caught ??= []).push(this); } }}; }});"""

def until(page, js):   # not wait_for_function: the page's security policy forbids eval
    for _ in range(150):
        if page.evaluate(js): return
        page.wait_for_timeout(100)
    raise AssertionError(f"never true: {js}")

def same_scale(page):
    a, b = page.evaluate(SCALES)
    assert abs(a / b - 1) < 0.005, (a, b)
    return a

def run(browser, base, size, name):
    services = Services()
    ctx = browser.new_context(viewport=dict(zip(("width", "height"), size)), device_scale_factor=2, accept_downloads=True)
    ctx.route("**/*", services)
    page = ctx.new_page(); page.add_init_script(CATCH)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "429" not in m.text else None)
    shot = lambda what: OUT and page.screenshot(path=OUT / f"{name}-{what}.png", full_page=size[0] < 900)
    settle = lambda: (until(page, "!document.querySelector('#headline').textContent.includes('Calculating')"), page.wait_for_timeout(5500))
    page.goto(base); page.wait_for_timeout(1500); shot("0-start")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "page is wider than the screen"

    # a map that failed to load comes with "Try again"
    services.fail = "positron"; page.reload(); page.wait_for_selector("text=could not be loaded")
    services.fail = None; page.click("text=Try again"); until(page, "caught.every(m => m.ready)")
    assert page.locator("#problemsbox").is_hidden()

    # example is shown but never stored
    page.click("text=try an example"); settle(); shot("1-example")
    assert "home →" in page.inner_text("#headline"), page.inner_text("#headline")
    same_scale(page)
    assert json.loads(page.evaluate("localStorage.getItem('walk-views')"))["home"] is None
    page.reload(); page.wait_for_timeout(1000)
    assert "Try an example" in page.inner_text("#facts")

    # places added before home survive a look at the example
    page.click("#tab-places"); page.fill("#place-text", "venue"); page.press("#place-text", "Enter")
    page.wait_for_selector("#list li"); page.click("#tab-compare"); page.click("text=try an example")
    page.click("#tab-places"); until(page, "document.querySelectorAll('#list li').length === 4")
    page.fill("#home-text", "venue"); page.press("#home-text", "Enter")
    until(page, "document.querySelectorAll('#list li').length === 1")

    # own places from a backup file, with a hostile name and a place without a route
    page.click("#tab-places")
    good = {"v": 1, "home": {"name": "Home", "lat": 53.5527, "lon": 10.0066}, "limit": 15, "places": [
        {"name": "Bakery", "lat": 53.5553, "lon": 10.0025}, {"name": EVIL, "lat": 53.5503, "lon": 9.992},
        {"name": "Harbour", "lat": 53.5413, "lon": 9.9841}, {"name": "North Pole", "lat": 84.0, "lon": 10.0}]}
    page.set_input_files("#file", {"name": "bad.json", "mimeType": "application/json", "buffer": b'{"v":7}'})
    page.wait_for_selector("text=Not a Walk Views backup file")
    page.set_input_files("#file", {"name": "b.json", "mimeType": "application/json", "buffer": json.dumps(good).encode()})
    page.wait_for_selector("text=no route"); page.wait_for_timeout(2500)
    assert page.locator("#problemsbox").is_hidden()
    assert page.locator("#list li").count() == 4
    page.click("text=Remove >> nth=3"); page.wait_for_timeout(1500)
    page.fill("#list input >> nth=0", "Corner bakery"); page.press("#list input >> nth=0", "Enter")
    shot("2-places")
    with page.expect_download() as d: page.click("#save")
    kept = json.loads(Path(d.value.path()).read_text())
    assert [p["name"] for p in kept["places"]] == ["Corner bakery", EVIL, "Harbour"] and kept["limit"] == 15

    # trip: choice from several hits, then a single hit
    page.click("#tab-compare")
    page.fill("#from-text", "hotel"); page.press("#from-text", "Enter")
    page.click(".found button >> nth=0")
    page.fill("#to-text", "venue"); page.press("#to-text", "Enter")
    until(page, "document.querySelector('#bars').children.length === 4"); page.wait_for_timeout(4500); shot("3-compare")
    assert "Over your walking limit" in page.inner_text("#facts")
    link = page.get_attribute("#facts a", "href")
    assert "travelmode=transit" in link and "50.087" in link and "53.55" not in link
    before = same_scale(page)

    # moving and zooming by hand keeps the scales equal
    box = page.locator("#homemap").bounding_box(); page.locator("#homemap").scroll_into_view_if_needed()
    box = page.locator("#homemap").bounding_box(); x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y); page.mouse.wheel(0, 600); page.wait_for_timeout(900)
    after = same_scale(page); assert after > before * 1.2, (before, after)
    page.mouse.down(); page.mouse.move(x + 60, y + 90, steps=5); page.mouse.up(); page.wait_for_timeout(900); same_scale(page)
    page.evaluate("caught[0].jumpTo({zoom: 20})"); same_scale(page)
    page.evaluate("caught[0].jumpTo({zoom: 14, center: [103.8, 1.35]})"); same_scale(page)
    page.click("#ring button >> nth=2"); page.wait_for_timeout(500); same_scale(page)

    # point set by tapping the map
    page.click("#to button:has-text('On map')"); page.wait_for_timeout(700)
    box = page.locator("#tripmap").bounding_box(); page.mouse.click(box["x"] + box["width"] / 2 + 8, box["y"] + box["height"] / 2)
    until(page, "document.querySelector('#facts').textContent.includes('Point on the map')")
    until(page, "document.querySelector('#headline').textContent.startsWith('Shorter than')")

    # failing service: named, rest stays, retry works
    services.fail = "route"
    page.fill("#to-text", "venue"); page.press("#to-text", "Enter")
    page.wait_for_selector("text=The routing service is busy"); shot("4-busy")
    services.fail = None; page.click("text=Try again")
    until(page, "document.querySelector('#bars').children.length === 4")
    page.wait_for_timeout(5000)

    # after a reload home, places and known walking times are there without asking again
    services.calls.clear(); page.reload(); page.wait_for_timeout(4000)
    assert not [c for c in services.calls if c[2] == "sources_to_targets"]
    page.click("#tab-places"); assert page.locator("#list li").count() == 3 and "min" in page.inner_text("#list")

    assert not page.evaluate("window.hacked"), "a name was run as code"
    assert "53.55" not in page.url
    assert not errors, errors
    ctx.close()
    return services

def P(name, lat, lon): return {"name": name, "lat": lat, "lon": lon}
OWN = {"v": 1, "home": P("Some Street 1", 53.55, 10.0), "limit": 25, "places": [P("A", 53.555, 10.0), P("B", 53.565, 10.0)]}

def check_two_tabs(open_, go):
    services, ctx, old = open_(OWN)
    new = ctx.new_page(); new.goto(old.url); new.wait_for_timeout(1500)
    new.click("#tab-places"); go(new, "place", "venue"); new.wait_for_timeout(2500)
    go(old, "from", "venue"); old.wait_for_timeout(2500)
    assert stored(old) == ["A", "B", "Venue"], stored(old)
    old.click("#tab-places"); assert old.locator("#list li").count() == 3
    # also when the old tab was asleep and missed the change
    # (a page gets no storage event for what it writes itself, so this looks like a missed one)
    old.evaluate("s => { localStorage.setItem('walk-views', s); document.dispatchEvent(new Event('visibilitychange')); }", json.dumps(OWN))
    old.wait_for_timeout(1500); assert old.locator("#list li").count() == 2
    old.wait_for_timeout(1500); calls = len(services.calls); old.wait_for_timeout(2000)
    assert len(services.calls) == calls, "tabs keep answering each other"

def check_stations(open_, go):
    _, _, page = open_(OWN); go(page, "from", "station"); page.wait_for_selector("#from .found button")
    hits = page.locator("#from .found button").all_inner_texts()
    assert "Main Square" in hits[0] and "station" in hits[0], hits
    assert "Track 9" in hits[1] and "stopping point" in hits[1], hits

def check_rename_then_remove(open_, go):
    _, _, page = open_(OWN); page.click("#tab-places"); page.click("#list input >> nth=0"); page.keyboard.type("x")
    box = page.locator("#list button").nth(1).bounding_box(); page.mouse.move(box["x"] + 20, box["y"] + 20)
    page.mouse.down(); page.wait_for_timeout(80); page.mouse.up(); page.wait_for_timeout(1500)
    assert len(stored(page)) == 1 and "x" in stored(page)[0], stored(page)
    assert "min" in page.inner_text("#list li"), "walking time missing after the change"

def check_home_label(open_, go):
    _, _, page = open_(OWN); assert "Some Street" not in page.inner_text("body")
    page.click("#tab-places"); go(page, "home", "venue"); page.wait_for_timeout(1500)
    assert page.inner_text("#homecap") == "Around home", page.inner_text("#homecap")

def check_closer_walk_is_drawn(open_, go):
    services, _, page = open_(OWN)   # A 9 min, B 26 min; venue from the hotel 21 min
    go(page, "from", "hotel"); page.click(".found button >> nth=0"); go(page, "to", "venue"); page.wait_for_timeout(6000)
    assert page.inner_text("#headline").startswith("Between"), page.inner_text("#headline")
    last = json.loads([c for c in services.calls if c[2] == "route"][-1][3]["json"][0])["locations"][1]
    assert last["lat"] == 53.565, last

def check_example_is_not_saved(open_, go):
    _, _, page = open_(None); page.click("text=try an example"); page.wait_for_timeout(500)
    page.evaluate("() => { limit.value = 40; limit.dispatchEvent(new Event('input')) }")
    page.click("#tab-places"); assert page.locator("#save").is_disabled()
    go(page, "home", "venue"); page.wait_for_timeout(1500)
    assert page.locator("#save").is_enabled() and page.input_value("#limit") == "40", page.input_value("#limit")

def check_map_warning_goes(open_, go):
    services, _, page = open_(OWN); services.fail = "tile"
    page.evaluate("caught[0].jumpTo({center: [20, 40], zoom: 9})"); page.wait_for_selector("text=could not be loaded")
    page.wait_for_timeout(1000); assert page.locator("#problemsbox").is_visible()
    services.fail = None; page.evaluate("caught[0].jumpTo({center: [30, 45], zoom: 9})"); page.wait_for_timeout(1500)
    assert page.locator("#problemsbox").is_hidden()

def check_old_hits_go(open_, go):
    _, _, page = open_(OWN); go(page, "from", "hotel"); page.wait_for_selector("#from .found button")
    page.click("#from button:has-text('On map')"); box = page.locator("#tripmap").bounding_box()
    page.mouse.click(box["x"] + 200, box["y"] + 200); page.wait_for_timeout(500)
    assert page.locator("#from .found button").count() == 0

def check_example_with_own_places(open_, go):
    _, _, page = open_(OWN); go(page, "from", "hotel"); page.click(".found button >> nth=0"); page.wait_for_timeout(1500)
    page.click("#tab-help"); page.click("#helpexample"); page.wait_for_timeout(4000)
    assert page.locator("#compare").is_visible() and "Hamburg Hbf" in page.inner_text("#homecap") and "Kunsthalle" in page.inner_text("#bars")
    assert stored(page) == ["A", "B"], stored(page)
    page.click("#endexample"); page.wait_for_timeout(3000)
    assert page.inner_text("#homecap").startswith("Around home") and page.get_attribute("#from-text", "placeholder") == "Hotel One"
    page.click("#tab-places"); assert page.locator("#list li").count() == 2 and page.locator("#examplebar").is_hidden()

def check_languages(open_, go):
    _, _, page = open_(OWN)
    for code, compare in [("de", "Vergleich"), ("fr", "Comparer"), ("es", "Comparar"), ("it", "Confronta"), ("en", "Compare")]:
        page.select_option("#language", code)
        assert page.inner_text("#tab-compare") == compare and page.evaluate("document.documentElement.lang") == code
        page.click("#tab-help"); assert page.locator("#manual h2").count() == 7
        for tab in ("compare", "places", "help"):
            page.click(f"#tab-{tab}")
            for width in (320, 375, 900, 1200):
                page.set_viewport_size({"width": width, "height": 800})
                wide = page.evaluate("""() => [document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('button, select, label, #limittext')]
                    .filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map(e => e.textContent)]""")
                assert wide[0] <= 0 and len(wide) == 1, (code, tab, width, wide)
    page.select_option("#language", "de"); page.reload(); page.wait_for_timeout(2000)
    assert page.inner_text("#tab-places") == "Meine Orte", "language is forgotten"

def check_messages_change_language(open_, go):
    services, _, page = open_(OWN); go(page, "from", "hotel"); page.click(".found button >> nth=0"); page.wait_for_timeout(2500)
    services.fail = "route"; go(page, "to", "venue"); page.wait_for_selector("text=The routing service is busy")
    page.select_option("#language", "de"); assert "Routing-Dienst ist ausgelastet" in page.inner_text("#problems")
    services.fail = None; page.click("text=Erneut versuchen"); page.wait_for_timeout(5000)
    assert "Zwischen Zuhause" in page.inner_text("#headline") and "1,8 km" in page.inner_text("#facts"), page.inner_text("#answer")
    go(page, "from", "station"); page.wait_for_timeout(1500)
    assert "Bahnhof" in page.inner_text("#from .found") and services.calls[-1][3]["accept-language"] == ["de"]

def check_browser_language(open_, go):
    _, _, page = open_(None, locale="fr-CH"); assert page.inner_text("#tab-help") == "Aide"
    _, _, page = open_(None, locale="ja-JP"); assert page.inner_text("#tab-help") == "Help"

def swipe(page, x, y, dy, fingers):
    cdp = page.context.new_cdp_session(page)
    at = lambda d: [{"x": x + 40 * i, "y": y + d, "id": i} for i in range(fingers)]
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": at(0)})
    for k in range(1, 13): cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": at(dy * k / 12)}); page.wait_for_timeout(16)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []}); page.wait_for_timeout(700)

def check_fingers(open_, go):
    _, _, page = open_(OWN, viewport={"width": 390, "height": 780}, has_touch=True, is_mobile=True)
    page.select_option("#language", "de")
    page.evaluate("scrollTo(0, 0); homemap.scrollIntoView({block: 'center'})"); page.wait_for_timeout(500)
    where = lambda: page.evaluate("[scrollY, caught[1].getCenter().lat, caught[1].getZoom()]")
    box = page.locator("#homemap").bounding_box(); x, y = box["x"] + 120, box["y"] + box["height"] / 2
    before = where(); swipe(page, x, y, 120, 1); one = where()
    assert one[0] < before[0] - 60 and abs(one[1] - before[1]) < 1e-9, ("one finger", before, one)
    assert page.locator("#homemap .maplibregl-mobile-message").text_content() == "Karte mit zwei Fingern bewegen"
    box = page.locator("#homemap").bounding_box(); y = box["y"] + box["height"] / 2 - 40
    swipe(page, x, y, 80, 2); two = where()
    assert abs(two[0] - one[0]) < 5 and two[1] > one[1] + 0.001, ("two fingers", one, two)
    page.evaluate("scrollTo(0, 0)"); page.tap("#tab-places"); page.tap("#place button:has-text('Karte')"); page.wait_for_timeout(900)
    box = page.locator("#homemap").bounding_box(); page.touchscreen.tap(box["x"] + 60, box["y"] + 60); page.wait_for_timeout(1500)
    assert stored(page)[-1] == "Neuer Ort", stored(page)

def check_mouse_needs_no_key(open_, go):
    _, _, page = open_(OWN); before = page.evaluate("caught[1].getZoom()")
    box = page.locator("#homemap").bounding_box(); page.mouse.move(box["x"] + 200, box["y"] + 200); page.mouse.wheel(0, -400); page.wait_for_timeout(800)
    assert page.evaluate("caught[1].getZoom()") > before + 0.2

def check_suggestions(open_, go):
    services, _, page = open_(OWN, locale="de-DE"); page.click("#tab-places")
    asked = lambda: [c for c in services.calls if c[1].endswith("wikipedia.org")]
    assert not asked(), "asked Wikipedia without being told to"
    page.click("#suggest"); page.wait_for_selector("#hints li"); page.wait_for_timeout(500)
    rows = page.locator("#hints li").all_inner_texts()
    assert [r.split("\n")[0] for r in rows] == ["Town Hall", EVIL, "Far Tower"] and "12 min" in rows[0], rows   # by walking time; no towns, nothing twice
    q = asked()[0]; assert q[1] == "de.wikipedia.org" and q[3]["gscoord"] == ["53.55|10"] and q[3]["origin"] == ["*"], q
    page.click("#hints li >> nth=0"); page.click("#hints li >> nth=2"); page.wait_for_timeout(2500)
    assert stored(page) == ["A", "B", "Town Hall", "Far Tower"], stored(page)
    assert page.locator("#hints input:checked").count() == 2 and page.locator("#list li").count() == 4
    page.click("#hints li >> nth=0"); page.wait_for_timeout(300); assert stored(page) == ["A", "B", "Far Tower"]
    page.click("#list li:nth-child(3) button"); page.wait_for_timeout(300); assert page.locator("#hints input:checked").count() == 0
    assert len(asked()) == 1, "one request must do"
    page.click("#suggest"); assert page.locator("#hints").is_hidden()
    services.fail = "api.php"; page.click("#suggest"); page.wait_for_selector("text=Wikipedia ist ausgelastet")
    services.fail = None; page.click("text=Erneut versuchen"); page.wait_for_selector("#hints li")
    assert not page.evaluate("window.hacked")

def check_no_suggestions_without_home(open_, go):
    _, _, page = open_(None); page.click("#tab-places"); assert page.locator("#suggest").is_disabled()
    page.click("#tab-help"); page.click("#helpexample"); page.click("#tab-places"); assert page.locator("#suggest").is_disabled()

def check_home_is_rounded_for_wikipedia(open_, go):
    own = {**OWN, "home": P("Home", 53.55678, 10.01234)}
    services, _, page = open_(own); page.click("#tab-places"); page.click("#suggest"); page.wait_for_selector("#hints li")
    sent = [str(c[3]) for c in services.calls if c[1].endswith("wikipedia.org")]
    assert sent and all("53.56|10.01" in s and "5678" not in s for s in sent), sent

def stored(page): return [p["name"] for p in json.loads(page.evaluate("localStorage.getItem('walk-views')"))["places"]]

# CTX: Runs every function called check_*; a new check needs no registration.
def checks(browser, base):
    failed = 0
    for name, check in [(n, f) for n, f in globals().items() if n.startswith("check_")]:
        contexts = []
        def open_(own, **options):
            services = Services(); ctx = browser.new_context(**{"viewport": {"width": 1200, "height": 800}, **options}); contexts.append(ctx)
            ctx.route("**/*", services); ctx.set_default_timeout(8000)
            page = ctx.new_page(); page.add_init_script(CATCH); page.goto(base)
            if own: page.evaluate("s => localStorage.setItem('walk-views', s)", json.dumps(own)); page.goto(base)
            page.wait_for_timeout(2500); return services, ctx, page
        def go(page, slot, text): page.fill(f"#{slot}-text", text); page.press(f"#{slot}-text", "Enter")
        try: check(open_, go); print("ok", name)
        except Exception as e: failed += 1; print("FAILED", name, "-", str(e).splitlines()[0] if str(e) else type(e).__name__)
        for c in contexts: c.close()
    return failed

if __name__ == "__main__":
    if OUT: OUT.mkdir(parents=True, exist_ok=True)
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"), args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        for size, name in (((390, 780), "phone"), ((1280, 800), "desktop")):
            run(b, f"http://127.0.0.1:{srv.server_port}/", size, name); print("ok", name)
        failed = checks(b, f"http://127.0.0.1:{srv.server_port}/")
        b.close()
    sys.exit(1 if failed else 0)
