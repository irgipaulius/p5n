/** Adaptive world coverage: Germany-origin spiral with density-based step sizing.

 * Park4Night `lieuxGetFilter` returns the nearest ≤100 places. With a large archive,
 * wire===100 often means "all already known". Step + densify key off NEW rows ingested,
 * not wire count — so we skip cached clusters and slow only when a probe yields ~100 new pins.
 */

export interface Cell {
  id: string;
  lat: number;
  lng: number;
}

export interface SamplePoint {
  lat: number;
  lng: number;
}

export interface SweepState {
  rKm: number;
  theta: number;
  stepKm: number;
}

const WORLD_LAT_MIN = -55;
const WORLD_LAT_MAX = 72;
const WORLD_LNG_MIN = -180;
const WORLD_LNG_MAX = 179;
const WORLD_STEP = 1;

/** Germany — spiral origin for useful data first. */
export const GAP_SPIRAL_ORIGIN = { lat: 51.0, lng: 10.0 };

/** Adaptive step bounds (km). Slow only when ~100 NEW pins land; archived areas jump farther. */
export const STEP_KM_MIN = 10;
export const STEP_KM_MAX = 130;
export const STEP_KM_INITIAL = 28;
/** Stop once the spiral radius covers the whole land mask. */
export const SWEEP_R_MAX_KM = 22_000;
/** How many spiral walk jobs may sit pending (subdivisions are separate). */
export const SPIRAL_FRONTIER = 3;
/** Max recursive densify depth when a probe yields ~100 NEW pins. */
export const MAX_SUBDIVIDE_DEPTH = 6;

export const FILTER_CAP = 100;
export const CELL_RADIUS_KM = 55;
/** Skip re-probes within this radius of a dry (0-new) query. */
export const MERGE_RADIUS_KM = 22;
export const PIN_GRID_DENSITY_THRESHOLD = 50;

/** @deprecated kept for legacy Europe/full pass helpers */
export const GAP_SPIRAL_STEP = 0.25;
/** @deprecated */
export const GAP_HALF_DEG = 0.125;

const EARTH_KM_PER_DEG_LAT = 111.32;

// ── World / Europe static grids (legacy full / new passes) ──────────────────

export function buildWorldGrid(step = WORLD_STEP): Cell[] {
  const cells: Cell[] = [];
  for (let lat = WORLD_LAT_MIN; lat <= WORLD_LAT_MAX; lat += step) {
    for (let lng = WORLD_LNG_MIN; lng <= WORLD_LNG_MAX; lng += step) {
      cells.push({ id: `${lat.toFixed(2)}:${lng.toFixed(2)}`, lat, lng });
    }
  }
  return cells;
}

export function worldGridCellCount(step = WORLD_STEP): number {
  const latSteps = Math.floor((WORLD_LAT_MAX - WORLD_LAT_MIN) / step) + 1;
  const lngSteps = Math.floor((WORLD_LNG_MAX - WORLD_LNG_MIN) / step) + 1;
  return latSteps * lngSteps;
}

export function worldGridCellAt(index: number, step = WORLD_STEP): Cell | null {
  const latSteps = Math.floor((WORLD_LAT_MAX - WORLD_LAT_MIN) / step) + 1;
  const lngSteps = Math.floor((WORLD_LNG_MAX - WORLD_LNG_MIN) / step) + 1;
  const total = latSteps * lngSteps;
  if (index < 0 || index >= total) return null;
  const latIdx = Math.floor(index / lngSteps);
  const lngIdx = index % lngSteps;
  const lat = WORLD_LAT_MIN + latIdx * step;
  const lng = WORLD_LNG_MIN + lngIdx * step;
  return { id: `${lat.toFixed(2)}:${lng.toFixed(2)}`, lat, lng };
}

export function buildEuropeGrid(step = 1): Cell[] {
  const cells: Cell[] = [];
  for (let lat = 35; lat <= 72; lat += step) {
    for (let lng = -12; lng <= 45; lng += step) {
      cells.push({ id: `${lat.toFixed(2)}:${lng.toFixed(2)}`, lat, lng });
    }
  }
  return cells;
}

export function isPass1EuropeCell(lat: number, lng: number): boolean {
  return lat >= 35 && lat <= 72 && lng >= -12 && lng <= 45;
}

// ── Land / ocean mask ──────────────────────────────────────────────────────

/** Continental + major-island boxes (coastal margin applied in isLikelyLandCell). */
const ROUGH_LAND_BOXES: ReadonlyArray<{
  latMin: number;
  latMax: number;
  lngMin: number;
  lngMax: number;
}> = [
  // Europe + Turkey + European Russia (Atlantic carve-outs below)
  { latMin: 36, latMax: 71, lngMin: -10, lngMax: 40 },
  { latMin: 41, latMax: 62, lngMin: 40, lngMax: 60 },
  // UK / Ireland
  { latMin: 49.5, latMax: 61, lngMin: -11, lngMax: 2 },
  // Iceland
  { latMin: 63, latMax: 67, lngMin: -25, lngMax: -13 },
  // North Africa rim
  { latMin: 30, latMax: 38, lngMin: -10, lngMax: 35 },
  // Sub-Saharan Africa
  { latMin: -35, latMax: 30, lngMin: -18, lngMax: 42 },
  // Madagascar
  { latMin: -26, latMax: -12, lngMin: 43, lngMax: 51 },
  // Canaries / Madeira / Azores / Cape Verde
  { latMin: 27, latMax: 30, lngMin: -19, lngMax: -13 },
  { latMin: 32, latMax: 33.5, lngMin: -18, lngMax: -16 },
  { latMin: 36.5, latMax: 40, lngMin: -32, lngMax: -24 },
  { latMin: 14, latMax: 18, lngMin: -26, lngMax: -22 },
  // Middle East + Arabia + Central Asia
  { latMin: 12, latMax: 42, lngMin: 34, lngMax: 75 },
  // South / SE / East Asia
  { latMin: -10, latMax: 55, lngMin: 68, lngMax: 145 },
  // Japan / Korea / Sakhalin
  { latMin: 30, latMax: 50, lngMin: 128, lngMax: 146 },
  // Eastern Russia / Siberia land belt
  { latMin: 50, latMax: 72, lngMin: 60, lngMax: 180 },
  { latMin: 42, latMax: 55, lngMin: 110, lngMax: 145 },
  // Indonesia / PNG / Philippines
  { latMin: -12, latMax: 20, lngMin: 95, lngMax: 151 },
  // Australia
  { latMin: -44, latMax: -10, lngMin: 112, lngMax: 154 },
  // New Zealand + Tasmania fringe
  { latMin: -48, latMax: -34, lngMin: 166, lngMax: 179 },
  { latMin: -44, latMax: -40, lngMin: 144, lngMax: 149 },
  // North America
  { latMin: 24, latMax: 72, lngMin: -168, lngMax: -52 },
  // Alaska / Aleutians
  { latMin: 51, latMax: 72, lngMin: -180, lngMax: -130 },
  // Central America + Caribbean islands
  { latMin: 7, latMax: 28, lngMin: -98, lngMax: -59 },
  { latMin: 10, latMax: 27, lngMin: -86, lngMax: -59 },
  // South America
  { latMin: -56, latMax: 13, lngMin: -82, lngMax: -34 },
  // Greenland
  { latMin: 59, latMax: 84, lngMin: -75, lngMax: -10 },
  // Hawaii
  { latMin: 18.5, latMax: 22.5, lngMin: -161, lngMax: -154 },
  // Falklands / South Georgia fringe
  { latMin: -53, latMax: -51, lngMin: -61, lngMax: -57 },
];

/** Open-water rectangles carved out of the land boxes (saves wasted filter calls). */
const OCEAN_HOLES: ReadonlyArray<{
  latMin: number;
  latMax: number;
  lngMin: number;
  lngMax: number;
}> = [
  // Mid-Atlantic west of Iberia / France
  { latMin: 35, latMax: 50, lngMin: -20, lngMax: -10 },
  // Bay of Biscay deep
  { latMin: 43.5, latMax: 47, lngMin: -8, lngMax: -3.5 },
  // Western Med open water
  { latMin: 36.5, latMax: 42, lngMin: 1, lngMax: 8 },
  // Central / Eastern Med
  { latMin: 32, latMax: 36, lngMin: 10, lngMax: 30 },
  { latMin: 35, latMax: 40, lngMin: 15, lngMax: 28 },
  // Adriatic center
  { latMin: 41.5, latMax: 44.5, lngMin: 14.5, lngMax: 17.5 },
  // Black Sea
  { latMin: 41.5, latMax: 46.5, lngMin: 30, lngMax: 40 },
  // Caspian
  { latMin: 37, latMax: 46, lngMin: 48, lngMax: 54 },
  // Baltic open water
  { latMin: 55, latMax: 60, lngMin: 17, lngMax: 22 },
  // North Sea center
  { latMin: 54, latMax: 58, lngMin: 1, lngMax: 6 },
  // Hudson Bay
  { latMin: 51, latMax: 63, lngMin: -95, lngMax: -77 },
  // Gulf of Mexico open
  { latMin: 22, latMax: 28, lngMin: -95, lngMax: -85 },
  // Caribbean open water
  { latMin: 12, latMax: 18, lngMin: -78, lngMax: -68 },
  // Arabian Sea open
  { latMin: 10, latMax: 20, lngMin: 58, lngMax: 68 },
  // Bay of Bengal open
  { latMin: 8, latMax: 18, lngMin: 85, lngMax: 92 },
  // South China Sea open
  { latMin: 8, latMax: 16, lngMin: 112, lngMax: 118 },
  // Great Australian Bight
  { latMin: -38, latMax: -34, lngMin: 125, lngMax: 135 },
];

function inBox(
  lat: number,
  lng: number,
  box: { latMin: number; latMax: number; lngMin: number; lngMax: number },
  margin = 0,
): boolean {
  return (
    lat >= box.latMin - margin &&
    lat <= box.latMax + margin &&
    lng >= box.lngMin - margin &&
    lng <= box.lngMax + margin
  );
}

/** True for land/coast cells worth querying. Ocean holes are rejected even inside continents. */
export function isLikelyLandCell(lat: number, lng: number, margin = 0.35): boolean {
  if (lat < WORLD_LAT_MIN - 1 || lat > WORLD_LAT_MAX + 1) return false;

  // Normalize lng into [-180, 180)
  let lon = lng;
  if (lon >= 180) lon -= 360;
  if (lon < -180) lon += 360;

  if (lat < -40) {
    const inSouthAmerica = lat >= -56 && lon >= -82 && lon <= -34;
    const inNz = lat >= -48 && lon >= 166;
    const inFalklands = lat >= -53 && lat <= -51 && lon >= -61 && lon <= -57;
    const inTas = lat >= -44 && lat <= -40 && lon >= 144 && lon <= 149;
    if (!inSouthAmerica && !inNz && !inFalklands && !inTas) return false;
  }

  for (const hole of OCEAN_HOLES) {
    if (inBox(lat, lon, hole, -0.15)) return false;
  }

  for (const box of ROUGH_LAND_BOXES) {
    if (inBox(lat, lon, box, margin)) return true;
  }
  return false;
}

export function worldGridLandCellCount(step = WORLD_STEP): number {
  let n = 0;
  const total = worldGridCellCount(step);
  for (let i = 0; i < total; i++) {
    const cell = worldGridCellAt(i, step);
    if (cell && isLikelyLandCell(cell.lat, cell.lng)) n += 1;
  }
  return n;
}

// ── Geometry helpers ───────────────────────────────────────────────────────

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function roundPoint(p: SamplePoint): SamplePoint {
  return { lat: Math.round(p.lat * 1e5) / 1e5, lng: Math.round(p.lng * 1e5) / 1e5 };
}

export function offsetLatLng(lat: number, lng: number, northKm: number, eastKm: number): SamplePoint {
  const dLat = northKm / EARTH_KM_PER_DEG_LAT;
  const cos = Math.cos((lat * Math.PI) / 180);
  const dLng = eastKm / (EARTH_KM_PER_DEG_LAT * Math.max(0.2, cos));
  let outLng = lng + dLng;
  if (outLng > 180) outLng -= 360;
  if (outLng < -180) outLng += 360;
  return roundPoint({ lat: lat + dLat, lng: outLng });
}

/** Farthest returned pin distance — equals effective coverage when wire === 100. */
export function farthestPlaceKm(
  centerLat: number,
  centerLng: number,
  places: ReadonlyArray<{ latitude?: string | number; longitude?: string | number }>,
): number | null {
  let max = 0;
  let any = false;
  for (const p of places) {
    const la = Number(p.latitude);
    const lo = Number(p.longitude);
    if (!Number.isFinite(la) || !Number.isFinite(lo)) continue;
    const d = haversineKm(centerLat, centerLng, la, lo);
    if (d > max) max = d;
    any = true;
  }
  return any ? max : null;
}

/**
 * Adaptive step from NEW pins ingested (not wire count).
 * ~100 new → slow + densify. 0 new (already archived) → jump ahead.
 */
export function stepKmFromResult(newCount: number, farthestKm: number | null): number {
  if (newCount >= FILTER_CAP) {
    const r = farthestKm != null && farthestKm > 0 ? farthestKm : 12;
    return clamp(r * 0.75, STEP_KM_MIN, 22);
  }
  if (newCount <= 0) return STEP_KM_MAX;
  if (newCount < 5) return 95;
  if (newCount < 15) return 70;
  if (newCount < 40) return 48;
  if (newCount < 70) return 34;
  if (newCount < 90) return 24;
  return 16;
}

/** Merge a new observation into the walker step (100-new snaps down immediately). */
export function mergeSweepStep(prevKm: number, observedKm: number, newSaturated: boolean): number {
  if (newSaturated) return clamp(Math.min(prevKm, observedKm), STEP_KM_MIN, STEP_KM_MAX);
  // Bias toward larger steps when leaving archived ground.
  const blended = prevKm * 0.35 + observedKm * 0.65;
  return clamp(blended, STEP_KM_MIN, STEP_KM_MAX);
}

export function initialSweepState(): SweepState {
  return { rKm: 0, theta: 0, stepKm: STEP_KM_INITIAL };
}

/** Advance Archimedean spiral by one step; returns next lat/lng or null when done. */
export function advanceSweep(
  state: SweepState,
  origin = GAP_SPIRAL_ORIGIN,
): { point: SamplePoint; state: SweepState } | null {
  let { rKm, theta, stepKm } = state;
  stepKm = clamp(stepKm, STEP_KM_MIN, STEP_KM_MAX);

  if (rKm <= 0) {
    // First point is the origin itself.
    return {
      point: roundPoint({ lat: origin.lat, lng: origin.lng }),
      state: { rKm: stepKm, theta: 0, stepKm },
    };
  }

  // Guard against runaway loops when skipping ocean.
  for (let i = 0; i < 50_000; i++) {
    if (rKm > SWEEP_R_MAX_KM) return null;

    const ang = theta;
    const north = rKm * Math.cos(ang);
    const east = rKm * Math.sin(ang);
    const point = offsetLatLng(origin.lat, origin.lng, north, east);

    const arc = stepKm / Math.max(rKm, stepKm);
    let nextTheta = theta + arc;
    let nextR = rKm;
    if (nextTheta >= Math.PI * 2) {
      nextTheta -= Math.PI * 2;
      nextR += stepKm;
    }

    const next: SweepState = { rKm: nextR, theta: nextTheta, stepKm };

    if (
      point.lat >= WORLD_LAT_MIN - 0.5 &&
      point.lat <= WORLD_LAT_MAX + 0.5 &&
      isLikelyLandCell(point.lat, point.lng)
    ) {
      return { point, state: next };
    }

    // Ocean / out-of-bounds: advance without querying.
    rKm = nextR;
    theta = nextTheta;
  }
  return null;
}

/** Estimate remaining work for UI (queries ≈ area / step²). */
export function estimateSweepTotal(stepKm = STEP_KM_INITIAL): number {
  const area = Math.PI * SWEEP_R_MAX_KM * SWEEP_R_MAX_KM;
  const cell = Math.max(stepKm, 8) * Math.max(stepKm, 8);
  return Math.ceil(area / cell);
}

/** Half-degree equivalent of a km step (for payload / sample radius). */
export function halfDegForStepKm(stepKm: number, lat: number): number {
  const kmPerDegLng = EARTH_KM_PER_DEG_LAT * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const deg = stepKm / Math.min(EARTH_KM_PER_DEG_LAT, kmPerDegLng);
  return clamp(deg / 2, 0.01, 0.5);
}

/** MCP-style cardinal rings — used when the walk step is large enough to need fill-in. */
export function samplePointsForCell(lat: number, lon: number, radiusKm: number): SamplePoint[] {
  const points: SamplePoint[] = [{ lat, lng: lon }];

  if (radiusKm < 12) return points.map(roundPoint);

  const kmPerDegLat = EARTH_KM_PER_DEG_LAT;
  const kmPerDegLon = EARTH_KM_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

  let rings: number[];
  if (radiusKm < 28) rings = [0.55];
  else if (radiusKm < 55) rings = [0.4, 0.75];
  else rings = [0.33, 0.6, 0.85];

  for (const pct of rings) {
    const offsetKm = radiusKm * pct;
    const dLat = offsetKm / kmPerDegLat;
    const dLon = offsetKm / Math.max(0.2, kmPerDegLon);
    points.push(
      { lat: lat + dLat, lng: lon },
      { lat: lat - dLat, lng: lon },
      { lat, lng: lon + dLon },
      { lat, lng: lon - dLon },
    );
  }

  return points.map(roundPoint);
}

/** Four child centers around a cap-hit, spaced by observed coverage. */
export function subdivisionPointsKm(lat: number, lng: number, offsetKm: number): SamplePoint[] {
  const o = clamp(offsetKm, 1.2, 12);
  return [
    offsetLatLng(lat, lng, o, o),
    offsetLatLng(lat, lng, o, -o),
    offsetLatLng(lat, lng, -o, o),
    offsetLatLng(lat, lng, -o, -o),
  ];
}

/** @deprecated prefer subdivisionPointsKm */
export function subdivisionPoints(lat: number, lng: number, halfDeg: number): SamplePoint[] {
  const q = halfDeg / 2;
  return [
    { lat: lat + q, lng: lng + q },
    { lat: lat + q, lng: lng - q },
    { lat: lat - q, lng: lng + q },
    { lat: lat - q, lng: lng - q },
  ].map(roundPoint);
}

/** Legacy fixed spiral (unused by adaptive walker — kept for any old callers). */
let gapSpiralCache: Cell[] | null = null;
let gapSpiralCacheKey = "";

export function getWorldGapSpiralOrder(
  centerLat = GAP_SPIRAL_ORIGIN.lat,
  centerLng = GAP_SPIRAL_ORIGIN.lng,
  step = GAP_SPIRAL_STEP,
): Cell[] {
  const key = `${centerLat}:${centerLng}:${step}:all-land`;
  if (gapSpiralCache && gapSpiralCacheKey === key) return gapSpiralCache;

  const cells: Cell[] = [];
  for (let i = 0; i < worldGridCellCount(step); i++) {
    const cell = worldGridCellAt(i, step);
    if (!cell || !isLikelyLandCell(cell.lat, cell.lng)) continue;
    cells.push(cell);
  }
  cells.sort((a, b) => {
    const da = haversineKm(centerLat, centerLng, a.lat, a.lng);
    const db = haversineKm(centerLat, centerLng, b.lat, b.lng);
    if (Math.abs(da - db) > 0.01) return da - db;
    return a.lat - b.lat || a.lng - b.lng;
  });
  gapSpiralCache = cells;
  gapSpiralCacheKey = key;
  return cells;
}

export function worldGapSpiralCellAt(
  index: number,
  centerLat = GAP_SPIRAL_ORIGIN.lat,
  centerLng = GAP_SPIRAL_ORIGIN.lng,
): Cell | null {
  return getWorldGapSpiralOrder(centerLat, centerLng)[index] ?? null;
}

export function worldGapSpiralCellCount(
  centerLat = GAP_SPIRAL_ORIGIN.lat,
  centerLng = GAP_SPIRAL_ORIGIN.lng,
): number {
  return getWorldGapSpiralOrder(centerLat, centerLng).length;
}
