import maplibregl from "maplibre-gl";
import { Protocol } from "pmtiles";
import { PIN_CLUSTER_SOURCE_OPTS } from "./layers/pins";
import type { P5nConfig } from "./types";
import { MaplibrePreload } from "./maplibre-preload.js";
import { PMTILES_ARCHIVE_MAX_ZOOM } from "./pins/zoom-policy";
import { applyBasemap } from "./theme/basemap";
import type { MapThemeId } from "./theme/themes";

let protocolRegistered = false;

export function registerPmtilesProtocol(): Protocol {
  if (!protocolRegistered) {
    const protocol = new Protocol();
    maplibregl.addProtocol("pmtiles", protocol.tile);
    protocolRegistered = true;
    return protocol;
  }
  return new Protocol();
}

export function pinsPmtilesUrl(config: P5nConfig): string | null {
  if (config.offlineTilesPath) {
    return `pmtiles://${config.offlineTilesPath}`;
  }
  if (config.tilesUrl) {
    return config.tilesUrl.startsWith("pmtiles://")
      ? config.tilesUrl
      : `pmtiles://${config.tilesUrl}`;
  }
  return null;
}

export async function fetchTileManifest(apiBase: string): Promise<{
  version: number;
  url: string | null;
  place_count: number;
  max_zoom?: number;
  grid_cells?: number;
  tile_count?: number;
}> {
  const resp = await fetch(`${apiBase}/api/tiles/manifest`);
  if (!resp.ok) throw new Error(`manifest ${resp.status}`);
  return resp.json();
}

/** Load a basemap into the map. Replaces whatever style it has; p5n's own sources and layers must be added again. */
export function createMap(container: HTMLElement, config: P5nConfig): maplibregl.Map {
  registerPmtilesProtocol();
  const map = new maplibregl.Map({
    container,
    center: [10, 50],
    zoom: 5,
    maxPitch: 60,
    antialias: false,
    fadeDuration: 0,
    maxTileCacheSize: 256,
    maxTileCacheZoomLevels: 8,
  });
  applyBasemap(map, config.theme ?? "dark");
  (map.getContainer() as HTMLElement & { _p5nMap?: maplibregl.Map })._p5nMap = map;
  (map as maplibregl.Map & { _p5nPreload?: MaplibrePreload })._p5nPreload = installMapPreload(map);
  return map;
}

/** Prefetch tiles during flyTo/easeTo/panTo/zoomTo (supports pmtiles:// protocol). */
export function installMapPreload(map: maplibregl.Map): MaplibrePreload {
  return new MaplibrePreload(map, { async: true, burstLimit: 250, useTile: true });
}

export function addPinsVectorSource(
  map: maplibregl.Map,
  sourceId: string,
  pmtilesUrl: string,
  archiveMaxZoom = PMTILES_ARCHIVE_MAX_ZOOM,
): void {
  if (map.getSource(sourceId)) return;
  // maxzoom must match PMTiles native max — MapLibre overzooms above that.
  map.addSource(sourceId, {
    type: "vector",
    tiles: [`${pmtilesUrl}/{z}/{x}/{y}`],
    minzoom: 0,
    maxzoom: archiveMaxZoom,
  });
}

export function addDeltaGeoJsonSource(map: maplibregl.Map, sourceId = "pins-delta", clustered = true): void {
  if (map.getSource(sourceId)) return;
  map.addSource(sourceId, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    promoteId: "id",
    ...(clustered ? PIN_CLUSTER_SOURCE_OPTS : {}),
  });
}

export function upsertDeltaPin(
  map: maplibregl.Map,
  pin: { id: string; lat: number; lng: number; t: number; name?: string | null },
  sourceId = "pins-delta",
): void {
  const src = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
  if (!src) return;
  const data = (src as unknown as { _data?: GeoJSON.FeatureCollection })._data ?? {
    type: "FeatureCollection" as const,
    features: [] as GeoJSON.Feature[],
  };
  const features = [...data.features];
  const idx = features.findIndex((f) => String(f.properties?.id) === pin.id);
  const feature: GeoJSON.Feature = {
    type: "Feature",
    id: pin.id,
    geometry: { type: "Point", coordinates: [pin.lng, pin.lat] },
    properties: { id: pin.id, t: pin.t, name: pin.name ?? "" },
  };
  if (idx >= 0) features[idx] = feature;
  else features.push(feature);
  src.setData({ type: "FeatureCollection", features });
}
