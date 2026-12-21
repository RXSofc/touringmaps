"""Pilih rute on the REAL touring screen: menu row, progressive candidates in colour, selection, "Pakai rute ini" (verified, saved
as stops), toll never offered or saved, "hindari bagian ini", closing, a frozen origin. Real js/views/touring.js, rooms.js, routing.js,
routeoptions.js and Leaflet; in-memory Firebase; an OpenRouteService stand-in (https://ors.test) that returns routes of known shapes.
Needs the http server on :8099 (python3 tests/run_browser_tests.py starts it)."""
import json, math, re, sys
from playwright.sync_api import sync_playwright

START = (-6.8419, 107.4549)            # the fake GPS fix, lat/lng
DEST = (-7.7956, 110.3695)             # the room's destination (Yogyakarta)
PALETTE = ['#1F6FEB', '#D98E04', '#0E9F8E', '#7A3FC9']
M = 111194.9

def deg(m): return m / M
def densify(pts, per=20):
    out = [pts[0]]; way = [0]
    for a, b in zip(pts, pts[1:]):
        for j in range(1, per + 1): out.append([a[0] + (b[0] - a[0]) * j / per, a[1] + (b[1] - a[1]) * j / per])
        way.append(len(out) - 1)
    return out, way
def hav(a, b):
    la1, la2 = math.radians(a[1]), math.radians(b[1]); dl = math.radians(b[0] - a[0]); dp = la2 - la1
    h = math.sin(dp / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(dl / 2) ** 2
    return 2 * 6371008.8 * math.asin(math.sqrt(h))

def ors_answer(points, toll=False):
    coords, way = densify(points)
    segs = []
    for i in range(len(points) - 1):
        s, e = way[i], way[i + 1]; mid = (s + e) // 2
        segs.append({'steps': [
            {'distance': 100, 'duration': 10, 'type': 11, 'name': '-', 'way_points': [s, mid]},
            {'distance': 5000, 'duration': 500, 'type': 1, 'name': f'Jalan Raya {i + 1}', 'way_points': [mid, e]},
            {'distance': 0, 'duration': 0, 'type': 10, 'name': '-', 'way_points': [e, e]}]})
    dist = sum(hav(coords[k], coords[k + 1]) for k in range(len(coords) - 1))
    return {'features': [{'geometry': {'type': 'LineString', 'coordinates': coords}, 'properties': {
        'summary': {'distance': dist, 'duration': dist / 10}, 'way_points': way, 'segments': segs,
        'extras': {'tollways': {'values': [[0, len(coords) - 1, 1 if toll else 0]]}}}}]}

def shape(body, same=False):
    co = body['coordinates']; a, b = co[0], co[-1]
    if same: return [a, b]
    mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    poly = (body.get('options') or {}).get('avoid_polygons')
    if poly:
        ring = poly['coordinates'][0]; cx = sum(p[0] for p in ring) / len(ring); cy = sum(p[1] for p in ring) / len(ring)
        return [a, [cx, cy + deg(6000)], b]
    if len(co) > 2: return co
    pref = body.get('preference')
    if pref == 'shortest': return [a, [mid[0], mid[1] - deg(4000)], b]
    if pref == 'recommended': return [a, [mid[0], mid[1] + deg(9000)], b]
    return [a, b]

class Ors:
    def __init__(self): self.log = []; self.toll = lambda body: False; self.status = lambda body: None; self.same = False
    def __call__(self, route):
        body = json.loads(route.request.post_data or '{}'); self.log.append(body)
        st = self.status(body)
        if st: route.fulfill(status=st, content_type='application/json', body=json.dumps({'error': {'code': 2099, 'message': 'refused'}})); return
        route.fulfill(status=200, content_type='application/geo+json', body=json.dumps(ors_answer(shape(body, self.same), toll=self.toll(body))))

fails = []
def check(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)

def open_page(b, ors, *, router='ors', size=(412, 800), osrm_toll=False):
    ctx = b.new_context(viewport={'width': size[0], 'height': size[1]}, geolocation={'latitude': START[0], 'longitude': START[1], 'accuracy': 12}, permissions=['geolocation'])
    pg = ctx.new_page(); pg.errs = []; pg.ctx = ctx
    pg.on('pageerror', lambda e: pg.errs.append(str(e)))
    pg.route(re.compile(r'.*ors\.test.*'), ors)
    def osrm(route):
        pts = [tuple(map(float, p.split(','))) for p in re.search(r'/route/v1/[^/]+/([^?]+)', route.request.url.replace('%3B', ';').replace('%2C', ',')).group(1).split(';')]
        coords, _ = densify([list(p) for p in pts], 10)
        cls = ['toll', 'motorway'] if osrm_toll else []
        steps = [{'maneuver': {'type': 'depart', 'location': pts[0]}, 'name': 'Jalan Tol Test' if osrm_toll else 'Jalan Raya', 'distance': 1000, 'intersections': [{'classes': cls}], 'geometry': {'type': 'LineString', 'coordinates': [pts[0], pts[-1]]}},
                 {'maneuver': {'type': 'arrive', 'location': pts[-1]}, 'name': '', 'distance': 0, 'intersections': [{'classes': []}], 'geometry': {'type': 'LineString', 'coordinates': [pts[-1], pts[-1]]}}]
        route.fulfill(status=200, content_type='application/json', body=json.dumps({'code': 'Ok', 'routes': [{'distance': 300000, 'duration': 30000, 'geometry': {'type': 'LineString', 'coordinates': coords}, 'legs': [{'steps': steps}]}]}))
    pg.route(re.compile(r'.*router\.project-osrm\.org.*'), osrm)
    pg.route(re.compile(r'.*(tile|openfreemap|openmaptiles|nominatim|overpass|open-meteo|maptiler|arcgis|cartocdn|openstreetmap)\..*'), lambda r: r.abort())
    pg.goto(f'http://localhost:8099/tests/touring-smoke.html?router={router}')
    pg.wait_for_function('window.__ready || window.__error', timeout=20000)
    err = pg.evaluate('window.__error')
    if err: print('MOUNT ERROR:', err[:800]); sys.exit(2)
    pg.wait_for_timeout(1800)
    return pg

def menu_row(pg): pg.locator('button[aria-label="Map menu"]').click(); pg.locator('.mi', has_text='SPBU terdekat').wait_for(state='visible', timeout=5000)
def open_options(pg):
    menu_row(pg); pg.locator('.mi', has_text='Pilih rute').click()
    pg.locator('.sheet').wait_for(timeout=8000)
def rows(pg): return pg.locator('.ropt__row')
def wait_rows(pg, n, t=15000): pg.wait_for_function(f"document.querySelectorAll('.ropt__row').length >= {n}", timeout=t)
def strokes(pg): return pg.evaluate("[...document.querySelectorAll('.leaflet-overlay-pane path')].map((p) => (p.getAttribute('stroke') || '').toUpperCase())")
def via_saved(pg): return pg.evaluate("JSON.stringify(window.__tree.rooms[window.__roomId].destination.via ?? null)")
def settle(pg, ms=600): pg.wait_for_timeout(ms)
def tap_on_route(pg, latlng, widen=True):
    if widen: pg.evaluate("([a, b]) => window.__lmap.fitBounds([a, b], { padding: [60, 60], animate: false })", [list(START), list(DEST)]); settle(pg, 500)
    pt = pg.evaluate("(m) => { const p = window.__lmap.latLngToContainerPoint(m); const r = document.querySelector('.leaflet-container').getBoundingClientRect(); return [r.left + p.x, r.top + p.y]; }", list(latlng))
    pg.mouse.click(pt[0], pt[1])
CIRCLE = "[...document.querySelectorAll('.leaflet-overlay-pane path')].some((p) => p.getAttribute('stroke-dasharray') === '6 6')"   # our circle; the rider's accuracy ring is '4 4'

with sync_playwright() as p:
    b = p.chromium.launch()
    MID = ((START[0] + DEST[0]) / 2, (START[1] + DEST[1]) / 2)

    # ---- 1: the happy path
    ors = Ors(); pg = open_page(b, ors); n0 = len(ors.log)
    menu_row(pg)
    check(pg.locator('.mi', has_text='Pilih rute').is_visible(), 'the owner, with a destination, has "Pilih rute" in the menu')
    pg.locator('.mi', has_text='Pilih rute').click(); pg.locator('.sheet').wait_for(timeout=8000)
    wait_rows(pg, 3)
    pg.wait_for_function("(document.querySelector('.ropt__status') || {}).hidden !== false", timeout=15000)
    n_rows = rows(pg).count()
    check(3 <= n_rows <= 4, f'3-4 candidates arrive (got {n_rows})')
    labels = [rows(pg).nth(i).locator('.ropt__label').inner_text() for i in range(n_rows)]
    check(labels[0] == 'Utama' and any(l.startswith('Via ') for l in labels), 'labels: the base route first, side routes as "Via <street>": %s' % labels)
    check(rows(pg).nth(0).locator('.ropt__pick').get_attribute('aria-pressed') == 'true' and rows(pg).nth(0).locator('.ropt__use').count() == 1, 'the first candidate is selected and offers "Pakai rute ini"')
    st = set(strokes(pg)); check(all(c in st for c in PALETTE[:n_rows]), 'every candidate is drawn on the real map in its own colour: %s' % sorted(st & set(PALETTE)))
    sw = pg.evaluate("[...document.querySelectorAll('.ropt__swatch')].map((e) => getComputedStyle(e).backgroundColor)")
    check(len(sw) == n_rows and len(set(sw)) == n_rows, 'every row has its own colour swatch')
    search_reqs = ors.log[n0:]
    check(len(search_reqs) <= 8 + 1 and 'avoid_features' in (search_reqs[0].get('options') or {}), 'at most 8 search requests (+ the route screen\'s own), the first the plain base route that already avoids toll (%d)' % len(search_reqs))
    check(any(r.get('preference') == 'shortest' for r in search_reqs) and any(len(r['coordinates']) == 3 and r.get('radiuses') == [-1, 5000, -1] for r in search_reqs), 'the strategies ran: a preference, and side points that may snap 5 km to a road')

    rows(pg).nth(1).locator('.ropt__pick').click(); settle(pg, 200)
    check(rows(pg).nth(1).locator('.ropt__pick').get_attribute('aria-pressed') == 'true' and pg.locator('.ropt__use').count() == 1, 'tapping another row moves the selection')
    before = len(ors.log)
    rows(pg).nth(1).locator('.ropt__use').click()
    pg.wait_for_function("document.querySelector('.sheet') === null", timeout=15000)
    saved = json.loads(via_saved(pg))
    check(isinstance(saved, list) and 1 <= len(saved) <= 3, 'what is saved is 1-3 stops: %s' % saved)
    check(any(len(r['coordinates']) == 2 + len(saved) for r in ors.log[before:]), 'one request recomputed the route through exactly those stops (the check before saving)')
    d = json.loads(pg.evaluate("JSON.stringify(window.__tree.rooms[window.__roomId].destination)"))
    check(d.get('updatedBy') == 'u1abc', 'saved together with updatedBy (what the database rules need)')
    settle(pg, 800)
    check(not (set(strokes(pg)) & set(PALETTE)), 'the sheet closed and the candidate lines are gone')
    check(not pg.errs, 'no page errors: %s' % pg.errs); pg.ctx.close()

    # ---- 2: toll is never offered
    ors = Ors(); ors.toll = lambda body: body.get('preference') == 'shortest'; pg = open_page(b, ors)
    open_options(pg); wait_rows(pg, 2); settle(pg, 1500)
    labels = [rows(pg).nth(i).locator('.ropt__label').inner_text() for i in range(rows(pg).count())]
    check('Terpendek' not in labels and 'Alternatif' not in labels, 'a tolled answer never becomes a row: %s' % labels); pg.ctx.close()

    # ---- 3: the recomputation turns out tolled: refused, nothing saved
    ors = Ors(); pg = open_page(b, ors); open_options(pg); wait_rows(pg, 3); settle(pg, 1500)
    ors.toll = lambda body: len(body['coordinates']) > 2
    n_before = rows(pg).count(); rows(pg).nth(n_before - 1).locator('.ropt__pick').click()
    rows(pg).nth(n_before - 1).locator('.ropt__use').click()
    try: pg.wait_for_function("document.body.innerText.toLowerCase().includes('kena tol')", timeout=5000); told = True
    except Exception: told = False
    settle(pg, 400)
    check(rows(pg).count() == n_before - 1, 'a route that is tolled on recomputation is removed from the list')
    check(via_saved(pg) in ('null', 'None'), 'and nothing was saved: %s' % via_saved(pg))
    check(told, 'the owner is told it was tolled')
    check(pg.locator('.sheet').count() == 1, 'the sheet stays open for another choice'); pg.ctx.close()

    # ---- 4: close = abort + clean map
    ors = Ors(); pg = open_page(b, ors); open_options(pg); wait_rows(pg, 1)
    pg.locator('.sheet .btn--cancel').click(); pg.wait_for_function("document.querySelectorAll('.sheet').length === 0", timeout=3000); settle(pg, 400)
    n_req = len(ors.log); settle(pg, 1500)
    check(len(ors.log) == n_req, 'closing the sheet stops the search (no more requests)')
    check(not (set(strokes(pg)) & set(PALETTE)), 'and the candidate lines leave the map')
    check(via_saved(pg) in ('null', 'None'), 'nothing is saved by just closing'); pg.ctx.close()

    # ---- 5: the destination disappears while the sheet is open
    ors = Ors(); pg = open_page(b, ors); open_options(pg); wait_rows(pg, 2)
    pg.evaluate("""async () => { const R = await import('/js/rooms.js'); await R.clearDestination(window.__roomId); }""")
    pg.wait_for_function("document.querySelectorAll('.sheet').length === 0", timeout=8000); settle(pg, 400)
    check(not (set(strokes(pg)) & set(PALETTE)), 'destination cleared: the sheet closes and the lines are removed')
    menu_row(pg); check(not pg.locator('.mi', has_text='Pilih rute').is_visible(), 'and with no destination the menu row is hidden'); pg.ctx.close()

    # ---- 6: only one road
    ors = Ors(); ors.same = True; pg = open_page(b, ors); open_options(pg); wait_rows(pg, 1); settle(pg, 2500)
    check(rows(pg).count() == 1 and 'satu jalur' in pg.locator('.ropt__status').inner_text(), 'one distinct road: one row and "hanya ada satu jalur"'); pg.ctx.close()

    # ---- 7: a router that cannot avoid toll (the demo) and answers with toll only
    ors = Ors(); pg = open_page(b, ors, router='osrm', osrm_toll=True); open_options(pg); settle(pg, 5000)
    check(rows(pg).count() == 0 and 'lewat tol' in pg.locator('.ropt__status').inner_text(), 'every answer tolled: no row at all, and the message says so'); pg.ctx.close()

    # ---- 8: the search origin is frozen, "Pakai" starts from where the rider is now
    ors = Ors(); pg = open_page(b, ors); n0 = len(ors.log); open_options(pg); wait_rows(pg, 2); settle(pg, 1000)
    first_origin = ors.log[n0]['coordinates'][0]
    for k in range(1, 8):                                    # ~45 m a second: a rider, not a teleport (the app filters those)
        pg.ctx.set_geolocation({'latitude': START[0] + 0.0004 * k, 'longitude': START[1], 'accuracy': 8}); settle(pg, 1000)
    rows(pg).nth(1).locator('.ropt__pick').click(); rows(pg).nth(1).locator('.ropt__use').click()
    pg.wait_for_function("document.querySelectorAll('.sheet').length === 0", timeout=15000)
    verify_origin = [r for r in ors.log if len(r['coordinates']) > 2][-1]['coordinates'][0]
    check(abs(first_origin[0] - START[1]) < 1e-3 and abs(first_origin[1] - START[0]) < 1e-3, 'the search started from where the rider was when it began')
    check(verify_origin[1] - START[0] > 0.0015 and abs(verify_origin[1] - (START[0] + 0.0028)) < 0.0012, 'while "Pakai rute ini" is recomputed from the rider\'s position NOW (~300 m on): %s' % verify_origin); pg.ctx.close()

    # ---- 9: hindari bagian ini
    ors = Ors(); pg = open_page(b, ors); open_options(pg); wait_rows(pg, 2); settle(pg, 1800)
    n_before = rows(pg).count()
    pg.locator('.ropt__avoid-start').click()
    pg.wait_for_function("document.querySelectorAll('.sheet').length === 0", timeout=3000)
    check('Tap garis rute' in pg.locator('.banner--info').first.inner_text(), 'the sheet closes and a banner asks the owner to tap the route')
    tap_on_route(pg, MID)
    pg.locator('.sheet').wait_for(timeout=5000)
    check(pg.locator('.ropt__sizes').count() == 1 and pg.locator('.ropt__row').count() == n_before, 'the sheet is back with its rows and the size controls')
    check(pg.evaluate(CIRCLE), 'a dashed circle shows where the route will avoid')
    check(pg.locator('.ropt__size').nth(1).get_attribute('aria-pressed') == 'true', 'Sedang (1,5 km) is the default size')
    pg.locator('.ropt__size').nth(0).click(); settle(pg, 200)
    radius_after = pg.evaluate("(() => { let r = null; window.__lmap.eachLayer((l) => { if (l.getRadius && l.options.dashArray === '6 6') r = l.getRadius(); }); return r; })()")
    check(radius_after is not None and abs(radius_after - 500) < 1, 'picking Kecil shrinks the circle to 500 m: %s' % radius_after)
    pg.locator('.ropt__avoid-search').click(); settle(pg, 2500)
    poly_reqs = [r for r in ors.log if (r.get('options') or {}).get('avoid_polygons')]
    check(len(poly_reqs) == 1 and len(poly_reqs[0]['options']['avoid_polygons']['coordinates'][0]) == 25, 'one request carries the area as a closed 24-sided polygon')
    ring = poly_reqs[0]['options']['avoid_polygons']['coordinates'][0]; cx = sum(q[0] for q in ring[:-1]) / 24; cy = sum(q[1] for q in ring[:-1]) / 24
    check(abs(hav([cx, cy], ring[0]) - 500) < 15 and hav([cx, cy], [MID[1], MID[0]]) < 80000, 'its radius is 500 m and it sits on the route')
    check(rows(pg).count() == n_before + 1 and rows(pg).nth(n_before).locator('.ropt__label').inner_text().startswith('Hindari: '), 'a new "Hindari: …" candidate joins the list')
    check(pg.locator('.ropt__sizes').count() == 0, 'the size controls go away after the search')
    check(not pg.evaluate(CIRCLE), 'and so does the circle'); pg.ctx.close()

    # ---- 10: an area that covers the start is refused without asking the router
    ors = Ors(); pg = open_page(b, ors); open_options(pg); wait_rows(pg, 2); settle(pg, 1500)
    pg.locator('.ropt__avoid-start').click(); pg.wait_for_function("document.querySelectorAll('.sheet').length === 0", timeout=3000)
    near = (START[0] + (DEST[0] - START[0]) * 0.0033, START[1] + (DEST[1] - START[1]) * 0.0033)      # ~1.1 km along the route, next to the rider marker
    pg.evaluate("(c) => window.__lmap.setView(c, 13, { animate: false })", list(START)); settle(pg, 500)
    tap_on_route(pg, near, widen=False); pg.locator('.sheet').wait_for(timeout=5000)
    n = len(ors.log); pg.locator('.ropt__size').nth(2).click(); pg.locator('.ropt__avoid-search').click(); settle(pg, 1000)
    check('menutupi' in pg.locator('.ropt__status').inner_text() and len(ors.log) == n, 'a circle over the start: "menutupi titik awal", and no request was made'); pg.ctx.close()

    # ---- 11: the router refuses a big area: one step smaller, once
    ors = Ors(); pg = open_page(b, ors); open_options(pg); wait_rows(pg, 2); settle(pg, 1500)
    def refuse(body):
        poly = (body.get('options') or {}).get('avoid_polygons')
        if not poly: return None
        ring = poly['coordinates'][0]; cx = sum(q[0] for q in ring[:-1]) / 24; cy = sum(q[1] for q in ring[:-1]) / 24
        return 400 if hav([cx, cy], ring[0]) > 1000 else None
    ors.status = refuse
    pg.locator('.ropt__avoid-start').click(); pg.wait_for_function("document.querySelectorAll('.sheet').length === 0", timeout=3000)
    tap_on_route(pg, MID); pg.locator('.sheet').wait_for(timeout=5000)
    nb = rows(pg).count(); pg.locator('.ropt__avoid-search').click(); settle(pg, 3500)
    polys = [r for r in ors.log if (r.get('options') or {}).get('avoid_polygons')]
    check(len(polys) == 2, 'the refused 1,5 km area was retried once, smaller: %d polygon requests' % len(polys))
    check(rows(pg).count() == nb + 1, 'and the smaller area gave a new candidate'); pg.ctx.close()
    b.close()
print(f'\n{"FAILED" if fails else "ALL OK"}: {len(fails)} failing'); sys.exit(1 if fails else 0)
