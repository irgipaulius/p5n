import maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MaplibreMap } from "maplibre-gl";
import {
  EV_MIN_ZOOM,
  EV_SOURCE_ID,
  evTilePath,
  tileZoomForView,
  tilesForBbox,
  type EvCharger,
  type EvTileCoord,
  type EvTileResponse,
} from "../../shared/ev-chargers";
import { EvTileSessionCache, evPopupHtml, mergeEvTiles } from "./ev-charger-state";
import { addEvChargerSourceAndLayers, evLayerIds, registerEvIcons, removeEvLayers } from "./layers/ev-chargers";

export const EV_MOVE_DEBOUNCE_MS = 300;
export { EvTileSessionCache, evPopupHtml, mergeEvTiles } from "./ev-charger-state";
const MAX_TILES_PER_VIEW = 24;
const MAX_PARALLEL = 4;

export type EvHint = "zoom-in" | "zoom-in-for-more" | null;

export type EvChargersController = {
  setEnabled: (on: boolean) => void;
  enabled: () => boolean;
  destroy: () => void;
};


function lngToTile(lng: number, z: number): number {
  const n = 2 ** z;
  return ((lng + 180) / 360) * n;
}

function latToTile(lat: number, z: number): number {
  const n = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
}

export function evTilesForMap(map: MaplibreMap): EvTileCoord[] {
  const z = tileZoomForView(map.getZoom());
  const b = map.getBounds();
  const tiles = tilesForBbox(
    { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() },
    z,
  );
  if (tiles.length <= MAX_TILES_PER_VIEW) return tiles;
  const cx = lngToTile((b.getWest() + b.getEast()) / 2, z);
  const cy = latToTile((b.getSouth() + b.getNorth()) / 2, z);
  return [...tiles]
    .sort((a, bTile) => {
      const da = (a.x + 0.5 - cx) ** 2 + (a.y + 0.5 - cy) ** 2;
      const db = (bTile.x + 0.5 - cx) ** 2 + (bTile.y + 0.5 - cy) ** 2;
      return da - db;
    })
    .slice(0, MAX_TILES_PER_VIEW);
}

async function fetchEvTile(
  apiBase: string,
  tile: EvTileCoord,
  signal: AbortSignal,
): Promise<EvTileResponse> {
  const resp = await fetch(`${apiBase}${evTilePath(tile)}`, { signal });
  if (!resp.ok) throw new Error(`ev tile ${resp.status}`);
  return (await resp.json()) as EvTileResponse;
}

function chargerFromFeature(f: GeoJSON.Feature): EvCharger | null {
  const props = f.properties ?? {};
  const id = Number(props.id ?? f.id);
  if (!Number.isFinite(id) || f.geometry.type !== "Point") return null;
  const [lng, lat] = f.geometry.coordinates as [number, number];
  return {
    id,
    lat,
    lng,
    title: String(props.title ?? `Charger ${id}`),
    kw: props.kw == null ? null : Number(props.kw),
    operator: props.operator ? String(props.operator) : null,
    usage: Number(props.usage ?? 1),
    connectors: Number(props.connectors ?? 1),
  };
}

export function installEvChargers(
  map: MaplibreMap,
  apiBase: string,
  opts: { onHint?: (hint: EvHint) => void } = {},
): EvChargersController {
  const cache = new EvTileSessionCache();
  let enabled = false;
  let hooked = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let abort: AbortController | null = null;
  let popup: maplibregl.Popup | null = null;
  let destroyed = false;

  const hint = (value: EvHint) => opts.onHint?.(value);

  const ensureLayers = async (): Promise<void> => {
    if (!map.getStyle()) return;
    await registerEvIcons(map);
    addEvChargerSourceAndLayers(map, EV_SOURCE_ID);
  };

  const clearFeatures = (): void => {
    const src = map.getSource(EV_SOURCE_ID) as GeoJSONSource | undefined;
    src?.setData({ type: "FeatureCollection", features: [] });
    popup?.remove();
  };

  const paint = (tiles: EvTileResponse[]): void => {
    const { features, capped } = mergeEvTiles(tiles);
    const src = map.getSource(EV_SOURCE_ID) as GeoJSONSource | undefined;
    src?.setData({ type: "FeatureCollection", features });
    hint(capped ? "zoom-in-for-more" : null);
  };

  const sync = async (): Promise<void> => {
    if (!enabled || destroyed) return;
    await ensureLayers();
    if (map.getZoom() < EV_MIN_ZOOM) {
      clearFeatures();
      hint("zoom-in");
      return;
    }
    const tiles = evTilesForMap(map);
    const ready: EvTileResponse[] = [];
    const missing: EvTileCoord[] = [];
    for (const tile of tiles) {
      const cached = cache.get(tile);
      if (cached) ready.push(cached);
      else missing.push(tile);
    }
    if (ready.length) paint(ready);
    if (missing.length === 0) return;

    abort?.abort();
    abort = new AbortController();
    const signal = abort.signal;
    try {
      for (let i = 0; i < missing.length; i += MAX_PARALLEL) {
        if (signal.aborted) return;
        const wave = missing.slice(i, i + MAX_PARALLEL);
        const results = await Promise.allSettled(wave.map((tile) => fetchEvTile(apiBase, tile, signal)));
        results.forEach((result, idx) => {
          if (result.status !== "fulfilled") return;
          cache.set(wave[idx], result.value);
          ready.push(result.value);
        });
        if (!signal.aborted) paint(ready);
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
    }
  };

  const schedule = (): void => {
    if (!enabled) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void sync();
    }, EV_MOVE_DEBOUNCE_MS);
  };

  const onClusterClick = (e: maplibregl.MapLayerMouseEvent): void => {
    const f = e.features?.[0];
    if (!f || f.properties?.cluster_id == null || f.geometry.type !== "Point") return;
    e.originalEvent.stopPropagation();
    const src = map.getSource(EV_SOURCE_ID) as GeoJSONSource | undefined;
    if (!src?.getClusterExpansionZoom) return;
    const clusterId = Number(f.properties.cluster_id);
    const center = f.geometry.coordinates as [number, number];
    void src.getClusterExpansionZoom(clusterId).then((zoom) => {
      map.easeTo({ center, zoom: Math.min(zoom + 1, 18), duration: 400 });
    });
  };

  const onIconClick = (e: maplibregl.MapLayerMouseEvent): void => {
    const f = e.features?.[0];
    if (!f) return;
    e.originalEvent.stopPropagation();
    const charger = chargerFromFeature(f);
    if (!charger) return;
    popup?.remove();
    popup = new maplibregl.Popup({ closeButton: true, maxWidth: "260px", offset: 16 })
      .setLngLat([charger.lng, charger.lat])
      .setHTML(evPopupHtml(charger))
      .addTo(map);
  };

  const existingEvLayers = (): string[] => evLayerIds().filter((id) => Boolean(map.getLayer(id)));

  const onMoveCursor = (e: maplibregl.MapMouseEvent): void => {
    const layers = existingEvLayers();
    if (layers.length === 0) return;
    const hit = map.queryRenderedFeatures(e.point, { layers }).length > 0;
    if (hit) map.getCanvas().style.cursor = "pointer";
  };

  const onMapClickBlockPins = (e: maplibregl.MapMouseEvent): void => {
    const layers = existingEvLayers();
    if (layers.length === 0) return;
    if (map.queryRenderedFeatures(e.point, { layers }).length > 0) {
      e.preventDefault();
    }
  };

  const attachHandlers = (): void => {
    if (hooked) return;
    hooked = true;
    map.on("moveend", schedule);
    map.on("zoomend", schedule);
    map.on("style.load", () => {
      if (!enabled) return;
      void ensureLayers().then(() => void sync());
    });
    map.on("click", `${EV_SOURCE_ID}-clusters`, onClusterClick);
    map.on("click", `${EV_SOURCE_ID}-cluster-count`, onClusterClick);
    map.on("click", `${EV_SOURCE_ID}-icons`, onIconClick);
    map.on("mousemove", onMoveCursor);
    map.on("click", onMapClickBlockPins);
  };

  return {
    setEnabled(on: boolean) {
      enabled = on;
      attachHandlers();
      if (!on) {
        abort?.abort();
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = null;
        clearFeatures();
        hint(null);
        return;
      }
      void sync();
    },
    enabled: () => enabled,
    destroy() {
      destroyed = true;
      enabled = false;
      abort?.abort();
      if (debounceTimer) clearTimeout(debounceTimer);
      popup?.remove();
      map.off("moveend", schedule);
      map.off("zoomend", schedule);
      map.off("click", `${EV_SOURCE_ID}-clusters`, onClusterClick);
      map.off("click", `${EV_SOURCE_ID}-cluster-count`, onClusterClick);
      map.off("click", `${EV_SOURCE_ID}-icons`, onIconClick);
      map.off("mousemove", onMoveCursor);
      map.off("click", onMapClickBlockPins);
      try {
        removeEvLayers(map);
      } catch {
        /* style may already be gone */
      }
    },
  };
}
