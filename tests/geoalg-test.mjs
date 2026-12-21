// Geometry primitives for route options: offsets, sampling, circles, similarity. Pure functions.
import assert from 'node:assert';
import { haversine } from '../js/geo.js';
const G = await import('../js/geoalg.js');
let n = 0; const ok = (m) => console.log('PASS', m, ++n);
const M = 111194.9;                                   // metres per degree of latitude (and of longitude at the equator)
const o = { latitude: 0, longitude: 0 };

// a straight east-going line on the equator from `fromM` to `toM` metres, with an optional northward shift in metres
const east = (fromM, toM, shiftM = 0, step = 50) => { const out = []; for (let m = fromM; m <= toM + 1e-6; m += step) out.push([shiftM / M, m / M]); return out; };

let p = G.offsetPoint(o, 0, 1000);
assert.ok(Math.abs(p.latitude - 1000 / M) < 1e-5 && Math.abs(p.longitude) < 1e-9); ok('offsetPoint north 1000 m moves ~0.009 deg lat');
p = G.offsetPoint(o, 90, 1000); assert.ok(Math.abs(p.longitude - 1000 / M) < 1e-5 && Math.abs(p.latitude) < 1e-6); ok('offsetPoint east 1000 m moves ~0.009 deg lng at the equator');
p = G.offsetPoint({ latitude: -6.9, longitude: 107.6 }, 217, 5000); assert.ok(Math.abs(haversine({ latitude: -6.9, longitude: 107.6 }, p) - 5000) < 5); ok('offsetPoint lands the requested distance away on any bearing');

assert.ok(Math.abs(G.pathLengthM(east(0, 2000)) - 2000) < 2); assert.equal(G.pathLengthM([]), 0); assert.equal(G.pathLengthM([[0, 0]]), 0); ok('pathLengthM of a 2 km line is ~2000 and of nothing is 0');

let f = G.pointAtFraction(east(0, 2000), 0.5);
assert.ok(Math.abs(f.latitude) < 1e-6 && Math.abs(f.longitude - 1000 / M) < 1e-5 && Math.abs(f.bearing - 90) < 1); ok("pointAtFraction 0.5 of a straight line is its midpoint with the line's bearing");
f = G.pointAtFraction(east(0, 2000), 0); assert.ok(Math.abs(f.longitude) < 1e-9); f = G.pointAtFraction(east(0, 2000), 1); assert.ok(Math.abs(f.longitude - 2000 / M) < 1e-5); ok('pointAtFraction 0 and 1 are the two ends');
f = G.pointAtFraction([[0, 0], [0.01, 0]], 0.25); assert.ok(Math.abs(f.bearing) < 1 || Math.abs(f.bearing - 360) < 1); ok('bearing of a north-going line is 0');

let s = G.samplePath(east(0, 2000), 200);
assert.equal(s.length, 11); assert.ok(Math.abs(s[0].longitude) < 1e-9 && Math.abs(s[10].longitude - 2000 / M) < 1e-5); ok('samplePath every 200 m of 2 km includes both ends (11 points)');
s = G.samplePath(east(0, 2100), 200); assert.equal(s.length, 12); assert.ok(Math.abs(s[11].longitude - 2100 / M) < 1e-5); ok('samplePath keeps the exact end when the length is not a multiple of the step');
assert.deepEqual(G.samplePath([], 200), []); assert.equal(G.samplePath([[1, 2]], 200).length, 1); ok('samplePath of nothing or one point is safe');

const c = { latitude: -6.9, longitude: 107.6 };
const ring = G.circlePolygon(c, 1500);
assert.equal(ring.length, 25); assert.deepEqual(ring[0], ring[24]);
for (const [lng, lat] of ring) { const d = haversine(c, { latitude: lat, longitude: lng }); assert.ok(Math.abs(d - 1500) / 1500 < 0.01, `radius ${d}`); } ok('circlePolygon has 25 closed points [lng,lat] and radius within 1% of 1500 m');
assert.equal(G.circlePolygon(c, 500, 12).length, 13); ok('circlePolygon honours the number of sides');
const area = G.polygonAreaKm2(ring); assert.ok(Math.abs(area - 7.07) / 7.07 < 0.03, `area ${area}`); ok('polygonAreaKm2 of a 1.5 km circle is ~7.07 km2 (+-3%)');
assert.equal(G.polygonAreaKm2([]), 0); ok('polygonAreaKm2 of nothing is 0');

const A = east(0, 4000);
assert.equal(G.routeSimilarity(A, A), 1); assert.equal(G.routeSimilarity(A, east(0, 4000, 5000)), 0);
const half = [...east(0, 2000), ...east(2000, 4000, 1000)];
const sim = G.routeSimilarity(A, half); assert.ok(sim > 0.4 && sim < 0.6, `half ${sim}`); ok('routeSimilarity identical = 1, disjoint = 0, shared half = ~0.5');
assert.ok(G.routeSimilarity(A, half) === G.routeSimilarity(half, A)); ok('routeSimilarity is symmetric');
const shortcut = east(0, 2000);          // B is only the first half of A: all of B is on A, but only half of A is on B
assert.ok(Math.abs(G.routeSimilarity(A, shortcut) - 0.5) < 0.1); ok('routeSimilarity takes the smaller of the two directions');
assert.equal(G.routeSimilarity([], A), 0); assert.equal(G.routeSimilarity(A, []), 0); ok('routeSimilarity with an empty route is 0');

const L = east(0, 10000);
const share = (frac) => [...east(0, 10000 * frac), ...east(10000 * frac, 10000, 300)];
assert.equal(G.isDuplicate(L, share(0.85)), true); assert.equal(G.isDuplicate(L, share(0.7)), false); ok('isDuplicate true at 0.85 shared, false at 0.7');
assert.equal(G.isDuplicate(L, share(0.7), 0.6), true); ok('isDuplicate threshold is configurable');
console.log(`\n${n} passed`);
