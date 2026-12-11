import type maplibregl from "maplibre-gl";
import { EV_FLAG_NOT_IN_REGISTER, EV_LOW_POWER_KW } from "../../../shared/ev-chargers";
import type { OverlayFeature } from "../../../shared/overlays";
import { svgToImage, type OverlayStyle } from "../overlays/style";
import { pinFont } from "../theme/basemap";

const BOLT = "ev-bolt";
const BOLT_DIM = "ev-bolt-dim";
const BOLT_UNVERIFIED = "ev-bolt-unverified";

function boltSvg(fill: string, ring: string, bolt = "#f8fafc"): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="10.4" fill="${fill}" stroke="${ring}" stroke-width="1.8"/>
    <path fill="${bolt}" d="M13.2 4.5 6.8 13.2h4.1l-1.2 6.3 7.2-9.6h-4.2z"/>
  </svg>`;
}

/** Teal: in a trusted source. Dark with an amber ring and bolt: Open Charge Map only, missing from the official register. */
export const evChargerStyle: OverlayStyle = {
  properties(f: OverlayFeature) {
    const kw = typeof f.props.kw === "number" ? f.props.kw : null;
    return { kw, unverified: f.flags?.includes(EV_FLAG_NOT_IN_REGISTER) ?? false };
  },

  async add(map, sourceId, attribution) {
    if (!map.hasImage(BOLT)) {
      const img = await svgToImage(boltSvg("#14b8a6", "#0f172a"), 32);
      if (!map.hasImage(BOLT)) map.addImage(BOLT, img, { pixelRatio: 2 });
    }
    if (!map.hasImage(BOLT_DIM)) {
      const img = await svgToImage(boltSvg("#5eead4", "#0f172a"), 32);
      if (!map.hasImage(BOLT_DIM)) map.addImage(BOLT_DIM, img, { pixelRatio: 2 });
    }
    if (!map.hasImage(BOLT_UNVERIFIED)) {
      const img = await svgToImage(boltSvg("#1e293b", "#fbbf24", "#fbbf24"), 32);
      if (!map.hasImage(BOLT_UNVERIFIED)) map.addImage(BOLT_UNVERIFIED, img, { pixelRatio: 2 });
    }
    if (!map.getSource(sourceId)) {
      map.addSource(sourceId, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 42,
        // Count trusted chargers per cluster, so a cluster of only unlisted ones is drawn amber.
        clusterProperties: { trusted: ["+", ["case", ["get", "unverified"], 0, 1]] },
        attribution,
      });
    }
    const [selectedId, clusterId, countId, iconId] = this.layerIds(sourceId);
    const lowPower: maplibregl.ExpressionSpecification = ["<", ["coalesce", ["get", "kw"], 99], EV_LOW_POWER_KW];
    if (!map.getLayer(selectedId)) {
      map.addLayer({
        id: selectedId,
        type: "circle",
        source: sourceId,
        filter: ["==", ["get", "fid"], ""],
        paint: {
          "circle-radius": 18,
          "circle-color": "rgba(56, 189, 248, 0.22)",
          "circle-stroke-color": "#38bdf8",
          "circle-stroke-width": 2.5,
        },
      });
    }
    if (!map.getLayer(clusterId)) {
      map.addLayer({
        id: clusterId,
        type: "circle",
        source: sourceId,
        filter: ["has", "point_count"],
        paint: {
          "circle-color": [
            "case",
            ["==", ["get", "trusted"], 0],
            "#92400e",
            ["step", ["get", "point_count"], "#14b8a6", 10, "#0d9488", 40, "#0f766e"],
          ],
          "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 40, 26],
          "circle-opacity": 0.86,
          "circle-stroke-width": ["case", ["==", ["get", "trusted"], 0], 1.5, 1],
          "circle-stroke-color": ["case", ["==", ["get", "trusted"], 0], "#fbbf24", "#042f2e"],
        },
      });
    }
    if (!map.getLayer(countId)) {
      map.addLayer({
        id: countId,
        type: "symbol",
        source: sourceId,
        filter: ["has", "point_count"],
        layout: {
          "text-field": ["to-string", ["get", "point_count_abbreviated"]],
          "text-size": 11,
          "text-font": pinFont(),
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: { "text-color": "#f0fdfa", "text-halo-color": "rgba(15, 23, 42, 0.7)", "text-halo-width": 1 },
      });
    }
    if (!map.getLayer(iconId)) {
      map.addLayer({
        id: iconId,
        type: "symbol",
        source: sourceId,
        filter: ["!", ["has", "point_count"]],
        layout: {
          "icon-image": ["case", ["get", "unverified"], BOLT_UNVERIFIED, lowPower, BOLT_DIM, BOLT],
          "icon-size": 1.05,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
        paint: { "icon-opacity": ["case", lowPower, 0.55, 1] },
      });
    }
  },

  layerIds: (s) => [`${s}-selected`, `${s}-clusters`, `${s}-cluster-count`, `${s}-icons`],
  clusterLayerIds: (s) => [`${s}-clusters`, `${s}-cluster-count`],
  pointLayerIds: (s) => [`${s}-icons`],

  setSelected(map, sourceId, fid) {
    const id = `${sourceId}-selected`;
    if (map.getLayer(id)) map.setFilter(id, ["all", ["!", ["has", "point_count"]], ["==", ["get", "fid"], fid ?? ""]]);
  },
};
