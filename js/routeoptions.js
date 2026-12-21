/**
 * "Pilih rute": several toll-free route options for the owner (docs/superpowers/specs/2026-11-13-pilih-rute-design.md).
 *
 * Pure logic, no DOM. Strategies run in priority order until there are enough distinct, toll-free candidates or the
 * request budget is spent: the base route, the router's other preferences, points beside the route (35/50/65% of the way,
 * both sides), and the owner's "hindari bagian ini" area. A route that touches a toll road is NEVER a candidate.
 */
import { MAP_CONFIG } from './map-config.js';
import { ROUTE_OPTIONS } from './route-options-config.js';
import { fetchRoute } from './routing.js';
import { haversine, distanceToPolyline, bearingDeg } from './geo.js';
import * as G from './geoalg.js';

const TURN_TYPES = new Set(['turn', 'fork', 'roundabout', 'rotary', 'roundabout turn', 'end of road', 'on ramp', 'off ramp', 'merge', 'exit roundabout', 'exit rotary']);
const r3 = (n) => Math.round(n * 1000) / 1000;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const STOP_CODES = new Set(['rate-limit', 'network', 'timeout', 'service']);     // the router is unhappy: stop asking
const SIDE_ORDER = [[0.5, 1], [0.5, -1], [0.35, 1], [0.65, -1], [0.35, -1], [0.65, 1]];   // [fraction, +1 = left of the direction of travel]
const DIVERGE_MIN_M = 300;                                                        // closer than this to the base route = the same road

const turnsOf = (route) => (route.steps || []).filter((s) => TURN_TYPES.has(s.type) || (s.type === 'continue' && s.modifier === 'uturn')).length;

/** Name of the road nearest to `point` among the steps of `route` ('' when none is named). */
function nearestStepName(route, point) {
  let best = null, bestD = Infinity;
  for (const s of route?.steps || []) {
    if (!s.name || !Array.isArray(s.location)) continue;
    const d = haversine(point, { latitude: s.location[0], longitude: s.location[1] });
    if (d < bestD) { bestD = d; best = s.name; }
  }
  return best || '';
}

/** Fraction (0..1) of the way along the line at which `point` lies (nearest vertex: enough for choosing a side). */
function fractionOf(coords, point) {
  const total = G.pathLengthM(coords) || 1;
  let walked = 0, best = 0, bestD = Infinity;
  for (let i = 0; i < coords.length; i++) {
    if (i) walked += haversine({ latitude: coords[i - 1][0], longitude: coords[i - 1][1] }, { latitude: coords[i][0], longitude: coords[i][1] });
    const d = haversine({ latitude: coords[i][0], longitude: coords[i][1] }, point);
    if (d < bestD) { bestD = d; best = walked; }
  }
  return best / total;
}

/** The point of the route nearest to `center`, with the route's bearing there. */
function nearestPointOnRoute(coords, center) {
  let best = null, bestD = Infinity;
  for (const p of G.samplePath(coords, 200)) {
    const d = haversine(p, center);
    if (d < bestD) { bestD = d; best = p; }
  }
  const at = G.pointAtFraction(coords, fractionOf(coords, best)) || { bearing: 0 };
  return { latitude: best.latitude, longitude: best.longitude, bearing: at.bearing };
}

/**
 * @param {{from:{latitude:number,longitude:number}, to:object, fetch?:Function, signal?:AbortSignal, cfg?:object,
 *          avoid?:{center:object, radiusM:number}|null, cache?:Map, existing?:object[], onCandidate?:(c:object)=>void}} o
 * @returns {Promise<{candidates:object[], base:object|null, reason:null|'only-one'|'none'|'area-covers-endpoint'|'all-toll'|'error'|'aborted'|'polygon-rejected'}>}
 */
export async function searchOptions({ from, to, fetch = fetchRoute, signal, cfg = ROUTE_OPTIONS, avoid = null, cache = new Map(), existing = [], onCandidate = () => {} } = {}) {
  const candidates = [];
  const shown = [...existing];                       // everything already on screen: duplicate and ratio checks use it
  let nextId = existing.reduce((m, c) => Math.max(m, Number(/^c(\d+)$/.exec(c.id || '')?.[1] || 0)), 0) + 1;
  let requests = 0, stop = false, aborted = false, polygonRejected = false, tollDropped = 0, lastError = null, baseRoute = null;

  if (avoid && (haversine(from, avoid.center) <= avoid.radiusM || haversine(to, avoid.center) <= avoid.radiusM)) return { candidates, reason: 'area-covers-endpoint', base: null };

  const keyOf = (opts) => JSON.stringify({
    f: [r3(from.latitude), r3(from.longitude)], t: [r3(to.latitude), r3(to.longitude)],
    v: (opts.via || []).map((v) => [r3(v.latitude), r3(v.longitude)]), p: opts.preference || '',
    a: opts.avoidPolygons && avoid ? [r3(avoid.center.latitude), r3(avoid.center.longitude), avoid.radiusM] : null
  });

  /** One router request, with the budget, the abort signal and the cache. null = nothing usable. */
  const ask = async (opts) => {
    if (stop) return null;
    if (signal?.aborted) { aborted = true; stop = true; return null; }
    const key = keyOf(opts);
    if (cache.has(key)) return cache.get(key);
    if (requests >= cfg.maxRequests) { stop = true; return null; }
    requests += 1;
    try {
      const route = await fetch(from, to, { signal, ...opts });
      cache.set(key, route);
      return route;
    } catch (err) {
      if (err?.code === 'aborted' || signal?.aborted) { aborted = true; stop = true; return null; }
      if (err?.code === 'polygon-rejected') { polygonRejected = true; return null; }
      lastError = err;
      if (STOP_CODES.has(err?.code)) stop = true;
      return null;
    }
  };

  /** Accepts a route as a candidate unless it is tolled, a duplicate, or far worse than the best so far. */
  const consider = (route, strategy, label, extra = {}) => {
    if (!route) return null;
    if (route.blockedClasses?.length) { tollDropped += 1; return null; }                        // HARD RULE: toll is never offered
    for (const c of shown) if (G.routeSimilarity(c.route.coords, route.coords, { stepM: cfg.sampleStepM, withinM: cfg.withinM }) >= cfg.dedupe) return null;
    if (shown.length) {
      const bestDur = Math.min(...shown.map((c) => c.durationSeconds)), bestDist = Math.min(...shown.map((c) => c.distanceMeters));
      if (route.durationSeconds > bestDur * cfg.maxDurationRatio || route.distanceMeters > bestDist * cfg.maxDistanceRatio) return null;
    }
    const shortest = shown.every((c) => route.distanceMeters < c.distanceMeters);
    const cand = {
      id: `c${nextId++}`, strategy, route, distanceMeters: route.distanceMeters, durationSeconds: route.durationSeconds, turns: turnsOf(route), via: route.via || [],
      label: typeof label === 'function' ? label(shortest) : label, ...extra
    };
    shown.push(cand); candidates.push(cand); onCandidate(cand);
    return cand;
  };

  const finish = () => {
    let reason = null;
    if (aborted) reason = 'aborted';
    else if (!candidates.length) reason = polygonRejected ? 'polygon-rejected' : tollDropped ? 'all-toll' : lastError ? 'error' : 'none';
    else if (lastError && candidates.length < 2) reason = 'error';
    else if (candidates.length === 1 && !existing.length && !avoid) reason = 'only-one';
    return { candidates, reason, base: baseRoute };
  };

  // the base route: also tells whether the router can take preferences and polygons
  const base = await ask({});
  baseRoute = base;
  if (!base) return finish();
  const supports = base.providerSupports || {};

  if (avoid) {
    const ring = G.circlePolygon(avoid.center, avoid.radiusM, 24);
    const label = `Hindari: ${nearestStepName(base, avoid.center) || 'bagian ini'}`;
    if (supports.avoidPolygons) {
      const route = await ask({ avoidPolygons: [ring] });
      consider(route, 'avoid', label, { avoidPolygons: [ring] });
    } else {
      // no polygons: go round the area through a point beside the route, on the side away from it
      const p = nearestPointOnRoute(base.coords, avoid.center);
      const toArea = (bearingDeg(p, avoid.center) - p.bearing + 360) % 360;
      const dir = toArea > 0 && toArea < 180 ? -1 : 1;                                        // area on the right: go left
      for (const k of [2, 4]) {
        if (stop || candidates.length >= cfg.maxCandidates) break;
        const via = G.offsetPoint(p, (p.bearing + dir * 90 + 360) % 360, Math.max(avoid.radiusM * k, cfg.sideMinM));
        consider(await ask({ via: [via], radiuses: [-1, 5000, -1] }), 'avoid', label);
      }
    }
    return finish();
  }

  consider(base, 'base', 'Utama');
  if (supports.preference) {
    consider(await ask({ preference: 'shortest' }), 'shortest', (isShortest) => (isShortest ? 'Terpendek' : 'Alternatif'));
    if (!stop && candidates.length < cfg.maxCandidates) consider(await ask({ preference: 'recommended' }), 'recommended', 'Disarankan');
  }
  const total = G.pathLengthM(base.coords);
  const d = Math.min(cfg.sideMaxM, Math.max(cfg.sideMinM, cfg.sidePercent * total));
  for (const [fraction, left] of SIDE_ORDER) {
    if (stop || candidates.length >= cfg.maxCandidates) break;
    const p = G.pointAtFraction(base.coords, fraction);
    if (!p) break;
    const via = G.offsetPoint(p, (p.bearing - left * 90 + 360) % 360, d);
    const route = await ask({ via: [via], radiuses: [-1, 5000, -1] });
    const street = route ? nearestStepName(route, via) || nearestStepName(base, p) : '';
    consider(route, 'side', street ? `Via ${street}` : 'Via jalur lain', { via: [via] });
  }
  return finish();
}

/** Where a tap lands on a path: the nearest point of the path (sampled every 100 m) and how far the tap was. null for a path with no length. */
export function nearestOnPath(coords, point) {
  if (!coords || coords.length < 2 || G.pathLengthM(coords) === 0) return null;
  let best = null, bestD = Infinity;
  for (const p of G.samplePath(coords, 100)) {
    const d = haversine(p, point);
    if (d < bestD) { bestD = d; best = p; }
  }
  return { point: { latitude: best.latitude, longitude: best.longitude }, distanceM: distanceToPolyline(point, coords) };
}

/**
 * Up to `max` points (>= `minSpreadM` apart) that let the router reproduce the candidate. A stretch of the candidate is
 * "explained" when it lies on the base route (the router goes there by default) or near the line through the stops chosen so far.
 * Each round takes the stretch that is still least explained (like Douglas-Peucker), so the stops spread over the real
 * detours instead of piling up on one wide bump. Returned in order along the candidate.
 */
export function pickVia(candidateRoute, baseRoute, { max = 3, minSpreadM = 5000 } = {}) {
  const coords = candidateRoute?.coords;
  if (!coords?.length || !baseRoute?.coords?.length) return [];
  const spread = Math.min(minSpreadM, G.pathLengthM(coords) / 4);            // a short route cannot hold stops 5 km apart
  const samples = G.samplePath(coords, 200).map((p, i) => ({ p, i, dBase: distanceToPolyline(p, baseRoute.coords) }));
  const first = [samples[0].p.latitude, samples[0].p.longitude], last = [samples[samples.length - 1].p.latitude, samples[samples.length - 1].p.longitude];
  const chosen = [];
  for (let k = 0; k < max; k++) {
    const line = [first, ...chosen.map((c) => [c.p.latitude, c.p.longitude]), last];
    let best = null;
    for (const s of samples) {
      if (chosen.some((c) => haversine(c.p, s.p) < spread)) continue;
      s.err = Math.min(s.dBase, distanceToPolyline(s.p, line));
      if (!best || s.err > best.err) best = s;
    }
    if (!best || best.err < DIVERGE_MIN_M) break;
    chosen.push(best);
    chosen.sort((a, b) => a.i - b.i);
  }
  return chosen.map((c) => ({ latitude: r6(c.p.latitude), longitude: r6(c.p.longitude) }));
}

/**
 * The route the owner is about to put on everyone: recomputed once through the picked stops and scanned for toll AGAIN.
 * A tolled result is refused and no route is handed back. Never throws.
 */
export async function verifyChoice({ from, to, candidate, base, fetch = fetchRoute, signal, cfg = ROUTE_OPTIONS }) {
  const via = pickVia(candidate.route, base, { max: MAP_CONFIG.routing.maxVia ?? 3, minSpreadM: cfg.viaSpreadM });
  const opts = { signal, via };
  if (candidate.avoidPolygons) opts.avoidPolygons = candidate.avoidPolygons;      // keep going round the area the owner pointed at
  let route;
  try { route = await fetch(from, to, opts); }
  catch (error) { return { ok: false, reason: error?.code === 'no-route' || error?.code === 'no-route-toll-free' ? 'no-route' : 'error', error }; }
  if (route.blockedClasses?.length) return { ok: false, reason: 'toll' };
  return { ok: true, route, via, similarity: G.routeSimilarity(candidate.route.coords, route.coords, { stepM: cfg.sampleStepM, withinM: cfg.withinM }) };
}
