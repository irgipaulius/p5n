/** World grid + MCP-style sample points for gap-fill discovery. */

export interface Cell {
  id: string;
  lat: number;
  lng: number;
}

export interface SamplePoint {
  lat: number;
  lng: number;
}

const WORLD_LAT_MIN = -55;
const WORLD_LAT_MAX = 72;
const WORLD_LNG_MIN = -180;
const WORLD_LNG_MAX = 179;
const WORLD_STEP = 1;
/** World-gap spiral: 0.25° (~28 km) for narrow map steps. */
export const GAP_SPIRAL_STEP = 0.25;
export const GAP_HALF_DEG = 0.125;

/** ~1° worldwide grid for gap-fill pass. */
export function buildWorldGrid(step = WORLD_STEP): Cell[] {
  const cells: Cell[] = [];
  for (let lat = WORLD_LAT_MIN; lat <= WORLD_LAT_MAX; lat += step) {
    for (let lng = WORLD_LNG_MIN; lng <= WORLD_LNG_MAX; lng += step) {
      const id = `${lat.toFixed(2)}:${lng.toFixed(2)}`;
      cells.push({ id, lat, lng });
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

/** Rough continental boxes for 1° world-gap — skips open ocean (not exhaustive). */
const ROUGH_LAND_BOXES: ReadonlyArray<{
  latMin: number;
  latMax: number;
  lngMin: number;
  lngMax: number;
}> = [
  // Europe, Turkey, W Russia, North Africa rim (not mid-Atlantic — Iceland/Greenland separate)
  { latMin: 34, latMax: 62, lngMin: -10, lngMax: 60 },
  // Sub-Saharan Africa
  { latMin: -35, latMax: 34, lngMin: -18, lngMax: 52 },
  // North America
  { latMin: 15, latMax: 72, lngMin: -170, lngMax: -52 },
  // Central America + Caribbean
  { latMin: -5, latMax: 28, lngMin: -98, lngMax: -60 },
  // South America
  { latMin: -55, latMax: 12, lngMin: -82, lngMax: -34 },
  // Middle East + Central Asia
  { latMin: 12, latMax: 42, lngMin: 25, lngMax: 75 },
  // South / SE / East Asia
  { latMin: -10, latMax: 55, lngMin: 68, lngMax: 145 },
  // Japan, Korea, eastern Russia
  { latMin: 30, latMax: 72, lngMin: 128, lngMax: 180 },
  // Australia
  { latMin: -44, latMax: -10, lngMin: 112, lngMax: 154 },
  // New Zealand
  { latMin: -47, latMax: -34, lngMin: 166, lngMax: 179 },
  // Indonesia / PNG / Philippines
  { latMin: -12, latMax: 8, lngMin: 95, lngMax: 140 },
  // Greenland / Iceland
  { latMin: 60, latMax: 84, lngMin: -75, lngMax: -10 },
  // Madagascar
  { latMin: -26, latMax: -12, lngMin: 43, lngMax: 51 },
];

/** Skip open-ocean cells during world-gap. */
export function isLikelyLandCell(lat: number, lng: number, margin = 0.5): boolean {
  if (lat < -40) {
    // Patagonia / Tasmania only below -40
    const inSouthAmerica = lat >= -55 && lng >= -82 && lng <= -34;
    const inNz = lat >= -47 && lng >= 166;
    if (!inSouthAmerica && !inNz) return false;
  }

  // Atlantic west of Iberia — 1° boxes treat this as Europe but it's open ocean.
  if (lat >= 35 && lat <= 48 && lng >= -12 && lng < -8.5) return false;

  for (const box of ROUGH_LAND_BOXES) {
    if (
      lat >= box.latMin - margin &&
      lat <= box.latMax + margin &&
      lng >= box.lngMin - margin &&
      lng <= box.lngMax + margin
    ) {
      return true;
    }
  }
  return false;
}

/** Land-ish cells in the world grid (~12k vs 46k total). */
export function worldGridLandCellCount(step = WORLD_STEP): number {
  let n = 0;
  const total = worldGridCellCount(step);
  for (let i = 0; i < total; i++) {
    const cell = worldGridCellAt(i, step);
    if (cell && isLikelyLandCell(cell.lat, cell.lng)) n += 1;
  }
  return n;
}

/** Pass-1 Europe grid bounds — already archived; skip in world-gap spiral. */
export function isPass1EuropeCell(lat: number, lng: number): boolean {
  return lat >= 35 && lat <= 72 && lng >= -12 && lng <= 45;
}

/** World-gap sweep origin (Germany) — spiral outward by distance. */
export const GAP_SPIRAL_ORIGIN = { lat: 51.0, lng: 10.0 };

let gapSpiralCache: Cell[] | null = null;
let gapSpiralCacheKey = "";

/** Land cells sorted by distance from origin (includes pass-1 Europe — skipped at queue time if already sampled). */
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

export function buildEuropeGrid(step = 1): Cell[] {
  const cells: Cell[] = [];
  for (let lat = 35; lat <= 72; lat += step) {
    for (let lng = -12; lng <= 45; lng += step) {
      const id = `${lat.toFixed(2)}:${lng.toFixed(2)}`;
      cells.push({ id, lat, lng });
    }
  }
  return cells;
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

/** MCP-style cardinal rings — 1 / 5 / 9 / 13 points by radius. */
export function samplePointsForCell(lat: number, lon: number, radiusKm: number): SamplePoint[] {
  const points: SamplePoint[] = [{ lat, lng: lon }];

  if (radiusKm < 15) return points.map(roundPoint);

  const kmPerDegLat = 111;
  const kmPerDegLon = 111 * Math.cos((lat * Math.PI) / 180);

  let rings: number[];
  if (radiusKm < 35) rings = [0.6];
  else if (radiusKm < 60) rings = [0.4, 0.75];
  else rings = [0.33, 0.6, 0.85];

  for (const pct of rings) {
    const offsetKm = radiusKm * pct;
    const dLat = offsetKm / kmPerDegLat;
    const dLon = offsetKm / kmPerDegLon;
    points.push(
      { lat: lat + dLat, lng: lon },
      { lat: lat - dLat, lng: lon },
      { lat, lng: lon + dLon },
      { lat, lng: lon - dLon },
    );
  }

  return points.map(roundPoint);
}

/** Four child centers when a query hits the API cap. */
export function subdivisionPoints(lat: number, lng: number, halfDeg: number): SamplePoint[] {
  const q = halfDeg / 2;
  return [
    { lat: lat + q, lng: lng + q },
    { lat: lat + q, lng: lng - q },
    { lat: lat - q, lng: lng + q },
    { lat: lat - q, lng: lng - q },
  ].map(roundPoint);
}

function roundPoint(p: SamplePoint): SamplePoint {
  return { lat: Math.round(p.lat * 1e5) / 1e5, lng: Math.round(p.lng * 1e5) / 1e5 };
}

export const CELL_RADIUS_KM = 55;
export const FILTER_CAP = 100;
export const MERGE_RADIUS_KM = 12;
export const MAX_SUBDIVIDE_DEPTH = 3;
export const PIN_GRID_DENSITY_THRESHOLD = 50;
