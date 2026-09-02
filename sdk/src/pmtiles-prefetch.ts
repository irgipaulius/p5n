import type maplibregl from "maplibre-gl";
import type { MaplibrePreload } from "./maplibre-preload.js";
import { PMTILES_ARCHIVE_MAX_ZOOM, PMTILES_PREFETCH_MIN_ZOOM } from "./pins/zoom-policy";

type MapWithPreload = maplibregl.Map & { _p5nPreload?: MaplibrePreload };

/** Prefetch PMTiles detail tiles while the user zooms in — pins ready when motion stops. */
export function installPmtilesZoomPrefetch(
  map: maplibregl.Map,
  sourceId: string,
  archiveMaxZoom = PMTILES_ARCHIVE_MAX_ZOOM,
): () => void {
  const preload = (map as MapWithPreload)._p5nPreload;
  if (!preload) return () => {};

  let lastZoom = map.getZoom();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const prefetch = () => {
    if (!map.getSource(sourceId)) return;
    const z = map.getZoom();
    if (z < PMTILES_PREFETCH_MIN_ZOOM) return;

    const center = map.getCenter();
    const minZoom = Math.max(0, Math.floor(z));
    const maxZoom = Math.min(archiveMaxZoom, Math.ceil(z) + 2);
    void preload.prefetchViewport({ center, minZoom, maxZoom, sourceIds: [sourceId] });
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(prefetch, 35);
  };

  const onZoom = () => {
    const z = map.getZoom();
    if (z >= lastZoom - 0.02) schedule();
    lastZoom = z;
  };

  map.on("zoom", onZoom);
  map.on("move", onZoom);
  map.on("zoomend", prefetch);
  map.on("moveend", prefetch);

  return () => {
    map.off("zoom", onZoom);
    map.off("move", onZoom);
    map.off("zoomend", prefetch);
    map.off("moveend", prefetch);
    if (timer) clearTimeout(timer);
  };
}
