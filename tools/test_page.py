#!/usr/bin/env python3
# === CONTEXT ===
# Purpose:     Run the whole page in a browser against stand-in services (check 5 of DESIGN-v1),
#              at phone and desktop width; writes screenshots to the folder given as argument.
# Decisions:   Services are answered here, so the test needs no network and does not burden the
#              donated servers. Times = straight distance * 1.3 at 1.4 m/s.
#              The maps are caught by wrapping maplibregl.Map, so app.js needs no test hook.
# Constraints: pip install playwright; uses installed Chrome (CHROME=/path) with software WebGL.
# Limitations: No real map tiles; the map background stays plain.
# Tests:       python3 tools/test_page.py [screenshot folder]
# === END CONTEXT ===
import functools, http.server, json, math, os, sys, threading, time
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
        if self.fail == name: return send({"error": "Too many requests"}, 429)
        if u.hostname == "tiles.openfreemap.org":
            return send({"version": 8, "sources": {}, "layers": [{"id": "bg", "type": "background", "paint": {"background-color": "#eef0ee"}}]})
        if name == "search":
            hits = {"hotel": [{"name": "Hotel One", "display_name": "Hotel One, Prague", "lat": "50.0870", "lon": "14.4200"},
                              {"name": EVIL, "display_name": EVIL, "lat": "50.09", "lon": "14.43"}],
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
    assert "try an example" in page.inner_text("#facts")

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
        b.close()
