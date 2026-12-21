/**
 * Tiny Cloudflare Worker that sits between the app and OpenRouteService.
 *
 *  - the ORS API key lives here as a secret (ORS_API_KEY), never in the browser or the GitHub repo
 *  - only POST /directions from your own site (ALLOWED_ORIGINS) is accepted
 *  - the request body is rebuilt from a whitelist: 2..5 coordinates, the three avoid features, nothing else,
 *    so nobody can use your key for matrix / isochrone / export calls or oversized jobs
 *
 * Deploy: see docs/ROUTING.md (wrangler deploy, then `wrangler secret put ORS_API_KEY`).
 */
// api.openrouteservice.org is deprecated and shut down; the same keys work on api.heigit.org
const UPSTREAM = 'https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson';
const AVOID = new Set(['tollways', 'highways', 'ferries']);
const PREFERENCES = new Set(['fastest', 'shortest', 'recommended']);
const MAX_BODY = 4096;                 // the largest valid body (5 points + a 40-point polygon) is ~1.8 KB
const POLYGON_POINTS = [4, 40];        // a closed ring: 24 sides = 25 points
const POLYGON_MAX_KM2 = 150;           // the app's largest area is a 4 km radius circle (~46 km2)

const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** Area of a ring [lng, lat][] in km2 (flat local projection: fine for the few km this is used for). */
function ringAreaKm2(ring) {
  const [lng0, lat0] = ring[0], k = Math.cos((lat0 * Math.PI) / 180), m = 111194.9;
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = (ring[i][0] - lng0) * k * m, y1 = (ring[i][1] - lat0) * m, x2 = (ring[i + 1][0] - lng0) * k * m, y2 = (ring[i + 1][1] - lat0) * m;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2 / 1e6;
}

/** One closed Polygon ring, 4-40 valid [lng, lat] points, no holes, a limited area. Returns the clean ring or an error string. */
function checkPolygon(poly) {
  const err = 'options.avoid_polygons: one closed Polygon ring of 4 to 40 points and a small area';
  if (!poly || typeof poly !== 'object' || Array.isArray(poly) || poly.type !== 'Polygon') return err;
  if (!Array.isArray(poly.coordinates) || poly.coordinates.length !== 1 || !Array.isArray(poly.coordinates[0])) return err;
  const ring = poly.coordinates[0];
  if (ring.length < POLYGON_POINTS[0] || ring.length > POLYGON_POINTS[1]) return err;
  const clean = [];
  for (const p of ring) {
    if (!Array.isArray(p) || p.length !== 2 || !num(p[0], -180, 180) || !num(p[1], -90, 90)) return err;
    clean.push([p[0], p[1]]);
  }
  if (clean[0][0] !== clean[clean.length - 1][0] || clean[0][1] !== clean[clean.length - 1][1]) return err;
  if (ringAreaKm2(clean) > POLYGON_MAX_KM2) return err;
  return clean;
}

/** Returns a clean ORS body, or a string describing what is wrong. */
export function sanitize(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'body must be a JSON object';
  const c = input.coordinates;
  if (!Array.isArray(c) || c.length < 2 || c.length > 5) return 'coordinates: 2 to 5 points';
  const coordinates = [];
  for (const p of c) {
    if (!Array.isArray(p) || p.length < 2 || !num(p[0], -180, 180) || !num(p[1], -90, 90)) return 'coordinates: [lng, lat] numbers';
    coordinates.push([p[0], p[1]]);
  }
  const body = { coordinates, instructions: input.instructions !== false, instructions_format: 'text' };
  if (Array.isArray(input.extra_info)) body.extra_info = input.extra_info.filter((x) => x === 'tollways' || x === 'waytype');
  if ('preference' in input) {
    if (!PREFERENCES.has(input.preference)) return 'preference: fastest, shortest or recommended';
    body.preference = input.preference;
  }
  const options = {};
  const avoid = input.options?.avoid_features;
  if (avoid !== undefined) {
    if (!Array.isArray(avoid) || avoid.length > 3 || !avoid.every((a) => AVOID.has(a))) return 'options.avoid_features: tollways, highways, ferries only';
    if (avoid.length) options.avoid_features = [...new Set(avoid)];
  }
  if (input.options && input.options.avoid_polygons !== undefined) {
    const ring = checkPolygon(input.options.avoid_polygons);
    if (typeof ring === 'string') return ring;
    options.avoid_polygons = { type: 'Polygon', coordinates: [ring] };
  }
  if (Object.keys(options).length) body.options = options;
  if ('radiuses' in input) {
    const r = input.radiuses;
    if (!Array.isArray(r) || r.length !== coordinates.length || !r.every((v) => num(v, -1, 5000))) return 'radiuses: one number from -1 to 5000 per coordinate';
    body.radiuses = [...r];
  }
  return body;
}

function corsHeaders(origin, env) {
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = !allowed.length || allowed.includes('*') || allowed.includes(origin);
  const h = { 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
  if (ok && origin) h['Access-Control-Allow-Origin'] = origin;
  return { ok, headers: h };
}

const json = (status, obj, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: cors.ok ? 204 : 403, headers: cors.headers });
    if (url.pathname !== '/directions') return json(404, { error: 'not found' }, cors.headers);
    if (request.method !== 'POST') return json(405, { error: 'POST only' }, cors.headers);
    if (!cors.ok) return json(403, { error: 'origin not allowed' });
    if (!env.ORS_API_KEY) return json(500, { error: 'ORS_API_KEY is not set on this worker' }, cors.headers);

    const text = await request.text();
    if (text.length > MAX_BODY) return json(413, { error: 'body too large' }, cors.headers);
    let parsed;
    try { parsed = JSON.parse(text); } catch { return json(400, { error: 'invalid JSON' }, cors.headers); }
    const body = sanitize(parsed);
    if (typeof body === 'string') return json(400, { error: body }, cors.headers);

    let res;
    try {
      res = await fetch(UPSTREAM, {
        method: 'POST',
        headers: { Authorization: env.ORS_API_KEY, 'Content-Type': 'application/json', Accept: 'application/geo+json, application/json' },
        body: JSON.stringify(body)
      });
    } catch {
      return json(502, { error: 'upstream unreachable' }, cors.headers);
    }
    // pass status and body through as they are: the app understands ORS error codes (2009/2010 = no route, 429 = rate limit)
    return new Response(await res.text(), { status: res.status, headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store', ...cors.headers } });
  }
};
