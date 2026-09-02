import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import { PMTiles } from "pmtiles";
import type { Env } from "./types";

const QUERY_ZOOM = 9;

class R2PmtilesSource {
  constructor(
    private bucket: R2Bucket,
    private key: string,
  ) {}

  getKey(): string {
    return `r2://${this.key}`;
  }

  async getBytes(offset: number, length: number): Promise<{ data: ArrayBuffer }> {
    const obj = await this.bucket.get(this.key, { range: { offset, length } });
    if (!obj) throw new Error(`PMTiles not found: ${this.key}`);
    return { data: await obj.arrayBuffer() };
  }
}

function lonToTileX(lon: number, z: number): number {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}

function latToTileY(lat: number, z: number): number {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z);
}

export async function queryViewportPinsFromR2(
  env: Env,
  pmtilesKey: string,
  nativeMaxZoom: number,
  bbox: { west: number; south: number; east: number; north: number },
  maxPins: number,
): Promise<Array<{ id: string; lng: number; lat: number; t: number }>> {
  if (!env.TILES) return [];

  const pm = new PMTiles(new R2PmtilesSource(env.TILES, pmtilesKey));
  const header = await pm.getHeader();
  const z = Math.min(QUERY_ZOOM, nativeMaxZoom, header.maxZoom);
  if (z < header.minZoom) return [];

  const x0 = lonToTileX(bbox.west, z);
  const x1 = lonToTileX(bbox.east, z);
  const y0 = latToTileY(bbox.north, z);
  const y1 = latToTileY(bbox.south, z);

  const seen = new Set<string>();
  const pins: Array<{ id: string; lng: number; lat: number; t: number }> = [];

  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const tile = await pm.getZxy(z, x, y);
      if (!tile?.data?.byteLength) continue;

      const vt = new VectorTile(new Pbf(new Uint8Array(tile.data)));
      const layer = vt.layers.pins;
      if (!layer) continue;

      for (let i = 0; i < layer.length; i++) {
        const feat = layer.feature(i);
        const props = feat.properties as Record<string, unknown>;
        if (props.point_count != null) continue;

        const geo = feat.toGeoJSON(x, y, z) as GeoJSON.Feature;
        const coords = geo.geometry.type === "Point" ? geo.geometry.coordinates : null;
        if (!coords) continue;
        const [lng, lat] = coords;
        if (lng < bbox.west || lng > bbox.east || lat < bbox.south || lat > bbox.north) continue;

        const id = String(props.id ?? "");
        if (!id || seen.has(id)) continue;
        seen.add(id);
        pins.push({ id, lng, lat, t: Number(props.t) || 3 });
        if (pins.length >= maxPins) return pins;
      }
    }
  }

  return pins;
}
