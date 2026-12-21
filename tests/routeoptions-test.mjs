// The route-option search: candidates from several strategies, toll guard, filters, budget, abort, cache; pickVia and verifyChoice.
// A fake router stands in for fetchRoute: no network.
import assert from 'node:assert';
globalThis.window = globalThis; globalThis.document = {};
const { ROUTE_OPTIONS: cfg } = await import('../js/route-options-config.js');
const G = await import('../js/geoalg.js');
const { searchOptions, pickVia, verifyChoice, nearestOnPath } = await import('../js/routeoptions.js');
const { haversine, distanceToPolyline } = await import('../js/geo.js');
let n = 0; const ok = (m) => console.log('PASS', m, ++n);
const EQ = (m) => m / 111194.9;
const A = { latitude: 0, longitude: 0 };
const east = (km) => ({ latitude: 0, longitude: EQ(km * 1000) });
const north = (p, m) => ({ latitude: p.latitude + EQ(m), longitude: p.longitude });
const line = (pts) => { const out = [[pts[0].latitude, pts[0].longitude]]; for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], k = Math.max(1, Math.ceil(haversine(a, b) / 500)); for (let j = 1; j <= k; j++) out.push([a.latitude + ((b.latitude - a.latitude) * j) / k, a.longitude + ((b.longitude - a.longitude) * j) / k]); } return out; };
const mk = (coords, { toll = false, names = ['Jalan Utama', 'Jalan Tengah'], supports = { preference: true, avoidPolygons: true } } = {}) => {
  const dist = G.pathLengthM(coords);
  return { coords, distanceMeters: dist, durationSeconds: dist / 10, steps: [
    { type: 'depart', modifier: null, name: names[0], distance: 0, location: coords[0] },
    { type: 'turn', modifier: 'left', name: names[1], distance: dist / 2, location: coords[Math.floor(coords.length / 2)] },
    { type: 'arrive', modifier: null, name: '', distance: 0, location: coords[coords.length - 1] }], classes: toll ? ['toll'] : [], blockedClasses: toll ? ['toll'] : [], tollSpans: [], providerSupports: supports, via: [] };
};
// the fake: records every call; `shape(opts, from, to)` returns the points of the route, `tolled(opts)` makes an answer tolled
function fake({ shape, tolled = () => false, supports, fail = () => null, names } = {}) {
  const calls = [];
  const impl = async (from, to, opts = {}) => {
    calls.push({ from, to, ...opts });
    const f = fail(opts, calls.length); if (f) throw Object.assign(new Error(f), { code: f });
    const pts = shape ? shape(opts, from, to) : (opts.avoidPolygons ? [from, north({ latitude: 0, longitude: (from.longitude + to.longitude) / 2 }, 6000), to] : opts.via?.length ? [from, ...opts.via, to] : opts.preference === 'shortest' ? [from, north({ latitude: 0, longitude: (from.longitude + to.longitude) / 2 }, -4000), to] : opts.preference === 'recommended' ? [from, north({ latitude: 0, longitude: (from.longitude + to.longitude) / 2 }, 9000), to] : [from, to]);
    return mk(line(pts), { toll: tolled(opts), supports, names });
  };
  impl.calls = calls; return impl;
};
const B = east(60);
const run = (f, extra = {}) => { const got = []; return searchOptions({ from: A, to: B, fetch: f, onCandidate: (c) => got.push(c), ...extra }).then((r) => ({ ...r, got, calls: f.calls })); };

// 1. base first, progressive
let f = fake(); let r = await run(f);
assert.equal(r.got[0].strategy, 'base'); assert.equal(r.got[0].label, 'Utama'); assert.equal(r.candidates[0].id, r.got[0].id); assert.deepEqual(r.got.map((c) => c.id), r.candidates.map((c) => c.id)); ok('the base route comes first, and onCandidate fires as each one is accepted');
assert.ok(r.candidates.every((c) => c.route && Number.isFinite(c.distanceMeters) && Number.isFinite(c.durationSeconds) && Number.isFinite(c.turns) && Array.isArray(c.via))); assert.equal(r.candidates[0].turns, 1); ok('a candidate carries route, distance, duration, turns and via');
assert.ok(r.candidates.length >= 3 && r.candidates.length <= 4); assert.equal(r.reason, null); ok('with a router that varies its answers, 3-4 distinct candidates come back and no reason');

// 2. never more than 4 candidates / 8 requests
f = fake({ tolled: (o) => !!o.via?.length ? true : false }); r = await run(f);
assert.ok(r.calls.length <= cfg.maxRequests); f = fake({ shape: (o, from, to) => [from, north({ latitude: 0, longitude: to.longitude / 2 }, 2000 * ((f?.calls?.length || 0) + 1)), to] }); r = await run(f);
assert.ok(r.calls.length <= 8 && r.candidates.length <= 4); ok('never more than 4 candidates or 8 requests');

// 3. toll guard
f = fake({ tolled: (o) => o.preference === 'shortest' || (o.via && o.via[0].latitude > 0) }); r = await run(f);
assert.ok(r.candidates.every((c) => c.route.blockedClasses.length === 0)); assert.ok(r.got.every((c) => c.route.blockedClasses.length === 0)); assert.ok(!r.candidates.some((c) => c.strategy === 'shortest')); ok('a tolled answer is dropped and never reaches onCandidate');
f = fake({ tolled: () => true }); r = await run(f); assert.deepEqual(r.candidates, []); assert.equal(r.reason, 'all-toll'); assert.equal(r.got.length, 0); ok('every answer tolled: no candidates and reason all-toll');
f = fake({ tolled: (o) => !o.preference && !o.via }); r = await run(f); assert.ok(r.candidates.length >= 1 && !r.candidates.some((c) => c.strategy === 'base')); ok('a tolled BASE route does not stop the other strategies');

// 4. duplicates
f = fake({ shape: (o, from, to) => o.preference ? [from, north({ latitude: 0, longitude: to.longitude / 2 }, 20), to] : o.via ? [from, ...o.via, to] : [from, to] }); r = await run(f);
assert.ok(!r.candidates.some((c) => c.strategy === 'shortest' || c.strategy === 'recommended')); ok('answers that follow the base (>= 80% shared) are dropped as duplicates');
const first = await run(fake()); f = fake(); r = await run(f, { existing: first.candidates });
assert.equal(r.candidates.filter((c) => c.strategy === 'base').length, 0); assert.ok(new Set([...first.candidates, ...r.candidates].map((c) => c.id)).size === first.candidates.length + r.candidates.length); ok('candidates already shown (existing) count for duplicates and ids stay unique');

// 5. ratio filters
f = fake({ shape: (o, from, to) => o.preference === 'recommended' ? [from, north({ latitude: 0, longitude: to.longitude / 2 }, 40000), to] : o.preference === 'shortest' ? [from, north({ latitude: 0, longitude: to.longitude / 2 }, -40000), to] : o.via ? [from, ...o.via, to] : [from, to] });
r = await run(f); assert.ok(r.candidates.every((c) => c.durationSeconds <= r.candidates[0].durationSeconds * cfg.maxDurationRatio)); assert.ok(!r.candidates.some((c) => c.strategy === 'recommended')); ok('a route 1.7x slower than the best is dropped');

// 6. side points: perpendicular, 35/50/65%, both sides, clamp(12%, 1.5, 25 km)
const sideTest = async (km, expectM) => {
  const to = east(km); const g = fake({ tolled: (o) => !!o.via, supports: { preference: false, avoidPolygons: false } });
  const res = await searchOptions({ from: A, to, fetch: g });
  const base = line([A, to]); const vias = g.calls.filter((c) => c.via).map((c) => c.via[0]);
  return { vias, base, total: G.pathLengthM(base), calls: g.calls, res, expectM };
};
let s = await sideTest(60);
assert.equal(s.vias.length, 6); assert.deepEqual(s.vias.map((v) => Math.sign(v.latitude)), [1, -1, 1, -1, -1, 1]);
const fr = s.vias.map((v) => v.longitude / EQ(60000)); assert.deepEqual(fr.map((x) => Math.round(x * 100) / 100), [0.5, 0.5, 0.35, 0.65, 0.35, 0.65]);
for (const v of s.vias) assert.ok(Math.abs(Math.abs(v.latitude) * 111194.9 - 7200) < 100, 'offset ' + v.latitude * 111194.9); ok('side points sit perpendicular to the route at 35/50/65% on both sides, 12% of 60 km = 7.2 km away');
assert.ok(s.calls.filter((c) => c.via).every((c) => c.radiuses && c.radiuses.length === 3 && c.radiuses[0] === -1 && c.radiuses[1] === 5000 && c.radiuses[2] === -1)); ok('every side request lets the via snap up to 5 km to a road (radiuses -1, 5000, -1)');
s = await sideTest(200); for (const v of s.vias) assert.ok(Math.abs(Math.abs(v.latitude) * 111194.9 - 24000) < 200); ok('a 200 km route: 12% = 24 km');
s = await sideTest(400); for (const v of s.vias) assert.ok(Math.abs(Math.abs(v.latitude) * 111194.9 - 25000) < 200); ok('a 400 km route: the side distance is capped at 25 km');
s = await sideTest(10); for (const v of s.vias) assert.ok(Math.abs(Math.abs(v.latitude) * 111194.9 - 1500) < 30); ok('a 10 km route: never closer than 1.5 km');

// 7. providers without preference support are not asked for it
f = fake({ supports: { preference: false, avoidPolygons: false }, tolled: (o) => !!o.via }); r = await run(f); assert.ok(!r.calls.some((c) => c.preference)); ok('a provider that does not support preference is never sent one');

// 8. abort
const ctl = new AbortController(); let count = 0;
f = fake(); r = await searchOptions({ from: A, to: B, fetch: f, signal: ctl.signal, onCandidate: () => { count++; if (count === 1) ctl.abort(); } });
assert.equal(r.reason, 'aborted'); assert.equal(f.calls.length, 1); assert.equal(r.candidates.length, 1); ok('abort stops all further requests and returns what was found');
const dead = new AbortController(); dead.abort(); f = fake(); r = await searchOptions({ from: A, to: B, fetch: f, signal: dead.signal }); assert.equal(f.calls.length, 0); assert.equal(r.reason, 'aborted'); ok('already aborted: no request at all');
f = fake({ fail: (o, i) => (i === 2 ? 'aborted' : null) }); r = await run(f); assert.equal(r.reason, 'aborted'); ok('an "aborted" error from the router also ends the search quietly');

// 9. cache
const cache = new Map(); f = fake(); await searchOptions({ from: A, to: B, fetch: f, cache }); const used = f.calls.length; await searchOptions({ from: A, to: B, fetch: f, cache }); assert.equal(f.calls.length, used); ok('a repeated search with the same cache makes no new request');
f = fake(); await searchOptions({ from: { latitude: 0.0001, longitude: 0.0001 }, to: B, fetch: f, cache }); assert.equal(f.calls.length, 0); ok('the cache key rounds positions (a few metres apart is the same search)');

// 10. avoid
const centre = { latitude: 0, longitude: EQ(30000) };
f = fake(); r = await run(f, { avoid: { center: A, radiusM: 1500 } }); assert.equal(r.reason, 'area-covers-endpoint'); assert.equal(f.calls.length, 0); ok('an area covering the start is refused with zero requests');
f = fake(); r = await run(f, { avoid: { center: east(59.5), radiusM: 1500 } }); assert.equal(r.reason, 'area-covers-endpoint'); assert.equal(f.calls.length, 0); ok('an area covering the destination too');
f = fake(); r = await run(f, { avoid: { center: centre, radiusM: 1500 } });
const poly = f.calls.find((c) => c.avoidPolygons); assert.ok(poly); const ring = poly.avoidPolygons[0]; assert.equal(ring.length, 25); assert.ok(Math.abs(haversine(centre, { latitude: ring[3][1], longitude: ring[3][0] }) - 1500) < 15);
assert.ok(r.candidates.length >= 1 && r.candidates.every((c) => c.strategy === 'avoid' || c.strategy === 'base') && r.candidates.some((c) => c.strategy === 'avoid' && c.avoidPolygons)); ok('with polygon support the area goes to the router as a 24-sided polygon and the answer is an avoid candidate that remembers it');
assert.ok(r.candidates.find((c) => c.strategy === 'avoid').label.startsWith('Hindari: ')); ok('its label says what is avoided');
f = fake({ supports: { preference: false, avoidPolygons: false } }); r = await run(f, { avoid: { center: centre, radiusM: 1500 } });
assert.ok(!f.calls.some((c) => c.avoidPolygons)); const detour = f.calls.find((c) => c.via); assert.ok(detour, 'fallback uses a via point'); assert.ok(Math.abs(detour.via[0].latitude) > EQ(1500)); ok('without polygon support the search falls back to a via point beside the area');
f = fake({ fail: (o) => (o.avoidPolygons ? 'polygon-rejected' : null) }); r = await run(f, { avoid: { center: centre, radiusM: 1500 } }); assert.equal(r.reason, 'polygon-rejected'); ok('a router that refuses the area: reason polygon-rejected');

// 11. only one road
f = fake({ shape: (o, from, to) => [from, to] }); r = await run(f); assert.equal(r.candidates.length, 1); assert.equal(r.reason, 'only-one'); ok('one distinct road: the single route is shown and the reason says so');

// 12. errors
f = fake({ fail: () => 'rate-limit' }); r = await run(f); assert.deepEqual(r.candidates, []); assert.equal(r.reason, 'error'); assert.equal(f.calls.length, 1); ok('a rate limit on the first request ends the search (no hammering), reason error');
f = fake({ fail: (o, i) => (i > 1 ? 'rate-limit' : null) }); r = await run(f); assert.equal(r.candidates.length, 1); assert.equal(f.calls.length, 2); ok('a rate limit later stops the rest but keeps what was found');
f = fake({ fail: (o, i) => (i === 2 ? 'no-route' : null) }); r = await run(f); assert.ok(f.calls.length > 2 && r.candidates.length >= 2); ok('"no route" for one strategy only skips that strategy');

// 13. labels
f = fake({ shape: (o, from, to) => o.preference === 'shortest' ? [from, to] : o.via ? [from, ...o.via, to] : [from, north({ latitude: 0, longitude: to.longitude / 2 }, 3000), to] }); r = await run(f);
assert.equal(r.candidates.find((c) => c.strategy === 'shortest').label, 'Terpendek'); ok('"Terpendek" only when it really is the shortest of what was found');
f = fake(); r = await run(f); const sh = r.candidates.find((c) => c.strategy === 'shortest'); if (sh) assert.equal(sh.label, 'Alternatif'); assert.ok(r.candidates.filter((c) => c.strategy === 'side').every((c) => c.label === 'Via Jalan Tengah' || c.label.startsWith('Via '))); ok('otherwise "Alternatif"; side routes are "Via <street>"');

// 14. pickVia
const base = mk(line([A, east(60)]));
const bump = (km, m) => [north(east(km), m)];
let cand = mk(line([A, ...bump(10, 4000), ...bump(30, 5000), ...bump(50, 3000), east(60)]));
let vias = pickVia(cand, base); assert.ok(vias.length >= 1 && vias.length <= 3);
for (let i = 0; i < vias.length; i++) for (let j = i + 1; j < vias.length; j++) assert.ok(haversine(vias[i], vias[j]) >= 5000); assert.ok(vias.every((v) => distanceToPolyline(v, base.coords) > 1000)); ok('pickVia: at most 3 points, >= 5 km apart, taken where the candidate leaves the base route');
assert.equal(vias.length, 3); assert.ok(vias[0].longitude < vias[1].longitude && vias[1].longitude < vias[2].longitude); ok('pickVia spreads over the three detours, in order along the route (not piled on one wide bump)');
assert.deepEqual(pickVia(base, base), []); ok('a candidate that IS the base route needs no via');
assert.ok(pickVia(cand, base, { max: 1 }).length === 1); const top = pickVia(cand, base, { max: 1 })[0]; assert.ok(Math.abs(top.latitude * 111194.9 - 5000) < 700); ok('with max 1 it picks the most divergent point');
const short = mk(line([A, ...bump(2, 3000), east(4)])); assert.ok(pickVia(short, mk(line([A, east(4)]))).length >= 1); ok('on a short route the 5 km spread relaxes so a via can still be found');

// 15. verifyChoice
f = fake(); let v = await verifyChoice({ from: A, to: B, candidate: { route: cand, strategy: 'side', via: [] }, base, fetch: f });
assert.equal(v.ok, true); assert.ok(v.route && v.via.length >= 1 && v.similarity > 0.8 && v.similarity <= 1); assert.equal(f.calls.length, 1); assert.deepEqual(f.calls[0].via, v.via); ok('verifyChoice recomputes once through the picked via and reports the similarity');
f = fake({ tolled: () => true }); v = await verifyChoice({ from: A, to: B, candidate: { route: cand, strategy: 'side', via: [] }, base, fetch: f }); assert.equal(v.ok, false); assert.equal(v.reason, 'toll'); assert.equal(v.route, undefined); ok('a tolled recomputation is refused (reason toll) and no route is handed back');
f = fake({ fail: () => 'no-route' }); v = await verifyChoice({ from: A, to: B, candidate: { route: cand, via: [] }, base, fetch: f }); assert.equal(v.reason, 'no-route'); f = fake({ fail: () => 'rate-limit' }); v = await verifyChoice({ from: A, to: B, candidate: { route: cand, via: [] }, base, fetch: f }); assert.equal(v.reason, 'error'); ok('router failures are reported as no-route or error, never thrown');
f = fake(); v = await verifyChoice({ from: A, to: B, candidate: { route: cand, strategy: 'avoid', avoidPolygons: [[[0, 0], [1, 0], [1, 1], [0, 0]]], via: [] }, base, fetch: f }); assert.deepEqual(f.calls[0].avoidPolygons, [[[0, 0], [1, 0], [1, 1], [0, 0]]]); ok('an avoid candidate keeps its area when it is recomputed');

// 16. the base route comes back with the result (the owner's "Pakai" compares against it)
f = fake(); r = await run(f); assert.ok(r.base && r.base.coords && r.base.coords.length > 1 && r.base.blockedClasses.length === 0); ok('the result carries the base route');
f = fake({ tolled: (o) => !o.preference && !o.via }); r = await run(f); assert.ok(r.base && r.base.blockedClasses.length > 0); assert.ok(!r.candidates.some((c) => c.strategy === 'base')); ok('even a tolled base is returned (as a reference only, never as a candidate)');
f = fake({ fail: () => 'rate-limit' }); r = await run(f); assert.equal(r.base, null); ok('no base route when the first request failed');

// 17. nearestOnPath: where a tap lands on the route
const path = line([A, east(10)]);
let np = nearestOnPath(path, { latitude: EQ(500), longitude: EQ(4000) });
assert.ok(Math.abs(np.distanceM - 500) < 10 && Math.abs(np.point.longitude - EQ(4000)) < EQ(120) && Math.abs(np.point.latitude) < EQ(60)); ok('nearestOnPath snaps a tap 500 m beside the route to the route and reports the distance');
np = nearestOnPath(path, { latitude: 0, longitude: EQ(5000) }); assert.ok(np.distanceM < 60); ok('a tap on the route is ~0 m away');
np = nearestOnPath(path, { latitude: 0, longitude: EQ(-3000) }); assert.ok(Math.abs(np.distanceM - 3000) < 60 && Math.abs(np.point.longitude) < EQ(60)); ok('beyond the start it snaps to the start');
assert.equal(nearestOnPath([], A), null); assert.equal(nearestOnPath([[0, 0]], A), null); ok('a path with no length gives null');
console.log(`\n${n} passed`);
