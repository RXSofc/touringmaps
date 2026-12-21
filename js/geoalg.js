/**
 * Geometry primitives for route options (js/routeoptions.js). Pure functions, no DOM, no network.
 * Points are {latitude, longitude}; lines are [lat, lng][] (the shape routes come in); polygon rings are [lng, lat][] (GeoJSON).
 */
import { haversine, bearingDeg, distanceToPolyline } from './geo.js';

const EARTH_M = 6371008.8;
const M_PER_DEG = (EARTH_M * Math.PI) / 180;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const pt = (c) => ({ latitude: c[0], longitude: c[1] });

/** The point `distanceM` away from `from` along compass `bearingDeg`. */
export function offsetPoint(from, bearing, distanceM) {
  const d = distanceM / EARTH_M, t = rad(bearing), p1 = rad(from.latitude), l1 = rad(from.longitude);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { latitude: deg(p2), longitude: ((deg(l2) + 540) % 360) - 180 };
}

export function pathLengthM(coords) {
  let sum = 0;
  for (let i = 1; i < (coords?.length || 0); i++) sum += haversine(pt(coords[i - 1]), pt(coords[i]));
  return sum;
}

/** Where `distance` metres along the line is, with the bearing of the segment there. null for a line with no length. */
function pointAtDistance(coords, distance) {
  let walked = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = pt(coords[i - 1]), b = pt(coords[i]);
    const seg = haversine(a, b);
    if (seg === 0) continue;
    if (walked + seg >= distance || i === coords.length - 1) {
      const t = Math.min(1, Math.max(0, (distance - walked) / seg));
      return { latitude: a.latitude + (b.latitude - a.latitude) * t, longitude: a.longitude + (b.longitude - a.longitude) * t, bearing: bearingDeg(a, b) };
    }
    walked += seg;
  }
  return null;
}

/** The point at `fraction` (0..1) of the line's length, with the line's bearing there. */
export function pointAtFraction(coords, fraction) {
  if (!coords || coords.length < 2) return null;
  return pointAtDistance(coords, Math.min(1, Math.max(0, fraction)) * pathLengthM(coords));
}

/** Points every `stepM` metres along the line, always including the first and the exact last point. */
export function samplePath(coords, stepM) {
  if (!coords || !coords.length) return [];
  if (coords.length === 1) return [pt(coords[0])];
  const total = pathLengthM(coords);
  const out = [];
  for (let d = 0; d <= total + 1e-6; d += stepM) {
    const p = pointAtDistance(coords, Math.min(d, total));
    if (p) out.push({ latitude: p.latitude, longitude: p.longitude });
  }
  const last = pt(coords[coords.length - 1]), tail = out[out.length - 1];
  if (!tail || haversine(tail, last) > 1) out.push(last);
  return out;
}

/** A closed ring [lng, lat][] approximating a circle (first point = last point). */
export function circlePolygon(center, radiusM, sides = 24) {
  const ring = [];
  for (let i = 0; i < sides; i++) { const p = offsetPoint(center, (360 * i) / sides, radiusM); ring.push([p.longitude, p.latitude]); }
  ring.push([...ring[0]]);
  return ring;
}

/** Area of a ring [lng, lat][] in km2 (local flat projection: fine for areas of a few km). */
export function polygonAreaKm2(ring) {
  if (!ring || ring.length < 4) return 0;
  const [lng0, lat0] = ring[0], k = Math.cos(rad(lat0));
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const x1 = (ring[i][0] - lng0) * k * M_PER_DEG, y1 = (ring[i][1] - lat0) * M_PER_DEG;
    const x2 = (ring[i + 1][0] - lng0) * k * M_PER_DEG, y2 = (ring[i + 1][1] - lat0) * M_PER_DEG;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2 / 1e6;
}

const shareWithin = (x, y, stepM, withinM) => {
  const samples = samplePath(x, stepM);
  if (!samples.length || !y?.length) return 0;
  return samples.filter((s) => distanceToPolyline(s, y) <= withinM).length / samples.length;
};

/** 0..1: how much of each route lies within `withinM` of the other (sampled every `stepM`); the smaller direction wins. */
export function routeSimilarity(a, b, { stepM = 200, withinM = 100 } = {}) {
  if (!a?.length || !b?.length) return 0;
  return Math.min(shareWithin(a, b, stepM, withinM), shareWithin(b, a, stepM, withinM));
}

export function isDuplicate(a, b, threshold = 0.8) { return routeSimilarity(a, b) >= threshold; }
