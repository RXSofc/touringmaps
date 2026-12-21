# Pilih rute (Tahap 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owner room melihat sampai 4 pilihan rute bebas tol, bisa menunjuk bagian rute yang dihindari, memilih satu, dan semua rider mengikutinya lewat titik lewat yang sudah ada.

**Architecture:** Algoritma geometri dan pencarian kandidat dibuat sebagai modul murni (`js/geoalg.js`, `js/routeoptions.js`) tanpa DOM, memanggil `fetchRoute` yang diperluas (`preference`, `avoidPolygons`, `radiuses`). UI berupa sheet bawah (`routeOptionsSheet.js`) plus lapisan garis kandidat di peta 2D dan 3D. Hasil dipilih disimpan lewat `saveVia` yang sudah ada; tidak ada skema Firebase baru.

**Tech Stack:** JS modul tanpa build, Leaflet dan MapLibre, Cloudflare Worker (ORS), Node (tes murni) dan Playwright (tes browser).

**Spec:** `docs/superpowers/specs/2026-11-13-pilih-rute-design.md`

## Global Constraints

- Maks **4** kandidat, maks **8** request per pencarian, dijeda `minIntervalMs` provider, bisa dibatalkan (AbortSignal), hasil di-cache per (asal dibulatkan, tujuan, titik lewat, strategi).
- Duplikat: sampel tiap **200 m**, **>= 80%** sampel masing-masing dalam **100 m** dari rute lain (dua arah, ambil terkecil). Terlalu aneh: durasi > **1,6x** tercepat atau jarak > **1,5x** terpendek.
- Titik samping di **35%, 50%, 65%** panjang rute, kiri dan kanan, `jarak = clamp(12% panjang rute, 1,5 km, 25 km)`. Rute jauh > **150 km**, pendek < **30 km**.
- "Hindari bagian ini": radius **0,5 / 1,5 / 4 km**, lingkaran **24** sisi (`avoid_polygons`).
- Titik lewat **maksimal 3**, serakan minimal **5 km**; kemiripan < **70%** menampilkan peringatan; koordinat ke Worker 2-5.
- Worker whitelist: `preference` (fastest, shortest, recommended), satu Polygon 4-40 titik dengan luas dibatasi, `radiuses` -1 sampai 5000. Selebihnya ditolak.
- **Tol tidak pernah tampil atau tersimpan** (spec 4.5, enam aturan). Tanpa tombol pintasan. AI tidak terlibat.
- Warna garis kandidat **bukan merah**. Tap target >= **44 px**. Tata letak diuji di **320, 360, 412 px**. Teks UI bahasa Indonesia.
- Izin sama dengan "Atur jalur": `canEditDestination()`. Tidak ada skema atau rules Firebase baru.
- Jangan menimpa `js/local-config.js`, `js/splash.js`, `js/ui.js` (milik pengguna).

## Review Focus

1. **Hanya satu jalur ada** (jalan tunggal, trip pendek): tampilkan satu rute dan katakan "hanya ada satu jalur", bukan layar kosong. (Task 4, 7)
2. **Area hindari menutupi titik awal atau tujuan:** tolak sebelum request dengan pesan jelas. (Task 4)
3. **Posisi rider bergeser saat sheet terbuka:** asal dibekukan di awal pencarian; "Pakai rute ini" menghitung ulang dari posisi sekarang. (Task 7)
4. **Tujuan diganti atau dihapus saat sheet terbuka:** sheet menutup dan kandidat dibuang. (Task 7)
5. **Router jatuh ke demo yang tidak bisa menghindari tol (semua kandidat bertol):** katakan "tidak ada jalur bebas tol" dan arahkan ke pemasangan router, jangan tampilkan yang bertol. (Task 4, 7)

---

### Task 1: Primitif geometri

**Files:**
- Create: `js/geoalg.js`
- Test: `tests/geoalg-test.mjs`

**Interfaces:**
- Produces (semua titik `{latitude, longitude}`, garis `[lat, lng][]`):
  `offsetPoint(from, bearingDeg, distanceM) -> point`;
  `pathLengthM(coords) -> number`;
  `pointAtFraction(coords, fraction) -> {latitude, longitude, bearing}` (bearing arah rute di titik itu);
  `samplePath(coords, stepM) -> point[]` (termasuk titik awal dan akhir);
  `circlePolygon(center, radiusM, sides = 24) -> [lng, lat][]` (ring tertutup, titik pertama = terakhir);
  `polygonAreaKm2(ring) -> number`;
  `routeSimilarity(a, b, { stepM = 200, withinM = 100 } = {}) -> number` (0..1, min dua arah);
  `isDuplicate(a, b, threshold = 0.8) -> boolean`.

- [ ] **Step 1: Tulis tes yang gagal.** Nama: `offsetPoint north 1000 m moves ~0.009 deg lat`, `pointAtFraction 0.5 of a straight line is its midpoint with the line's bearing`, `samplePath every 200 m includes both ends`, `circlePolygon has 25 closed points and radius within 1% of 1500 m`, `polygonAreaKm2 of a 1.5 km circle is ~7.07 km2 (+-3%)`, `routeSimilarity identical = 1, disjoint = 0, shared half = ~0.5`, `isDuplicate true at 0.85 shared, false at 0.7`.
- [ ] **Step 2: Jalankan `node tests/geoalg-test.mjs`.** Expected: gagal (modul belum ada).
- [ ] **Step 3: Implementasi di `js/geoalg.js`.** Pakai `haversine`/`bearingDeg` dari `geo.js`; jarak ke garis dengan `distanceToPolyline`.
- [ ] **Step 4: Jalankan tes.** Expected: semua lulus.
- [ ] **Step 5: Commit** `feat: geometry primitives for route options`.

### Task 2: Router: preference, avoid_polygons, radiuses

**Files:**
- Modify: `js/routing.js` (`fetchRoute`, adapter `ors`), `js/map-config.js`
- Test: `tests/routing-options.mjs` (baru)

**Interfaces:**
- Consumes: `fetchRoute(from, to, { signal, via })` dari `routing.js`.
- Produces: `fetchRoute(from, to, { signal, via, preference?: 'fastest'|'shortest'|'recommended', avoidPolygons?: [lng,lat][][], radiuses?: number[] })`; provider config `supports: { preference: boolean, avoidPolygons: boolean }` (`ors`, `ors-proxy`: true; `osrm-*`: false); `MAP_CONFIG.routing.options = { maxCandidates: 4, maxRequests: 8, dedupe: 0.8, sampleStepM: 200, withinM: 100, maxDurationRatio: 1.6, maxDistanceRatio: 1.5, sideFractions: [0.35, 0.5, 0.65], sideMinM: 1500, sideMaxM: 25000, sidePercent: 0.12, farKm: 150, nearKm: 30, viaSpreadM: 5000, similarityWarn: 0.7, avoidRadiiM: [500, 1500, 4000], colors: ['#1F6FEB', '#D98E04', '#0E9F8E', '#7A3FC9'] }`; hasil `fetchRoute` membawa `supports`-nya lewat `providerSupports`.

- [ ] **Step 1: Tes gagal:** `ORS body carries preference`, `ORS body carries options.avoid_polygons as a Polygon`, `ORS body carries radiuses sized to the coordinates`, `OSRM ignores all three and still answers`, `a provider with supports.avoidPolygons false is reported so (providerSupports)`.
- [ ] **Step 2: Jalankan `node tests/routing-options.mjs`.** Expected: gagal.
- [ ] **Step 3: Implementasi.** Adapter `ors` menambahkan `preference`, `options.avoid_polygons` (`{type:'Polygon', coordinates:[ring]}`), `radiuses`; gabungkan dengan `avoid_features` yang ada. Kegagalan 400 karena poligon: lempar `RouteError('polygon-rejected')`.
- [ ] **Step 4: Jalankan tes + `routing-toll`, `routing-via`.** Expected: lulus semua.
- [ ] **Step 5: Commit** `feat: router preference, avoid polygons, radiuses`.

### Task 3: Whitelist Worker

**Files:**
- Modify: `server/ors-proxy/worker.js` (`sanitize`)
- Test: `tests/ors-proxy-test.mjs`

**Interfaces:**
- Consumes: `sanitize(input) -> object | string` yang ada.
- Produces: `sanitize` juga menerima `preference`, `options.avoid_polygons` (satu `Polygon`, 4-40 titik, koordinat valid, luas <= 150 km2 setelah `polygonAreaKm2`-setara di worker), `radiuses` (jumlah = jumlah koordinat, tiap nilai -1..5000).

- [ ] **Step 1: Tes gagal:** `preference outside the 3 values is rejected`, `MultiPolygon is rejected`, `polygon with 3 or 41 points is rejected`, `polygon with out-of-range coordinate is rejected`, `polygon area over the cap is rejected`, `radiuses length must match coordinates`, `valid combination is forwarded unchanged`, `unknown option keys are still dropped`.
- [ ] **Step 2: Jalankan `node tests/ors-proxy-test.mjs`.** Expected: gagal pada kasus baru.
- [ ] **Step 3: Implementasi** di `sanitize`; hitung luas poligon kecil dengan aproksimasi planar lokal.
- [ ] **Step 4: Jalankan tes.** Expected: lulus (15 lama + baru).
- [ ] **Step 5: Commit** `feat: worker whitelist for preference, polygons, radiuses`.

### Task 4: Mesin pencarian kandidat

**Files:**
- Create: `js/routeoptions.js`
- Test: `tests/routeoptions-test.mjs`

**Interfaces:**
- Consumes: Task 1 (`geoalg`), Task 2 (`fetchRoute`, `supports`, `options` config).
- Produces: `Candidate = { id: string, label: string, route: Route, distanceMeters: number, durationSeconds: number, turns: number, via: point[], strategy: 'base'|'shortest'|'recommended'|'side'|'avoid' }`;
  `searchOptions({ from, to, fetch = fetchRoute, signal, cfg = MAP_CONFIG.routing.options, avoid = null, cache = new Map(), onCandidate = () => {} }) -> Promise<{ candidates: Candidate[], reason: null|'only-one'|'none'|'area-covers-endpoint'|'all-toll'|'error' }>`;
  `pickVia(candidateRoute, baseRoute, { max = 3, minSpreadM = 5000 }) -> point[]`;
  `verifyChoice({ from, to, candidate, base, fetch = fetchRoute }) -> Promise<{ ok: boolean, route?: Route, similarity?: number, reason?: 'toll'|'no-route' }>`.
  `Route.blockedClasses` kosong berarti bebas tol (kontrak `fetchRoute`).

- [ ] **Step 1: Tes gagal** (router palsu): `returns base first and calls onCandidate as each arrives`, `never exceeds 4 candidates or 8 requests`, `a tolled answer is dropped and never reaches onCandidate`, `duplicates (>= 80% shared) are dropped`, `a route 1.7x slower than the fastest is dropped`, `side points are perpendicular, at 35/50/65%, clamp(12%, 1.5, 25 km)`, `long route (200 km) widens the side distance, short route (10 km) keeps 1.5 km`, `abort stops all requests`, `cache avoids repeat requests`, `avoid area covering the origin or destination returns area-covers-endpoint with zero requests`, `only one distinct road returns reason only-one`, `every answer tolled returns all-toll`, `provider without avoidPolygons falls back to opposite-side points`, `pickVia returns <= 3 points spaced >= 5 km from the candidate's most divergent parts`, `verifyChoice refuses a tolled recomputation (reason toll)`, `verifyChoice reports similarity`.
- [ ] **Step 2: Jalankan `node tests/routeoptions-test.mjs`.** Expected: gagal.
- [ ] **Step 3: Implementasi.** Strategi berurutan (dasar, `shortest`, `recommended`, samping kiri/kanan di 35/50/65%, lalu `avoid` bila diminta); berhenti di 4 kandidat atau 8 request. Label: "Tercepat", "Terpendek", "Via <nama langkah terdekat>", "Hindari: <nama langkah di titik>". `turns` = jumlah langkah bertipe belok.
- [ ] **Step 4: Jalankan tes.** Expected: lulus.
- [ ] **Step 5: Commit** `feat: route option search with toll guard`.

### Task 5: Lapisan peta (2D dan 3D)

**Files:**
- Modify: `js/map.js`, `js/map3d.js`, `js/map-style.js` (sumber dan layer `candidates`), `css/layout.css`
- Test: `tests/route_options_map_test.py` (Leaflet asli + MapLibre palsu)

**Interfaces:**
- Produces di kedua kelas peta: `setCandidateRoutes(list: { id: string, coords: [lat,lng][], color: string }[], selectedId: string|null) -> void` (selected lebih tebal dengan tepi putih; list kosong menghapus);
  `setAvoidArea(area: { center: point, radiusM: number } | null) -> void` (lingkaran putus-putus).

- [ ] **Step 1: Tes gagal:** 2D: `4 candidate lines drawn with the 4 colors`, `selected is thicker`, `empty list removes them`, `avoid circle appears and clears`; 3D (palsu): `source candidates holds one feature per route with color`, `layer sits under the route`, `null clears`, `destroy leaves nothing`.
- [ ] **Step 2: Jalankan `python3 tests/run_browser_tests.py route_options_map`.** Expected: gagal.
- [ ] **Step 3: Implementasi** di kedua peta; 2D pakai polyline, 3D pakai satu sumber GeoJSON dengan properti `color`/`selected`.
- [ ] **Step 4: Jalankan tes.** Expected: lulus.
- [ ] **Step 5: Commit** `feat: candidate route and avoid-area map layers`.

### Task 6: Sheet "Pilih rute"

**Files:**
- Create: `js/views/routeOptionsSheet.js`
- Modify: `css/components.css`
- Test: `tests/route_options_sheet_test.py`

**Interfaces:**
- Consumes: pola `openSheet` (`ui.js`), `formatDistance`.
- Produces: `openRouteOptionsSheet({ colors, onSelect(id), onChoose(id), onAvoidStart(), onRetry(), onClose() }) -> { close(), addCandidate(candidate), setProgress(done, total), setStatus(kind: 'loading'|'empty'|'only-one'|'all-toll'|'area-covers-endpoint'|'error'|'ready'), setSimilarity(id, value), setAvoidControls(visible, selectedSizeIndex) }`.

- [ ] **Step 1: Tes gagal:** `rows appear one by one with the candidate color and label`, `each row shows distance, ETA, turns`, `tap on a row calls onSelect and marks it`, `Pakai rute ini calls onChoose`, `Cek di Google is a link opening in a new tab`, `status messages for empty / only-one / all-toll / area-covers-endpoint / error with retry`, `size control has Kecil/Sedang/Besar`, `at 320, 360, 412 px nothing overflows and every control is >= 44 px`, `no row uses a red color`.
- [ ] **Step 2: Jalankan `python3 tests/run_browser_tests.py route_options_sheet`.** Expected: gagal.
- [ ] **Step 3: Implementasi** mengikuti `nearbyFuelSheet.js`; teks Indonesia.
- [ ] **Step 4: Jalankan tes + lihat screenshot 320/360/412.** Expected: lulus dan rapi.
- [ ] **Step 5: Commit** `feat: route options sheet`.

### Task 7: Integrasi di layar touring

**Files:**
- Modify: `js/views/touring.js`, `js/views/mapMenu.js`
- Test: `tests/route_options_test.py`

**Interfaces:**
- Consumes: Task 4 (`searchOptions`, `pickVia`, `verifyChoice`), Task 5 (`setCandidateRoutes`, `setAvoidArea`), Task 6 (`openRouteOptionsSheet`), `saveVia`, `canEditDestination()`.
- Produces: baris menu `Pilih rute` (hanya bila ada tujuan dan `canEditDestination()`); mode tap garis rute untuk "hindari bagian ini"; `state.routeOptions = { sheet, candidates, selectedId, searchCtl, frozenFrom, avoid }`.

- [ ] **Step 1: Tes gagal** (layar touring asli, ORS palsu): `menu row exists only for the owner with a destination`, `candidates arrive one by one, drawn in 4 colors`, `choosing saves <= 3 via points (saveVia) and the route recomputes`, `a tolled candidate never appears and Pakai refuses a tolled recompute with a clear message`, `avoid flow: tap on the route line, circle preview, size, Cari jalan lain adds a candidate`, `avoid circle over the destination is refused with no request`, `destination cleared while open closes the sheet and removes the lines`, `rider position moving does not change the frozen search origin`, `only one road shows "hanya ada satu jalur"`, `demo router (cannot avoid toll) shows all-toll message pointing to the router setup`, `closing the sheet aborts requests and clears the lines`.
- [ ] **Step 2: Jalankan `python3 tests/run_browser_tests.py route_options_test`.** Expected: gagal.
- [ ] **Step 3: Implementasi** di `touring.js` (asal dibekukan saat mulai; "Pakai" memanggil `verifyChoice` dari posisi sekarang lalu `saveVia`); `mapMenu.js` menambah baris.
- [ ] **Step 4: Jalankan tes + `touring_smoke_test`, `banner_layout_test`.** Expected: lulus.
- [ ] **Step 5: Commit** `feat: pick route from options in the touring screen`.

### Task 8: Dokumen, cache offline, verifikasi akhir

**Files:**
- Modify: `sw.js` (SHELL: `js/geoalg.js`, `js/routeoptions.js`, `js/views/routeOptionsSheet.js`), `README.md`, `docs/ROUTING.md`, `tests/run_browser_tests.py`.
- Create: `docs/ROUTE-OPTIONS.md`

- [ ] **Step 1:** Tulis `docs/ROUTE-OPTIONS.md` (cara pakai owner, batas, apa yang belum diverifikasi: ORS publik `avoid_polygons` luas, tes ke server asli, HP asli) dan tambahkan tes baru ke README dan `run_browser_tests.py`.
- [ ] **Step 2:** Jalankan seluruh suite (semua tes Node, `osrm_profile_test.py`, semua tes browser) pada salinan repo pengguna ditambah overlay. Expected: semua lulus.
- [ ] **Step 3:** Rakit paket update berisi **hanya** file yang berubah (tanpa `local-config.js`, `splash.js`, `ui.js`) dan catat deploy ulang Worker (kode `worker.js` baru) sebagai langkah manual.
- [ ] **Step 4: Commit** `docs: route options guide`.

---

## Self-review (hasil)

- **Cakupan spec:** 4.1 alur (Task 6, 7), 4.2 pembuatan kandidat dan penyaring dan anggaran (Task 2, 4), 4.3 komponen (Task 1-7), 4.4 kesetiaan (Task 4 `pickVia`, `verifyChoice`; tampilan di Task 6 `setSimilarity`), 4.5 penjaga tol (Task 4, 7), 4.6 data dan izin (Task 7, tanpa skema), 4.7 kegagalan (Task 4, 6, 7), 4.8 gaya (Task 6), 4.9 tes (tiap task), 4.10 risiko (Task 8 dokumen).
- **Konsistensi tipe:** `Candidate`, `Route`, `searchOptions`, `pickVia`, `verifyChoice`, `setCandidateRoutes`, `setAvoidArea`, `openRouteOptionsSheet` dipakai dengan nama dan bentuk yang sama di Task 4-7. Konstanta hanya ada di `MAP_CONFIG.routing.options` (Task 2).
- **Proporsi:** rencana berisi tanda tangan, nama tes, dan nilai spec; tanpa badan fungsi.
