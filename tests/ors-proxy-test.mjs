// The ORS proxy worker: origin check, body whitelist, key handling, pass-through of upstream errors. Mocked upstream.
import assert from 'node:assert';
const worker = (await import('../server/ors-proxy/worker.js')).default;
const { sanitize } = await import('../server/ors-proxy/worker.js');
let n = 0; const ok = (m) => console.log('PASS', m, ++n);
const env = { ORS_API_KEY: 'secret-key', ALLOWED_ORIGINS: 'https://me.github.io, https://other.example' };
const good = { coordinates: [[107, -6], [108.5, -7.5]], instructions: true, extra_info: ['tollways'], options: { avoid_features: ['tollways', 'highways'] } };
let upstream = []; let reply = () => new Response(JSON.stringify({ features: [] }), { status: 200, headers: { 'Content-Type': 'application/geo+json' } });
globalThis.fetch = async (url, init) => { upstream.push({ url: String(url), init }); return reply(); };
const call = (path, { method = 'POST', origin = 'https://me.github.io', body, raw } = {}) =>
  worker.fetch(new Request('https://w.example' + path, { method, headers: { Origin: origin, 'Content-Type': 'application/json' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }), env);

let r = await call('/directions', { body: good });
assert.equal(r.status, 200); assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://me.github.io'); ok('allowed origin gets through with CORS for exactly that origin');
assert.equal(upstream[0].init.headers.Authorization, 'secret-key'); assert.equal(upstream[0].url, 'https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson'); ok('the secret key is added server-side, the right ORS endpoint is called');
assert.deepEqual(JSON.parse(upstream[0].init.body).options, { avoid_features: ['tollways', 'highways'] }); ok('avoid_features are forwarded');

upstream = []; r = await call('/directions', { body: good, origin: 'https://evil.example' });
assert.equal(r.status, 403); assert.equal(upstream.length, 0); assert.equal(r.headers.get('Access-Control-Allow-Origin'), null); ok('a foreign origin is refused before anything is forwarded');
r = await call('/directions', { method: 'OPTIONS' }); assert.equal(r.status, 204); assert.ok(r.headers.get('Access-Control-Allow-Methods').includes('POST')); ok('CORS preflight answered');
r = await call('/directions', { method: 'OPTIONS', origin: 'https://evil.example' }); assert.equal(r.status, 403); ok('preflight from a foreign origin refused');
assert.equal((await call('/directions', { method: 'GET' })).status, 405); assert.equal((await call('/matrix', { body: good })).status, 404); ok('only POST /directions exists');

// whitelist: nothing else gets through
upstream = [];
r = await call('/directions', { body: { ...good, profile: 'driving-hgv', alternative_routes: { target_count: 3 }, skip_segments: [1], options: { avoid_features: ['tollways'], avoid_countries: [1], profile_params: { x: 1 } }, language: 'zz', geometry_simplify: true } });
assert.equal(r.status, 200); const sent = JSON.parse(upstream[0].init.body);
assert.deepEqual(Object.keys(sent).sort(), ['coordinates', 'extra_info', 'instructions', 'instructions_format', 'options']); assert.deepEqual(sent.options, { avoid_features: ['tollways'] }); ok('unknown fields are dropped from the forwarded body');
for (const [label, body] of [['one point', { coordinates: [[1, 1]] }], ['six points', { coordinates: Array(6).fill([1, 1]) }], ['lat out of range', { coordinates: [[1, 95], [2, 2]] }], ['strings', { coordinates: [['1', '2'], [3, 4]] }], ['unknown avoid', { ...good, options: { avoid_features: ['fords'] } }], ['avoid not a list', { ...good, options: { avoid_features: 'tollways' } }]]) {
  upstream = []; r = await call('/directions', { body }); assert.equal(r.status, 400, label); assert.equal(upstream.length, 0, label);
}
ok('bad coordinates / avoid values are rejected with 400 and never forwarded');
r = await call('/directions', { raw: '{nope' }); assert.equal(r.status, 400); r = await call('/directions', { raw: JSON.stringify({ coordinates: [[1, 1], [2, 2]], pad: 'x'.repeat(5000) }) }); assert.equal(r.status, 413); ok('invalid JSON = 400, oversized body = 413');
assert.equal(typeof sanitize(null), 'string'); assert.equal(typeof sanitize([]), 'string'); ok('sanitize refuses non-objects');

// upstream behaviour is passed through
reply = () => new Response(JSON.stringify({ error: { code: 2010, message: 'no' } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
r = await call('/directions', { body: good }); assert.equal(r.status, 404); assert.equal((await r.json()).error.code, 2010); ok('ORS error status and code are passed through (the app reads 2009/2010 and 429)');
reply = () => { throw new Error('down'); }; r = await call('/directions', { body: good }); assert.equal(r.status, 502); ok('upstream down = 502');
reply = () => new Response('{}'); const noKey = await worker.fetch(new Request('https://w.example/directions', { method: 'POST', headers: { Origin: 'https://me.github.io' }, body: JSON.stringify(good) }), { ALLOWED_ORIGINS: 'https://me.github.io' });
assert.equal(noKey.status, 500); ok('a worker without a key says so instead of calling ORS');
const open = await worker.fetch(new Request('https://w.example/directions', { method: 'POST', headers: { Origin: 'https://any.example' }, body: JSON.stringify(good) }), { ORS_API_KEY: 'k' });
assert.equal(open.status, 200); ok('with no ALLOWED_ORIGINS set the worker is open (documented: always set it)');
// ---- route options: preference, one avoid polygon, radiuses
{
  const ring = (cx, cy, r, k = 24) => { const pts = []; for (let i = 0; i < k; i++) { const a = (2 * Math.PI * i) / k; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } pts.push([...pts[0]]); return pts; };
  const good24 = ring(107.6, -6.9, 0.013);                                        // ~1.5 km
  const base = { coordinates: [[107, -6], [108.5, -7.5]] };
  const forwarded = async (extra) => { upstream = []; const res = await call('/directions', { body: { ...base, ...extra } }); return { res, sent: upstream[0] ? JSON.parse(upstream[0].init.body) : null }; };

  let { res, sent } = await forwarded({ preference: 'shortest' }); assert.equal(res.status, 200); assert.equal(sent.preference, 'shortest');
  for (const pref of ['fastest', 'recommended']) { ({ sent } = await forwarded({ preference: pref })); assert.equal(sent.preference, pref); } ok('preference: fastest, shortest and recommended are forwarded');
  for (const bad of ['scenic', '', 5, ['shortest'], null]) { ({ res } = await forwarded({ preference: bad })); assert.equal(res.status, 400, JSON.stringify(bad)); } ok('preference outside the 3 values is rejected');

  ({ res, sent } = await forwarded({ options: { avoid_polygons: { type: 'Polygon', coordinates: [good24] } } }));
  assert.equal(res.status, 200); assert.deepEqual(sent.options, { avoid_polygons: { type: 'Polygon', coordinates: [good24] } }); ok('one closed Polygon ring is forwarded unchanged');
  ({ sent } = await forwarded({ options: { avoid_features: ['tollways'], avoid_polygons: { type: 'Polygon', coordinates: [good24] } } })); assert.deepEqual(sent.options.avoid_features, ['tollways']); assert.ok(sent.options.avoid_polygons); ok('avoid_features and avoid_polygons travel together');

  const polyOf = (coordinates, type = 'Polygon') => ({ options: { avoid_polygons: { type, coordinates } } });
  const refused = async (label, extra) => { ({ res } = await forwarded(extra)); assert.equal(res.status, 400, label); assert.equal(upstream.length, 0, label + ' reached upstream'); };
  await refused('MultiPolygon', polyOf([[good24]], 'MultiPolygon')); await refused('type missing', { options: { avoid_polygons: { coordinates: [good24] } } }); ok('MultiPolygon or a missing type is rejected');
  await refused('3 points', polyOf([[[107, -6], [107.1, -6], [107, -6]]])); await refused('41 points', polyOf([ring(107.6, -6.9, 0.013, 40).concat([[107.6, -6.9]])])); ok('polygon with 3 or 41 points is rejected');
  const open = good24.slice(0, 24); await refused('not closed', polyOf([open])); ok('a ring that is not closed is rejected');
  await refused('two rings', polyOf([good24, ring(107.6, -6.9, 0.005)])); ok('only one ring (no holes) is accepted');
  const bad = good24.slice(); bad[3] = [190, -6.9]; await refused('lng out of range', polyOf([bad])); const bad2 = good24.slice(); bad2[5] = [107.6, -95]; await refused('lat out of range', polyOf([bad2])); const bad3 = good24.slice(); bad3[2] = ['107.6', -6.9]; await refused('strings', polyOf([bad3])); ok('polygon with an out-of-range or non-numeric coordinate is rejected');
  await refused('area over the cap', polyOf([ring(107.6, -6.9, 0.09)])); ok('polygon area over 150 km2 is rejected (a 10 km radius circle)');
  ({ res } = await forwarded(polyOf([ring(107.6, -6.9, 0.036)]))); assert.equal(res.status, 200); ok('the largest app size (4 km radius, ~46 km2) is accepted');
  await refused('not an object', { options: { avoid_polygons: [good24] } }); ok('avoid_polygons must be an object');

  ({ res, sent } = await forwarded({ coordinates: [[107, -6], [107.5, -6.5], [108.5, -7.5]], radiuses: [-1, 5000, 350.5] })); assert.equal(res.status, 200); assert.deepEqual(sent.radiuses, [-1, 5000, 350.5]); ok('radiuses: one per coordinate, -1..5000, forwarded');
  await refused('length mismatch', { radiuses: [-1] }); await refused('over 5000', { radiuses: [-1, 5001] }); await refused('below -1', { radiuses: [-2, 100] }); await refused('not numbers', { radiuses: ['a', 100] }); await refused('not an array', { radiuses: 100 }); ok('radiuses of the wrong length, range or type are rejected');

  ({ sent } = await forwarded({ preference: 'shortest', radiuses: [-1, -1], options: { avoid_features: ['tollways', 'highways'], avoid_polygons: { type: 'Polygon', coordinates: [good24] }, avoid_countries: [1], profile_params: { x: 1 } }, language: 'zz' }));
  assert.deepEqual(Object.keys(sent).sort(), ['coordinates', 'instructions', 'instructions_format', 'options', 'preference', 'radiuses']); assert.deepEqual(Object.keys(sent.options).sort(), ['avoid_features', 'avoid_polygons']); ok('unknown option keys are still dropped next to the new ones');
}

console.log(`\n${n} passed`);
