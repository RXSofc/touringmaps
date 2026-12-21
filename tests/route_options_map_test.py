"""Candidate route lines and the "hindari bagian ini" circle on the map. 2D with the real vendored Leaflet, 3D with the same fake
MapLibre as the other 3D tests. Needs the http server on :8099 (python3 tests/run_browser_tests.py starts it)."""
import sys
from playwright.sync_api import sync_playwright

src3d = open('tests/map3d_test.py').read()
FAKE = src3d.split('JS = r"""\nasync () => {', 1)[1].split("const { TouringMap3D } = await import('/js/map3d.js');", 1)[0]
OLD = "this.src={route:new Src(),route2:new Src(),accuracy:new Src()}"
assert OLD in FAKE, 'fake MapLibre changed: update this test'
FAKE = FAKE.replace(OLD, "this.src={route:new Src(),route2:new Src(),tollspans:new Src(),candidates:new Src(),avoidarea:new Src(),accuracy:new Src()}")

COMMON = r"""
  const COLORS = ['#1F6FEB', '#D98E04', '#0E9F8E', '#7A3FC9'];
  const route = (k) => Array.from({ length: 40 }, (_, i) => [-6.9 - i * 0.002, 107.6 + i * 0.002 + k * 0.01]);
  const list = [0, 1, 2, 3].map((k) => ({ id: 'c' + (k + 1), coords: route(k), color: COLORS[k] }));
"""

JS_2D = r"""
async () => {""" + COMMON + r"""
  const fails = []; const ok = (c, m) => { if (!c) fails.push(m); };
  const { TouringMap } = await import('/js/map.js');
  const m = new TouringMap(document.getElementById('m'), {});
  m.setRoute(route(0));
  m.setCandidateRoutes(list, 'c2');
  const L2 = m.candidateLayer.getLayers();
  const lines = L2.filter((l) => l.options.role === 'line'), casings = L2.filter((l) => l.options.role === 'casing');
  ok(lines.length === 4 && lines.map((l) => l.options.color).sort().join() === [...COLORS].sort().join(), 'four lines in the four colours, got ' + lines.map((l) => l.options.color));
  ok(lines[lines.length - 1].options.candidateId === 'c2', 'the selected line is drawn last, on top of the others');
  ok(casings.length === 1 && casings[0].options.candidateId === 'c2' && casings[0].options.color === '#FFFFFF', 'only the selected route has a white casing');
  const sel = lines.find((l) => l.options.candidateId === 'c2'), other = lines.find((l) => l.options.candidateId === 'c1');
  ok(sel.options.weight > other.options.weight, 'the selected line is thicker (' + sel.options.weight + ' vs ' + other.options.weight + ')');
  const strokes = [...document.querySelectorAll('#m .leaflet-overlay-pane path')].map((p) => (p.getAttribute('stroke') || '').toUpperCase());
  ok(COLORS.every((c) => strokes.includes(c)), 'all four colours are really drawn in the page, strokes: ' + [...new Set(strokes)]);
  ok(L2.every((l) => l.options.interactive === false), 'they never swallow taps meant for the map');
  m.setCandidateRoutes(list, null); ok(m.candidateLayer.getLayers().filter((l) => l.options.role === 'casing').length === 0, 'no selection, no casing');
  m.setCandidateRoutes(list, 'nope'); ok(m.candidateLayer.getLayers().filter((l) => l.options.role === 'casing').length === 0, 'an unknown selection id does nothing');
  m.setCandidateRoutes([...list, { id: 'bad1', coords: [[0, 0]], color: '#111111' }, { id: 'bad2', coords: route(1) }, null, { coords: route(2), color: '#222222' }], 'c1');
  ok(m.candidateLayer.getLayers().filter((l) => l.options.role === 'line').length === 4, 'malformed entries (1 point, no colour, null, no id) are ignored');
  m.setCandidateRoutes([], null); ok(m.candidateLayer.getLayers().length === 0, 'an empty list removes them all');
  m.setCandidateRoutes(list, 'c1'); m.setCandidateRoutes(null, null); ok(m.candidateLayer.getLayers().length === 0, 'null removes them too');
  m.setCandidateRoutes(list, 'c1'); m.setCandidateRoutes(list.slice(0, 2), 'c1'); ok(m.candidateLayer.getLayers().filter((l) => l.options.role === 'line').length === 2, 'a new list replaces the old one');

  m.setAvoidArea({ center: { latitude: -6.95, longitude: 107.65 }, radiusM: 1500 });
  const circles = m.avoidLayer.getLayers(); ok(circles.length === 1 && Math.abs(circles[0].getRadius() - 1500) < 1 && !!circles[0].options.dashArray, 'a dashed circle of the chosen radius');
  ok(document.querySelectorAll('#m .leaflet-overlay-pane path').length > 0 && circles[0].options.interactive === false, 'drawn, and not interactive');
  m.setAvoidArea({ center: { latitude: -6.95, longitude: 107.65 }, radiusM: 500 }); ok(m.avoidLayer.getLayers().length === 1 && Math.abs(m.avoidLayer.getLayers()[0].getRadius() - 500) < 1, 'a new area replaces the old circle');
  m.setAvoidArea(null); ok(m.avoidLayer.getLayers().length === 0, 'null clears the circle');
  m.setAvoidArea({ center: { latitude: NaN, longitude: 1 }, radiusM: 500 }); ok(m.avoidLayer.getLayers().length === 0, 'an area without a valid centre is ignored');
  m.setCandidateRoutes(list, 'c1'); m.setAvoidArea({ center: { latitude: -6.95, longitude: 107.65 }, radiusM: 1500 }); m.destroy(); ok(true, 'destroy with both on does not throw');
  return fails;
}
"""

JS_3D = r"""
async () => {
""" + FAKE + COMMON + r"""
  const { TouringMap3D } = await import('/js/map3d.js');
  const { buildStyle } = await import('/js/map-style.js');
  const fails = []; const ok = (c, m) => { if (!c) fails.push(m); };
  const st = buildStyle(); const ids = st.layers.map((l) => l.id); const at = (id) => ids.indexOf(id);
  ok(!!st.sources.candidates && !!st.sources.avoidarea, 'the style has the candidates and avoidarea sources');
  ok(at('cand-casing') > at('route-line') && at('cand-casing') > at('toll-line') && at('cand-line') > at('cand-casing'), 'candidate lines are drawn ABOVE the route, casing under the colour');
  ok(at('avoid-fill') > -1 && at('avoid-fill') < at('cand-casing') && at('avoid-line') < at('cand-casing'), 'the avoid area sits under the candidate lines');
  const lineLayer = st.layers.find((l) => l.id === 'cand-line');
  ok(JSON.stringify(lineLayer.paint['line-color']) === JSON.stringify(['get', 'color']), 'each line takes its colour from the feature');
  ok(new Set(ids).size === ids.length && st.layers.every((l) => l.type === 'background' || st.sources[l.source]), 'the style stays consistent');

  const m = new TouringMap3D(document.getElementById('m'), {});
  m.setCandidateRoutes(list, 'c2');                               // before the style has loaded
  m.setAvoidArea({ center: { latitude: -6.95, longitude: 107.65 }, radiusM: 1500 });
  await new Promise((r) => setTimeout(r, 30));
  let fc = inst.src.candidates.d;
  ok(fc && fc.features.length === 4, 'applied on load: one feature per route, got ' + (fc && fc.features.length));
  ok(fc.features.map((f) => f.properties.color).join() === COLORS.join() && fc.features.map((f) => f.properties.id).join() === 'c1,c2,c3,c4', 'with its colour and id');
  ok(fc.features.map((f) => f.properties.selected).join() === 'false,true,false,false', 'only the selected one is marked selected');
  ok(JSON.stringify(fc.features[0].geometry.coordinates[0]) === JSON.stringify([107.6, -6.9]), 'coordinates are [lng,lat]');
  const av = inst.src.avoidarea.d; ok(av.features.length === 1 && av.features[0].geometry.type === 'Polygon' && av.features[0].geometry.coordinates[0].length === 25, 'the avoid area is one closed 24-sided polygon');
  const ring = av.features[0].geometry.coordinates[0]; ok(JSON.stringify(ring[0]) === JSON.stringify(ring[24]), 'closed ring');

  m.setCandidateRoutes(list, 'c4'); fc = inst.src.candidates.d; ok(fc.features.map((f) => f.properties.selected).join() === 'false,false,false,true', 'changing the selection updates the marks');
  m.setCandidateRoutes([...list, { id: 'bad', coords: [[0, 0]], color: '#111111' }, { id: 'bad2', coords: route(1) }, null], 'c1'); ok(inst.src.candidates.d.features.length === 4, 'malformed entries are ignored');
  m.setCandidateRoutes([], null); ok(inst.src.candidates.d.features.length === 0, 'an empty list clears the source');
  m.setCandidateRoutes(list, 'c1'); m.setCandidateRoutes(null, null); ok(inst.src.candidates.d.features.length === 0, 'null clears too');
  m.setAvoidArea(null); ok(inst.src.avoidarea.d.features.length === 0, 'the avoid area clears');
  m.setAvoidArea({ center: { latitude: NaN, longitude: 1 }, radiusM: 500 }); ok(inst.src.avoidarea.d.features.length === 0, 'an invalid area is ignored');
  m.setCandidateRoutes(list, 'c1'); m.destroy(); ok(true, 'destroy does not throw');
  return fails;
}
"""

fails = []
def check(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)

with sync_playwright() as p:
    b = p.chromium.launch()
    for name, js, leaflet in (('2D (real Leaflet)', JS_2D, True), ('3D (fake MapLibre)', JS_3D, False)):
        pg = b.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto('http://localhost:8099/tests/map3d-fake.html')
        if leaflet:
            pg.add_style_tag(url='/vendor/leaflet/leaflet.css'); pg.add_script_tag(url='/vendor/leaflet/leaflet.js')
        try:
            got = pg.evaluate(js)
        except Exception as e:
            got = ['evaluate failed: ' + str(e)[:300]]
        for f in got: check(False, f'{name}: {f}')
        check(not errs, f'{name}: no page errors {errs}')
        if not got and not errs: print(f'PASS {name}: all checks')
    b.close()
print(f'\n{"FAILED" if fails else "ALL OK"}: {len(fails)} failing'); sys.exit(1 if fails else 0)
