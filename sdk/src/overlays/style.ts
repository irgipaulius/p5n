import type maplibregl from "maplibre-gl";
import type { OverlayFeature } from "../../../shared/overlays";
import type { StyleProps } from "./state";

/** How one overlay layer looks on the map. The installer owns data, clicks and selection. */
export interface OverlayStyle {
  /** Properties the layer expressions read (e.g. kw, unverified). */
  properties(f: OverlayFeature): StyleProps;
  /** Register images and add the (clustered) source and its layers. Idempotent. */
  add(map: maplibregl.Map, sourceId: string, attribution: string): Promise<void>;
  /** Every layer id, bottom to top. */
  layerIds(sourceId: string): string[];
  clusterLayerIds(sourceId: string): string[];
  pointLayerIds(sourceId: string): string[];
  /** Highlight one feature by fid, or none. */
  setSelected(map: maplibregl.Map, sourceId: string, fid: string | null): void;
}

/** All overlay sources and layers start with this, so spot-pin clicks can yield to them. */
export const OVERLAY_PREFIX = "overlay-";

export function overlaySourceId(layerId: string): string {
  return `${OVERLAY_PREFIX}${layerId}`;
}

export function svgToImage(svg: string, size: number): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(size, size);
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}
