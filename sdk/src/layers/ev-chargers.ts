import type maplibregl from "maplibre-gl";
import { EV_LOW_POWER_KW, EV_SOURCE_ID } from "../../../shared/ev-chargers";

const BOLT_SRC = "ev-bolt";
const BOLT_DIM_SRC = "ev-bolt-dim";

function boltSvg(fill: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="11" fill="${fill}" stroke="#0f172a" stroke-width="1.2"/>
    <path fill="#f8fafc" d="M13.2 4.5 6.8 13.2h4.1l-1.2 6.3 7.2-9.6h-4.2z"/>
  </svg>`;
}

function svgToImage(svg: string, size: number): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(size, size);
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

export async function registerEvIcons(map: maplibregl.Map): Promise<void> {
  if (!map.hasImage(BOLT_SRC)) {
    map.addImage(BOLT_SRC, await svgToImage(boltSvg("#14b8a6"), 32), { pixelRatio: 2 });
  }
  if (!map.hasImage(BOLT_DIM_SRC)) {
    map.addImage(BOLT_DIM_SRC, await svgToImage(boltSvg("#5eead4"), 32), { pixelRatio: 2 });
  }
}

export function evLayerIds(sourceId = EV_SOURCE_ID): string[] {
  return [`${sourceId}-clusters`, `${sourceId}-cluster-count`, `${sourceId}-icons`];
}

export function removeEvLayers(map: maplibregl.Map, sourceId = EV_SOURCE_ID): void {
  for (const id of evLayerIds(sourceId)) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  if (map.getSource(sourceId)) map.removeSource(sourceId);
}

export function addEvChargerSourceAndLayers(map: maplibregl.Map, sourceId = EV_SOURCE_ID): void {
  if (!map.getSource(sourceId)) {
    map.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      promoteId: "id",
      cluster: true,
      clusterMaxZoom: 14,
      clusterRadius: 42,
      attribution:
        'Charging data © <a href="https://openchargemap.org" target="_blank" rel="noopener">Open Charge Map</a> contributors',
    });
  }

  const clusterId = `${sourceId}-clusters`;
  const countId = `${sourceId}-cluster-count`;
  const iconId = `${sourceId}-icons`;

  if (!map.getLayer(clusterId)) {
    map.addLayer({
      id: clusterId,
      type: "circle",
      source: sourceId,
      filter: ["has", "point_count"],
      paint: {
        "circle-color": [
          "step",
          ["get", "point_count"],
          "#14b8a6",
          10,
          "#0d9488",
          40,
          "#0f766e",
        ],
        "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 40, 26],
        "circle-opacity": 0.86,
        "circle-stroke-width": 1,
        "circle-stroke-color": "#042f2e",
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
        "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"],
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: {
        "text-color": "#f0fdfa",
        "text-halo-color": "rgba(15, 23, 42, 0.7)",
        "text-halo-width": 1,
      },
    });
  }

  if (!map.getLayer(iconId)) {
    map.addLayer({
      id: iconId,
      type: "symbol",
      source: sourceId,
      filter: ["!", ["has", "point_count"]],
      layout: {
        "icon-image": [
          "case",
          ["<", ["coalesce", ["get", "kw"], 99], EV_LOW_POWER_KW],
          BOLT_DIM_SRC,
          BOLT_SRC,
        ],
        "icon-size": 0.9,
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        "icon-opacity": [
          "case",
          ["<", ["coalesce", ["get", "kw"], 99], EV_LOW_POWER_KW],
          0.55,
          1,
        ],
      },
    });
  }
}
