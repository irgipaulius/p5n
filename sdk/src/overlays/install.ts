/**
 * Generic map overlay client: fetches /api/overlays/{layer}/tiles for the viewport,
 * draws them with the layer's OverlayStyle, and reports clicks with the full feature
 * so the app can show it in the same detail card as spots.
 */
import type maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MaplibreMap } from "maplibre-gl";
import { EV_DEFAULT_PLUGS } from "../../../shared/ev-chargers";
import {
  overlayTilePath,
  tileZoomForView,
  tilesForBbox,
  type OverlayFeature,
  type OverlayLayerMeta,
  type OverlayTileResponse,
  type TileCoord,
} from "../../../shared/overlays";
import type { NetworkMode } from "./operators";
import { OverlayTileSessionCache, mergeOverlayTiles, overlayGeoJson, shownOverlayFeatures } from "./state";
import { overlaySourceId, type OverlayStyle } from "./style";

export const OVERLAY_MOVE_DEBOUNCE_MS = 300;
const MAX_TILES_PER_VIEW = 24;
const MAX_PARALLEL = 4;

export type OverlayHint = "zoom-in" | "zoom-in-for-more" | null;

export type OverlayController = {
  setEnabled: (on: boolean) => void;
  enabled: () => boolean;
  /** Highlight a feature by id (null clears). */
  select: (id: string | null) => void;
  /** Apply the network filter (hide or only-show). Re-paints immediately. */
  setNetworkFilter: (mode: NetworkMode, names: string[]) => void;
  /** Which socket types to show. A charger is kept if it has any of them. */
  setPlugFilter: (ids: string[]) => void;
  destroy: () => void;
};

export type OverlayOptions = {
  onHint?: (hint: OverlayHint) => void;
  onSelect?: (feature: OverlayFeature) => void;
  /** Every feature in the loaded tiles, including ones hidden by the network filter. */
  onFeatures?: (features: OverlayFeature[]) => void;
  /** After each paint: how many features the filters leave visible, and how many loaded. */
  onShown?: (shown: number, total: number) => void;
};

/** Viewport tiles, nearest to the centre first when there are too many. */
export function overlayTilesForMap(map: MaplibreMap, meta: OverlayLayerMeta): TileCoord[] {
  const z = tileZoomForView(map.getZoom(), meta);
  const b = map.getBounds();
  const tiles = tilesForBbox({ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }, z);
  if (tiles.length <= MAX_TILES_PER_VIEW) return tiles;
  const n = 2 ** z;
  const c = map.getCenter();
  const cx = ((c.lng + 180) / 360) * n;
  const rad = (c.lat * Math.PI) / 180;
  const cy = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const d = (t: TileCoord) => (t.x + 0.5 - cx) ** 2 + (t.y + 0.5 - cy) ** 2;
  return [...tiles].sort((a, b2) => d(a) - d(b2)).slice(0, MAX_TILES_PER_VIEW);
}

export function installOverlayLayer(
  map: MaplibreMap,
  apiBase: string,
  meta: OverlayLayerMeta,
  style: OverlayStyle,
  opts: OverlayOptions = {},
): OverlayController {
  const sourceId = overlaySourceId(meta.id);
  const cache = new OverlayTileSessionCache();
  const byId = new Map<string, OverlayFeature>();
  let enabled = false;
  let hooked = false;
  let destroyed = false;
  let selected: string | null = null;
  let hiddenOperators: string[] = [];
  let networkMode: NetworkMode = "hide";
  let plugIds: readonly string[] = EV_DEFAULT_PLUGS;
  let lastTiles: OverlayTileResponse[] = [];
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let abort: AbortController | null = null;

  const hint = (value: OverlayHint) => opts.onHint?.(value);
  const source = () => map.getSource(sourceId) as GeoJSONSource | undefined;

  const ensureLayers = async (): Promise<void> => {
    if (!map.getStyle()) return;
    await style.add(map, sourceId, meta.attribution);
    style.setSelected(map, sourceId, selected);
  };

  const clear = (): void => {
    byId.clear();
    opts.onShown?.(0, 0);
    source()?.setData({ type: "FeatureCollection", features: [] });
  };

  const paint = (tiles: OverlayTileResponse[]): void => {
    lastTiles = tiles;
    const { features, capped } = mergeOverlayTiles(tiles);
    const shown = shownOverlayFeatures(features, hiddenOperators, networkMode, plugIds);
    byId.clear();
    for (const f of shown) byId.set(f.id, f);
    source()?.setData(overlayGeoJson(shown, (f) => style.properties(f)));
    if (selected && !byId.has(selected)) {
      selected = null;
      if (map.getSource(sourceId)) style.setSelected(map, sourceId, null);
    }
    opts.onFeatures?.(features);
    opts.onShown?.(shown.length, features.length);
    hint(capped ? "zoom-in-for-more" : null);
  };

  const sync = async (): Promise<void> => {
    if (!enabled || destroyed) return;
    await ensureLayers();
    if (map.getZoom() < meta.minZoom) {
      clear();
      hint("zoom-in");
      return;
    }
    const tiles = overlayTilesForMap(map, meta);
    const ready: OverlayTileResponse[] = [];
    const missing: TileCoord[] = [];
    for (const t of tiles) {
      const hit = cache.get(t);
      if (hit) ready.push(hit);
      else missing.push(t);
    }
    if (ready.length || !missing.length) paint(ready);
    if (!missing.length) return;

    abort?.abort();
    abort = new AbortController();
    const signal = abort.signal;
    for (let i = 0; i < missing.length; i += MAX_PARALLEL) {
      if (signal.aborted) return;
      const wave = missing.slice(i, i + MAX_PARALLEL);
      const results = await Promise.allSettled(
        wave.map(async (t) => {
          const resp = await fetch(`${apiBase}${overlayTilePath(meta.id, t)}`, { signal });
          if (!resp.ok) throw new Error(`overlay tile ${resp.status}`);
          return (await resp.json()) as OverlayTileResponse;
        }),
      );
      results.forEach((r, idx) => {
        if (r.status !== "fulfilled") return;
        cache.set(wave[idx], r.value);
        ready.push(r.value);
      });
      if (!signal.aborted && enabled) paint(ready);
    }
  };

  const schedule = (): void => {
    if (!enabled) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void sync();
    }, OVERLAY_MOVE_DEBOUNCE_MS);
  };

  const onClusterClick = (e: maplibregl.MapLayerMouseEvent): void => {
    const f = e.features?.[0];
    if (!f || f.properties?.cluster_id == null || f.geometry.type !== "Point") return;
    const center = f.geometry.coordinates as [number, number];
    void source()
      ?.getClusterExpansionZoom(Number(f.properties.cluster_id))
      .then((zoom) => map.easeTo({ center, zoom: Math.min(zoom + 1, 18), duration: 400 }));
  };

  const onPointClick = (e: maplibregl.MapLayerMouseEvent): void => {
    const fid = e.features?.[0]?.properties?.fid;
    const feature = typeof fid === "string" ? byId.get(fid) : undefined;
    if (!feature) return;
    selected = feature.id;
    style.setSelected(map, sourceId, selected);
    opts.onSelect?.(feature);
  };

  const onStyleLoad = (): void => {
    if (enabled) void ensureLayers().then(() => void sync());
  };

  const attach = (): void => {
    if (hooked) return;
    hooked = true;
    map.on("moveend", schedule);
    map.on("style.load", onStyleLoad);
    for (const id of style.clusterLayerIds(sourceId)) map.on("click", id, onClusterClick);
    for (const id of style.pointLayerIds(sourceId)) map.on("click", id, onPointClick);
  };

  const detach = (): void => {
    map.off("moveend", schedule);
    map.off("style.load", onStyleLoad);
    for (const id of style.clusterLayerIds(sourceId)) map.off("click", id, onClusterClick);
    for (const id of style.pointLayerIds(sourceId)) map.off("click", id, onPointClick);
  };

  return {
    setEnabled(on: boolean) {
      enabled = on;
      attach();
      if (!on) {
        abort?.abort();
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = null;
        selected = null;
        if (map.getLayer(style.layerIds(sourceId)[0])) style.setSelected(map, sourceId, null);
        clear();
        hint(null);
        return;
      }
      void sync();
    },
    enabled: () => enabled,
    select(id: string | null) {
      selected = id;
      if (map.getSource(sourceId)) style.setSelected(map, sourceId, id);
    },
    setNetworkFilter(mode: NetworkMode, names: string[]) {
      networkMode = mode;
      hiddenOperators = names;
      if (enabled) paint(lastTiles);
    },
    setPlugFilter(ids: string[]) {
      plugIds = ids;
      if (enabled) paint(lastTiles);
    },
    destroy() {
      destroyed = true;
      enabled = false;
      abort?.abort();
      if (debounceTimer) clearTimeout(debounceTimer);
      detach();
      try {
        for (const id of [...style.layerIds(sourceId)].reverse()) if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      } catch {
        /* style may already be gone */
      }
    },
  };
}
