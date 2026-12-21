// fetchRoute's route-option extras: preference, avoid polygons, radiuses (ORS) and the provider's declared support.
import assert from 'node:assert';
globalThis.window = globalThis; globalThis.document = {};
const calls = []; let script = [];
globalThis.fetch = async (url, init = {}) => {
  const step = script.shift();
  calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
  if (!step) throw new Error('unscripted request ' + url);
  return { ok: !step.status || step.status < 400, status: step.status || 200, headers: { get: () => 'application/json' }, json: async () => step.body, text: async () => JSON.stringify(step.body) };
};
const { MAP_CONFIG } = await import('../js/map-config.js');
const { fetchRoute } = await import('../js/routing.js');
const { ROUTE_OPTIONS: O } = await import('../js/route-options-config.js');
const { circlePolygon } = await import('../js/geoalg.js');
let n = 0; const ok = (m) => console.log('PASS', m, ++n);
const R = MAP_CONFIG.routing;
const A = { latitude: -6.0, longitude: 107.0 }, V = { latitude: -6.5, longitude: 107.5 }, B = { latitude: -7.5, longitude: 108.5 };
const useProviders = (...ids) => R.chain.splice(0, R.chain.length, ...ids);
const orsAnswer = () => ({ features: [{ geometry: { type: 'LineString', coordinates: [[107, -6], [108.5, -7.5]] }, properties: { summary: { distance: 1000, duration: 100 }, segments: [{ steps: [{ distance: 1000, duration: 100, type: 11, name: '-', way_points: [0, 1] }, { distance: 0, duration: 0, type: 10, name: '-', way_points: [1, 1] }] }], extras: { tollways: { values: [[0, 1, 0]] } } } }] });
const osrmAnswer = () => ({ code: 'Ok', routes: [{ distance: 1000, duration: 100, geometry: { coordinates: [[107, -6], [108.5, -7.5]] }, legs: [{ steps: [{ maneuver: { type: 'depart', location: [107, -6] }, name: 'x', distance: 1000, intersections: [{ classes: [] }] }, { maneuver: { type: 'arrive', location: [108.5, -7.5] }, name: '', distance: 0, intersections: [{ classes: [] }] }] }] }] });

// the options table of the spec
assert.deepEqual([O.maxCandidates, O.maxRequests, O.dedupe, O.sampleStepM, O.withinM, O.maxDurationRatio, O.maxDistanceRatio], [4, 8, 0.8, 200, 100, 1.6, 1.5]);
assert.deepEqual(O.sideFractions, [0.35, 0.5, 0.65]); assert.deepEqual([O.sideMinM, O.sideMaxM, O.sidePercent, O.farKm, O.nearKm, O.viaSpreadM, O.similarityWarn], [1500, 25000, 0.12, 150, 30, 5000, 0.7]);
assert.deepEqual(O.avoidRadiiM, [500, 1500, 4000]); assert.equal(O.colors.length, 4);
const isRed = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return r > 180 && g < 110 && b < 110; };
assert.ok(O.colors.every((c) => /^#[0-9A-Fa-f]{6}$/.test(c) && !isRed(c))); ok('ROUTE_OPTIONS holds every number of the spec, and 4 non-red colours');

R.providers.ors.apiKey = 'k'; R.providers.ors.minIntervalMs = 0; R.providers['osrm-demo'].minIntervalMs = 0;
useProviders('ors'); R.avoid.splice(0, R.avoid.length, 'toll', 'motorway');

script = [{ body: orsAnswer() }]; calls.length = 0;
let r = await fetchRoute(A, B, { preference: 'shortest' });
assert.equal(calls[0].body.preference, 'shortest'); assert.deepEqual(r.providerSupports, { preference: true, avoidPolygons: true }); ok('ORS body carries preference, and the result reports what the provider supports (ORS: both)');
script = [{ body: orsAnswer() }]; calls.length = 0; await fetchRoute(A, B, { preference: 'fastest' }); assert.equal(calls[0].body.preference, 'fastest');
script = [{ body: orsAnswer() }]; calls.length = 0; await fetchRoute(A, B, { preference: 'recommended' }); assert.equal(calls[0].body.preference, 'recommended');
script = [{ body: orsAnswer() }]; calls.length = 0; await fetchRoute(A, B, { preference: 'scenic' }); assert.equal('preference' in calls[0].body, false); ok('only fastest / shortest / recommended are sent');

const ring = circlePolygon({ latitude: -6.7, longitude: 107.7 }, 1500);
script = [{ body: orsAnswer() }]; calls.length = 0; await fetchRoute(A, B, { avoidPolygons: [ring] });
assert.deepEqual(calls[0].body.options.avoid_polygons, { type: 'Polygon', coordinates: [ring] }); assert.deepEqual(calls[0].body.options.avoid_features, ['tollways', 'highways']); ok('ORS body carries options.avoid_polygons as a Polygon next to the toll avoid_features');
script = [{ body: orsAnswer() }]; calls.length = 0; await fetchRoute(A, B); assert.equal(calls[0].body.options.avoid_polygons, undefined); assert.equal('preference' in calls[0].body, false); assert.equal('radiuses' in calls[0].body, false); ok('without the extras the body is exactly what it was');

script = [{ body: orsAnswer() }]; calls.length = 0; await fetchRoute(A, B, { via: [V], radiuses: [-1, 5000, -1] });
assert.deepEqual(calls[0].body.radiuses, [-1, 5000, -1]); ok('radiuses go along, one per coordinate');
script = [{ body: orsAnswer() }]; calls.length = 0; await fetchRoute(A, B, { via: [V], radiuses: [-1, 5000] }); assert.equal('radiuses' in calls[0].body, false); ok('radiuses of the wrong length are not sent (ORS would refuse them)');

// toll ladder keeps the polygon on every rung
script = [{ body: { ...orsAnswer(), features: [{ ...orsAnswer().features[0], properties: { ...orsAnswer().features[0].properties, extras: { tollways: { values: [[0, 1, 1]] } } } }] } }, { body: orsAnswer() }]; calls.length = 0;
await fetchRoute(A, B, { avoidPolygons: [ring] }); assert.ok(calls.every((c) => c.body.options.avoid_polygons), 'every rung keeps the polygon'); ok('the toll fallback ladder keeps the polygon on every attempt');

// a server that refuses the polygon
script = [{ status: 400, body: { error: { code: 2099, message: 'polygon too large' } } }]; calls.length = 0;
await assert.rejects(fetchRoute(A, B, { avoidPolygons: [ring] }), (e) => e.code === 'polygon-rejected'); assert.equal(calls.length, 1); ok('a 400 while a polygon is sent is "polygon-rejected", straight away (no pointless retries)');
useProviders('ors', 'osrm-demo'); script = [{ status: 400, body: {} }]; calls.length = 0;
await assert.rejects(fetchRoute(A, B, { avoidPolygons: [ring] }), (e) => e.code === 'polygon-rejected'); assert.equal(calls.length, 1); ok('and it does not fall through to another provider that would ignore the area');

// OSRM ignores all three and still answers
useProviders('osrm-demo'); script = [{ body: osrmAnswer() }]; calls.length = 0;
r = await fetchRoute(A, B, { preference: 'shortest', avoidPolygons: [ring], radiuses: [-1, -1] });
assert.ok(!/preference|polygon|radiuses/i.test(calls[0].url)); assert.equal(r.provider, 'osrm-demo'); assert.deepEqual(r.providerSupports, { preference: false, avoidPolygons: false }); ok('OSRM ignores all three and still answers; the result says it supports none of them');

// a provider can still override what its type implies
const own = R.providers['osrm-own']; useProviders('osrm-own'); const oldBase = own.baseUrl, oldSup = own.supports; own.baseUrl = 'https://route.example.com/route/v1/driving'; own.supports = { preference: false, avoidPolygons: true };
script = [{ body: osrmAnswer() }]; r = await fetchRoute(A, B); assert.deepEqual(r.providerSupports, { preference: false, avoidPolygons: true }); own.baseUrl = oldBase; own.supports = oldSup; ok('an explicit `supports` on a provider overrides what its type implies');
console.log(`\n${n} passed`);
