/** Public Type 2 EV charger overlay — shared constants and tile math. */

/** Do not fetch or render chargers below this view zoom. */
export const EV_MIN_ZOOM = 11;

/** Highest tile zoom the Worker will accept. */
export const EV_MAX_ZOOM = 16;

/** Tile zoom used when the map is zoomed in past this — keeps cache keys shared. */
export const EV_MAX_TILE_ZOOM = 13;

export const EV_MAX_RESULTS = 500;

/** Edge Cache-API TTL. Not D1/R2/KV — Cloudflare evicts on TTL and under pressure. */
export const EV_CACHE_TTL_SECONDS = 12 * 60 * 60;

/** IEC 62196-2 Type 2 socket (25) and tethered (1036). No CCS. */
export const EV_CONNECTION_TYPE_IDS = "25,1036";

/** Public, membership, pay-at-location, notice required. Not private or unknown. */
export const EV_USAGE_TYPE_IDS = "1,4,5,7";

export const EV_TYPE2_CONNECTION_IDS = new Set([25, 1036]);

export const EV_LOW_POWER_KW = 7;

export const EV_SOURCE_ID = "ev-chargers";

export const EV_USAGE_LABELS: Record<number, string> = {
  1: "Public",
  4: "Public — membership required",
  5: "Public — pay at location",
  7: "Public — notice required",
};

export type EvBbox = { west: number; south: number; east: number; north: number };

export type EvTileCoord = { z: number; x: number; y: number };

export type EvCharger = {
  id: number;
  lat: number;
  lng: number;
  title: string;
  kw: number | null;
  operator: string | null;
  usage: number;
  connectors: number;
};

export type EvTileResponse = {
  chargers: EvCharger[];
  n: number;
  capped: boolean;
  z: number;
  x: number;
  y: number;
};

export function tileZoomForView(zoom: number): number {
  const z = Math.floor(zoom);
  if (z < EV_MIN_ZOOM) return EV_MIN_ZOOM;
  return Math.min(z, EV_MAX_TILE_ZOOM);
}

export function tileCacheKey(tile: EvTileCoord): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

export function evTilePath(tile: EvTileCoord): string {
  return `/api/ev/tiles/${tile.z}/${tile.x}/${tile.y}`;
}

/** Parse `/api/ev/tiles/{z}/{x}/{y}` and reject out-of-range indexes. */
export function parseEvTilePath(pathname: string): EvTileCoord | null {
  const m = pathname.match(/^\/api\/ev\/tiles\/(\d+)\/(\d+)\/(\d+)\/?$/);
  if (!m) return null;
  const z = Number(m[1]);
  const x = Number(m[2]);
  const y = Number(m[3]);
  return parseEvTileCoord(z, x, y);
}

export function parseEvTileCoord(z: number, x: number, y: number): EvTileCoord | null {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (z < 0 || z > EV_MAX_ZOOM) return null;
  const n = 2 ** z;
  if (x < 0 || y < 0 || x >= n || y >= n) return null;
  return { z, x, y };
}

export function tileToBbox(tile: EvTileCoord): EvBbox {
  const n = 2 ** tile.z;
  const west = (tile.x / n) * 360 - 180;
  const east = ((tile.x + 1) / n) * 360 - 180;
  const north = mercatorYToLat(tile.y / n);
  const south = mercatorYToLat((tile.y + 1) / n);
  return { west, south, east, north };
}

function mercatorYToLat(y: number): number {
  const n = Math.PI - 2 * Math.PI * y;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

export function lngToTileX(lng: number, z: number): number {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  return Math.min(n - 1, Math.max(0, x));
}

export function latToTileY(lat: number, z: number): number {
  const n = 2 ** z;
  const clamped = Math.min(85.05112878, Math.max(-85.05112878, lat));
  const rad = (clamped * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return Math.min(n - 1, Math.max(0, y));
}

/** XYZ tiles covering a bbox at zoom z. Antimeridian-crossing bboxes are split. */
export function tilesForBbox(bbox: EvBbox, z: number): EvTileCoord[] {
  const zoom = Math.min(EV_MAX_ZOOM, Math.max(0, Math.floor(z)));
  if (bbox.north < bbox.south) return [];
  const ranges: Array<[number, number]> = [];
  if (bbox.west <= bbox.east) {
    ranges.push([bbox.west, bbox.east]);
  } else {
    ranges.push([bbox.west, 180]);
    ranges.push([-180, bbox.east]);
  }
  const yMin = latToTileY(bbox.north, zoom);
  const yMax = latToTileY(bbox.south, zoom);
  const y0 = Math.min(yMin, yMax);
  const y1 = Math.max(yMin, yMax);
  const out: EvTileCoord[] = [];
  const seen = new Set<string>();
  for (const [west, east] of ranges) {
    const x0 = lngToTileX(west, zoom);
    const x1 = lngToTileX(east, zoom);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const tile = { z: zoom, x, y };
        const key = tileCacheKey(tile);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(tile);
      }
    }
  }
  return out;
}

/** OCM boundingbox: top-left (north, west), bottom-right (south, east). */
export function ocmBoundingBoxParam(bbox: EvBbox): string {
  return `(${bbox.north},${bbox.west}),(${bbox.south},${bbox.east})`;
}

export function evPoiUrl(id: number): string {
  return `https://openchargemap.org/site/poi/details/${id}`;
}

export const EV_LAYER_ID = "ev-chargers";

/** Source ids used in OverlayFeature.source. */
export const EV_SOURCE_ES_OFFICIAL = "es-official-chargers";
export const EV_SOURCE_OCM = "ocm";

export const EV_SOURCE_LABELS: Record<string, string> = {
  [EV_SOURCE_ES_OFFICIAL]: "Spain's official register (DGT/MITECO)",
  [EV_SOURCE_OCM]: "Open Charge Map",
};

export const EV_FLAG_NOT_IN_REGISTER = "not-in-register";

/** Exact pin on the Open Charge Map map. */
export function ocmPinUrl(id: number | string): string {
  return `https://map.openchargemap.io/?id=${encodeURIComponent(String(id))}`;
}
