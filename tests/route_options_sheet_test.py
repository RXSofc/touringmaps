"""The "Pilih rute" sheet on its own (real ui.js, real CSS): rows one by one, selection, actions, status messages, similarity,
the avoid-area controls, and a clean layout on 320 / 360 / 412 px phones. Screenshots go to /tmp/ropt-<width>.png.
Needs the http server on :8099 (python3 tests/run_browser_tests.py starts it)."""
import sys
from playwright.sync_api import sync_playwright

CSS = ['tokens', 'base', 'components', 'layout', 'responsive']
OPEN = """async () => {
  const { openRouteOptionsSheet } = await import('/js/views/routeOptionsSheet.js');
  window.__ev = [];
  window.__sheet = openRouteOptionsSheet({
    mapsLink: (c) => 'https://www.google.com/maps/dir/?api=1&destination=' + c.id,
    onSelect: (id) => __ev.push(['select', id]), onChoose: (id) => __ev.push(['choose', id]),
    onAvoidStart: () => __ev.push(['avoidStart']), onAvoidSize: (i) => __ev.push(['avoidSize', i]), onAvoidSearch: () => __ev.push(['avoidSearch']), onAvoidCancel: () => __ev.push(['avoidCancel']),
    onRetry: () => __ev.push(['retry']), onClose: (r) => __ev.push(['close', r ?? null])
  });
}"""
CANDS = [
    {'id': 'c1', 'label': 'Utama', 'distanceMeters': 26000, 'durationSeconds': 1380, 'turns': 4, 'color': '#1F6FEB'},
    {'id': 'c2', 'label': 'Terpendek', 'distanceMeters': 24500, 'durationSeconds': 1500, 'turns': 9, 'color': '#D98E04'},
    {'id': 'c3', 'label': 'Via Jalan Raya Padalarang-Cimahi-Bandung Selatan', 'distanceMeters': 31000, 'durationSeconds': 1900, 'turns': 12, 'color': '#0E9F8E'},
    {'id': 'c4', 'label': 'Hindari: Jalan Kolonel Masturi', 'distanceMeters': 29000, 'durationSeconds': 1800, 'turns': 7, 'color': '#7A3FC9'},
]
fails = []
def check(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)

def page(b, w=360, h=740):
    pg = b.new_page(viewport={'width': w, 'height': h}); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://localhost:8099/tests/map3d-fake.html')
    for c in CSS: pg.add_style_tag(url=f'/css/{c}.css')
    pg.errs = errs
    return pg
ev = lambda pg: pg.evaluate('window.__ev')

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = page(b); pg.evaluate(OPEN)
    sheet = pg.locator('.sheet'); sheet.wait_for(timeout=5000)
    check('pilih rute' in sheet.inner_text().lower(), 'the sheet opens with the title "Pilih rute"')
    check(pg.locator('.ropt__row').count() == 0, 'no rows before any candidate arrives')

    # rows one by one
    pg.evaluate("__sheet.setStatus('loading')")
    for i, c in enumerate(CANDS):
        pg.evaluate('(c) => __sheet.addCandidate(c)', c); pg.evaluate('([a, b]) => __sheet.setProgress(a, b)', [i + 1, 4])
        check(pg.locator('.ropt__row').count() == i + 1, f'row {i + 1} appeared ({i + 1} rows)')
    check('Mencari rute' in pg.locator('.ropt__status').inner_text() and '4 dari 4' in pg.locator('.ropt__status').inner_text(), 'progress text "Mencari rute… 4 dari 4"')
    pg.evaluate("__sheet.setStatus('ready')"); check(not pg.locator('.ropt__status').is_visible(), 'status disappears when ready')

    rows = pg.locator('.ropt__row')
    r0 = rows.nth(0).inner_text()
    check('Utama' in r0 and '26 km' in r0 and '23 min' in r0 and '4 belokan' in r0, 'row 1 shows label, distance, ETA and turns: %r' % r0.replace('\n', ' | '))
    sw = pg.evaluate("[...document.querySelectorAll('.ropt__swatch')].map((e) => getComputedStyle(e).backgroundColor)")
    check(sw == ['rgb(31, 111, 235)', 'rgb(217, 142, 4)', 'rgb(14, 159, 142)', 'rgb(122, 63, 201)'], 'every swatch has the colour of its map line: %s' % sw)
    check(pg.locator('.ropt__use').count() == 0 and pg.locator('.ropt__google').count() == 0, 'nothing is selected yet: no "Pakai rute ini" anywhere')

    # selection
    rows.nth(1).locator('.ropt__pick').click()
    check(ev(pg) == [['select', 'c2']], 'tapping a row calls onSelect with its id: %s' % ev(pg))
    check(rows.nth(1).locator('.ropt__pick').get_attribute('aria-pressed') == 'true' and rows.nth(0).locator('.ropt__pick').get_attribute('aria-pressed') == 'false', 'and marks only that row')
    check(pg.locator('.ropt__use').count() == 1 and rows.nth(1).locator('.ropt__use').count() == 1, 'only the selected row offers "Pakai rute ini"')
    g = rows.nth(1).locator('.ropt__google')
    check(g.get_attribute('href').endswith('destination=c2') and g.get_attribute('target') == '_blank' and 'noopener' in g.get_attribute('rel'), '"Cek di Google" opens the Maps link in a new tab, safely')
    rows.nth(1).locator('.ropt__use').click(); check(ev(pg)[-1] == ['choose', 'c2'], 'Pakai rute ini calls onChoose with the id')
    rows.nth(2).locator('.ropt__pick').click(); check(pg.locator('.ropt__use').count() == 1 and rows.nth(2).locator('.ropt__use').count() == 1, 'selecting another row moves the action')
    pg.evaluate("__sheet.select('c1')"); check(rows.nth(0).locator('.ropt__pick').get_attribute('aria-pressed') == 'true' and ev(pg)[-1] != ['select', 'c1'], 'select(id) from code only marks the row, it does not call onSelect')

    # similarity
    pg.evaluate("__sheet.setSimilarity('c1', 0.92)"); pg.evaluate("__sheet.setSimilarity('c2', 0.55)")
    check('Kemiripan 92%' in rows.nth(0).inner_text() and 'beda' not in rows.nth(0).inner_text(), 'similarity 92% is shown plainly')
    check('Kemiripan 55%' in rows.nth(1).inner_text() and 'beda' in rows.nth(1).inner_text(), 'below 70% the owner is warned that the road can differ')

    # statuses
    for kind, snippet in [('empty', 'Tidak ada jalur lain bebas tol'), ('only-one', 'Hanya ada satu jalur'), ('all-toll', 'lewat tol'), ('area-covers-endpoint', 'menutupi titik awal atau tujuan'), ('polygon-rejected', 'menolak area'), ('error', 'tidak bisa dihubungi')]:
        pg.evaluate('(k) => __sheet.setStatus(k)', kind); t = pg.locator('.ropt__status')
        check(t.is_visible() and snippet in t.inner_text(), f'status {kind}: "{snippet}"')
    check(pg.locator('.ropt__status button', has_text='Coba lagi').count() == 1, 'the error status offers "Coba lagi"')
    pg.locator('.ropt__status button', has_text='Coba lagi').click(); check(ev(pg)[-1] == ['retry'], 'and it calls onRetry')
    pg.evaluate("__sheet.setStatus('area-covers-endpoint')"); check(pg.locator('.ropt__status button').count() == 0 and pg.locator('.ropt__row').count() == 4, 'other statuses have no retry button, and the rows stay')
    pg.evaluate("__sheet.setStatus('ready')")

    # checking + removing a candidate
    pg.evaluate("__sheet.setStatus('checking')"); check('Memeriksa' in pg.locator('.ropt__status').inner_text() and 'tol' in pg.locator('.ropt__status').inner_text().lower(), 'status checking: "Memeriksa rute (tol dicek ulang)…"')
    pg.evaluate("__sheet.setStatus('ready')")
    pg.evaluate("__sheet.select('c4')"); pg.evaluate("__sheet.removeCandidate('c4')")
    check(pg.locator('.ropt__row').count() == 3 and pg.locator('.ropt__use').count() == 0, 'removeCandidate drops the row, and with it the selection and its actions')
    pg.evaluate("__sheet.removeCandidate('nope')"); check(pg.locator('.ropt__row').count() == 3, 'removing an unknown id does nothing')
    pg.evaluate('(c) => __sheet.addCandidate(c)', CANDS[3])

    # avoid controls
    check(pg.locator('.ropt__avoid-start').count() == 1 and pg.locator('.ropt__sizes').count() == 0, 'idle: one "Hindari bagian ini" button, no size controls')
    pg.locator('.ropt__avoid-start').click(); check(ev(pg)[-1] == ['avoidStart'], 'the button calls onAvoidStart')
    pg.evaluate('__sheet.setAvoidControls(true, 1)')
    sizes = pg.locator('.ropt__size'); check(sizes.count() == 3 and [sizes.nth(i).inner_text().split('\n')[0].lower() for i in range(3)] == ['kecil', 'sedang', 'besar'], 'size control: Kecil / Sedang / Besar')
    check(sizes.nth(1).get_attribute('aria-pressed') == 'true' and sizes.nth(0).get_attribute('aria-pressed') == 'false', 'the current size is marked')
    sizes.nth(2).click(); check(ev(pg)[-1] == ['avoidSize', 2], 'choosing a size calls onAvoidSize(index)')
    pg.locator('.ropt__avoid-search').click(); check(ev(pg)[-1] == ['avoidSearch'], '"Cari jalan lain" calls onAvoidSearch')
    pg.locator('.ropt__avoid-cancel').click(); check(ev(pg)[-1] == ['avoidCancel'], '"Batal" calls onAvoidCancel')
    pg.evaluate('__sheet.setAvoidControls(false, 1)'); check(pg.locator('.ropt__sizes').count() == 0 and pg.locator('.ropt__avoid-start').count() == 1, 'hiding the controls brings the plain button back')

    # close
    pg.evaluate("__sheet.close('avoid')"); check(not pg.locator('.sheet').count() and ev(pg)[-1] == ['close', 'avoid'], 'close(reason) removes the sheet and passes the reason on')
    n = len(ev(pg)); pg.evaluate("__sheet.close()"); check(len(ev(pg)) == n, 'closing twice does nothing')
    check(not pg.errs, 'no page errors: %s' % pg.errs)

    # reopening with state
    pg.evaluate("""async () => { const { openRouteOptionsSheet } = await import('/js/views/routeOptionsSheet.js'); window.__ev = [];
      window.__sheet2 = openRouteOptionsSheet({ candidates: %s, selectedId: 'c3', avoid: { visible: true, sizeIndex: 2 }, mapsLink: (c) => '#' + c.id }); }""" % str(CANDS).replace('True', 'true'))
    check(pg.locator('.ropt__row').count() == 4 and pg.locator('.ropt__row').nth(2).locator('.ropt__pick').get_attribute('aria-pressed') == 'true', 'reopened with candidates and the selection restored')
    check(pg.locator('.ropt__size').nth(2).get_attribute('aria-pressed') == 'true', 'and the avoid controls in the size step')
    pg.close()

    # layout on phones
    for (w, h) in [(320, 640), (360, 740), (412, 800)]:
        pg = page(b, w, h); pg.evaluate(OPEN)
        for c in CANDS + [{**CANDS[0], 'id': 'c5', 'label': 'Rute dengan nama jalan yang sangat sangat panjang sekali supaya kelihatan apakah teks membungkus dengan baik'}]: pg.evaluate('(c) => __sheet.addCandidate(c)', c)
        pg.evaluate("__sheet.select('c3')"); pg.evaluate("__sheet.setSimilarity('c3', 0.5)"); pg.evaluate("__sheet.setStatus('error')"); pg.evaluate('__sheet.setAvoidControls(true, 1)')
        pg.wait_for_timeout(200)
        m = pg.evaluate("""() => { const s = document.querySelector('.sheet'); const sb = s.querySelector('.sheet__body'); const tiny = [...s.querySelectorAll('.ropt button, .ropt a')].filter((e) => e.getBoundingClientRect().height < 43.5 || e.getBoundingClientRect().width < 43.5).map((e) => e.className + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height));
          const off = [...s.querySelectorAll('.ropt *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1).map((e) => e.className);
          const redish = [...s.querySelectorAll('.ropt__row, .ropt__row *')].filter((e) => { const cs = getComputedStyle(e); return [cs.color, cs.backgroundColor, cs.borderTopColor].some((c) => { const m = c.match(/rgba?\\((\\d+), (\\d+), (\\d+)(?:, ([\\d.]+))?\\)/); return m && (m[4] === undefined || +m[4] > 0.3) && +m[1] > 180 && +m[2] < 110 && +m[3] < 110; }); }).map((e) => e.className);
          return { sheetOverflowX: s.scrollWidth > s.clientWidth + 1, bodyOverflowX: sb.scrollWidth > sb.clientWidth + 1, sheetRight: s.getBoundingClientRect().right, vw: innerWidth, tiny, off, redish }; }""")
        check(not m['sheetOverflowX'] and not m['bodyOverflowX'] and m['sheetRight'] <= m['vw'] + 1, f'{w}px: nothing overflows horizontally')
        check(not m['tiny'], f'{w}px: every control is at least 44 px: %s' % m['tiny'])
        check(not m['off'], f'{w}px: nothing sticks out of the screen: %s' % m['off'])
        check(not m['redish'], f'{w}px: no row uses red (red means toll): %s' % m['redish'])
        pg.screenshot(path=f'/tmp/ropt-{w}.png'); pg.close()
    b.close()
print(f'\n{"FAILED" if fails else "ALL OK"}: {len(fails)} failing'); sys.exit(1 if fails else 0)
