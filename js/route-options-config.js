/**
 * Numbers for "Pilih rute" (docs/superpowers/specs/2026-11-13-pilih-rute-design.md). A plain object so tests can tune it.
 * Kept out of js/map-config.js on purpose: that file holds your own keys and addresses, and updates must never overwrite it.
 */
export const ROUTE_OPTIONS = {
  maxCandidates: 4, maxRequests: 8,
  dedupe: 0.8, sampleStepM: 200, withinM: 100,          // two routes are the same when >= 80% of the samples (every 200 m) lie within 100 m of the other
  maxDurationRatio: 1.6, maxDistanceRatio: 1.5,         // drop options much slower / longer than the best ones
  sideFractions: [0.35, 0.5, 0.65], sideMinM: 1500, sideMaxM: 25000, sidePercent: 0.12,   // side points: 12% of the route length, clamped
  farKm: 150, nearKm: 30,                               // beyond / under these lengths the strategy adapts
  viaSpreadM: 5000, similarityWarn: 0.7,                // a chosen route is carried by <= 3 stops >= 5 km apart; below 70% similarity the owner is warned
  avoidRadiiM: [500, 1500, 4000],                       // "hindari bagian ini": small / medium / large
  avoidTapMaxM: 2000,                                   // a tap further than this from the selected route is not "on the route"
  colors: ['#1F6FEB', '#D98E04', '#0E9F8E', '#7A3FC9']  // never red: red means toll
};
