import { featureHasPlugs } from "../../../shared/ev-chargers";
import { operatorIsFiltered, type NetworkMode } from "./operators";
import { tileKey, type OverlayFeature, type OverlayTileResponse, type TileCoord } from "../../../shared/overlays";

const MAX_SESSION_TILES = 128;

/** Tiles already fetched this session, so panning back is instant. Oldest evicted first. */
export class OverlayTileSessionCache {
  private tiles = new Map<string, OverlayTileResponse>();

  get(tile: TileCoord): OverlayTileResponse | undefined {
    return this.tiles.get(tileKey(tile));
  }

  set(tile: TileCoord, data: OverlayTileResponse): void {
    const key = tileKey(tile);
    this.tiles.delete(key);
    this.tiles.set(key, data);
    while (this.tiles.size > MAX_SESSION_TILES) this.tiles.delete(this.tiles.keys().next().value!);
  }

  get size(): number {
    return this.tiles.size;
  }
}

export function mergeOverlayTiles(tiles: OverlayTileResponse[]): { features: OverlayFeature[]; capped: boolean } {
  const seen = new Set<string>();
  const features: OverlayFeature[] = [];
  let capped = false;
  for (const tile of tiles) {
    capped ||= tile.capped;
    for (const f of tile.features) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      features.push(f);
    }
  }
  return { features, capped };
}

export type StyleProps = Record<string, string | number | boolean | null>;

/** GeoJSON for MapLibre: only the few properties the style needs, plus `fid` to find the full feature. */
export function overlayGeoJson(features: OverlayFeature[], props: (f: OverlayFeature) => StyleProps): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: features.map((f) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [f.lng, f.lat] },
      properties: { ...props(f), fid: f.id },
    })),
  };
}

/** The features the network and socket filters leave visible. */
export function shownOverlayFeatures(
  features: OverlayFeature[],
  hiddenOperators: readonly string[],
  mode: NetworkMode,
  plugIds: readonly string[],
): OverlayFeature[] {
  return features.filter((f) => {
    if (hiddenOperators.length && operatorIsFiltered(f.props.operator, hiddenOperators, mode)) return false;
    return featureHasPlugs(f.props.plugs, plugIds);
  });
}
