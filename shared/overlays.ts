/**
 * Map overlays: extra point layers drawn over the spot map (EV chargers today).
 * Every source is normalized to OverlayFeature, so the Worker merges them, the
 * map draws them, and MCP returns them without knowing which source they came from.
 */

export type Bbox = { west: number; south: number; east: number; north: number };
export type TileCoord = { z: number; x: number; y: number };

/** A link to the same place in another source that was merged into this feature. */
export type OverlayAlso = { source: string; id: string; url: string | null; title?: string };

export type OverlayFeature = {
  /** "<source>:<native id>" — unique across sources. */
  id: string;
  source: string;
  lat: number;
  lng: number;
  title: string;
  /** Exact pin or record page at the source, when it has one. */
  url: string | null;
  /** YYYY-MM-DD the source last verified or updated it. */
  updated: string | null;
  /** ISO 3166-1 alpha-2, when known. */
  country: string | null;
  props: Record<string, unknown>;
  /** e.g. "not-in-register": an authoritative source covers this country but does not list it. */
  flags?: string[];
  also?: OverlayAlso[];
};

export type OverlayTileResponse = {
  layer: string;
  z: number;
  x: number;
  y: number;
  features: OverlayFeature[];
  n: number;
  /** A source hit its per-request result cap; zoom in for a complete list. */
  capped: boolean;
  /** Per source: "ok" or "error". */
  sources: Record<string, "ok" | "error">;
  /** Why a source failed (short, no secrets), so a degraded tile can be diagnosed from its JSON. */
  errors?: Record<string, string>;
};

/** Client-visible layer settings. Server-side sources live in src/overlays/layers.ts. */
export type OverlayLayerMeta = {
  id: string;
  /** Do not fetch or draw below this map zoom. */
  minZoom: number;
  /** Tile zoom used when zoomed in further, so cache keys are shared. */
  maxTileZoom: number;
  attribution: string;
};

export const OVERLAY_LAYERS: Record<string, OverlayLayerMeta> = {
  "ev-chargers": {
    id: "ev-chargers",
    minZoom: 11,
    maxTileZoom: 13,
    attribution:
      '<a href="https://nap.dgt.es/" target="_blank" rel="noopener">DGT/MITECO</a> · <a href="https://openchargemap.org/" target="_blank" rel="noopener">Open Charge Map</a> (CC BY)',
  },
};

/** Highest tile zoom any route accepts. */
export const OVERLAY_MAX_ZOOM = 16;

export function tileZoomForView(zoom: number, meta: OverlayLayerMeta): number {
  return Math.max(meta.minZoom, Math.min(Math.floor(zoom), meta.maxTileZoom));
}

export function tileKey(tile: TileCoord): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

export function overlayTilePath(layer: string, tile: TileCoord): string {
  return `/api/overlays/${layer}/tiles/${tile.z}/${tile.x}/${tile.y}`;
}

/** Parse `/api/overlays/{layer}/tiles/{z}/{x}/{y}`. */
export function parseOverlayTilePath(pathname: string): { layer: string; tile: TileCoord } | null {
  const m = pathname.match(/^\/api\/overlays\/([a-z0-9-]+)\/tiles\/(\d+)\/(\d+)\/(\d+)\/?$/);
  if (!m) return null;
  const tile = parseTileCoord(Number(m[2]), Number(m[3]), Number(m[4]));
  return tile ? { layer: m[1], tile } : null;
}

export function parseTileCoord(z: number, x: number, y: number): TileCoord | null {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (z < 0 || z > OVERLAY_MAX_ZOOM) return null;
  const n = 2 ** z;
  if (x < 0 || y < 0 || x >= n || y >= n) return null;
  return { z, x, y };
}

export function tileToBbox(tile: TileCoord): Bbox {
  const n = 2 ** tile.z;
  return {
    west: (tile.x / n) * 360 - 180,
    east: ((tile.x + 1) / n) * 360 - 180,
    north: mercatorYToLat(tile.y / n),
    south: mercatorYToLat((tile.y + 1) / n),
  };
}

function mercatorYToLat(y: number): number {
  const n = Math.PI - 2 * Math.PI * y;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

export function lngToTileX(lng: number, z: number): number {
  const n = 2 ** z;
  return Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)));
}

export function latToTileY(lat: number, z: number): number {
  const n = 2 ** z;
  const rad = (Math.min(85.05112878, Math.max(-85.05112878, lat)) * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return Math.min(n - 1, Math.max(0, y));
}

/** XYZ tiles covering a bbox at zoom z. Antimeridian-crossing bboxes are split. */
export function tilesForBbox(bbox: Bbox, z: number): TileCoord[] {
  const zoom = Math.min(OVERLAY_MAX_ZOOM, Math.max(0, Math.floor(z)));
  if (bbox.north < bbox.south) return [];
  const ranges: Array<[number, number]> = bbox.west <= bbox.east ? [[bbox.west, bbox.east]] : [[bbox.west, 180], [-180, bbox.east]];
  const y0 = latToTileY(bbox.north, zoom);
  const y1 = latToTileY(bbox.south, zoom);
  const out: TileCoord[] = [];
  const seen = new Set<string>();
  for (const [west, east] of ranges) {
    for (let x = lngToTileX(west, zoom); x <= lngToTileX(east, zoom); x++) {
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
        const tile = { z: zoom, x, y };
        const key = tileKey(tile);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(tile);
      }
    }
  }
  return out;
}

export function inBbox(lat: number, lng: number, b: Bbox): boolean {
  if (lat < b.south || lat > b.north) return false;
  return b.west <= b.east ? lng >= b.west && lng <= b.east : lng >= b.west || lng <= b.east;
}

/** Grow a bbox by about `meters` on every side. */
export function padBbox(b: Bbox, meters: number): Bbox {
  const dLat = meters / 111_320;
  const midLat = ((b.north + b.south) / 2) * (Math.PI / 180);
  const dLng = meters / (111_320 * Math.max(0.1, Math.cos(midLat)));
  return {
    west: Math.max(-180, b.west - dLng),
    east: Math.min(180, b.east + dLng),
    south: Math.max(-85.05112878, b.south - dLat),
    north: Math.min(85.05112878, b.north + dLat),
  };
}

export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(a)));
}
