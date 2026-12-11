import type { StyleSpecification } from "maplibre-gl";
import { DARK_MATTER_STYLE_URL, transformDarkMatter } from "./carto-dark";
import type { MapThemeId } from "./themes";

export const LIBERTY_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const OPENFREEMAP_GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

/** Raster contour/hillshade tiles. The glyph URL is only there so pin counts can draw text on this style. */
export const TOPO_STYLE: StyleSpecification = {
  version: 8,
  glyphs: OPENFREEMAP_GLYPHS,
  sources: {
    opentopomap: {
      type: "raster",
      tiles: [
        "https://a.tile.opentopomap.org/{z}/{x}/{y}.png",
        "https://b.tile.opentopomap.org/{z}/{x}/{y}.png",
        "https://c.tile.opentopomap.org/{z}/{x}/{y}.png",
      ],
      tileSize: 256,
      maxzoom: 17,
      attribution:
        '© <a href="https://opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA) · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors · SRTM',
    },
  },
  layers: [{ id: "opentopomap", type: "raster", source: "opentopomap" }],
};

export interface BasemapChoice {
  style: string | StyleSpecification;
  transformStyle?: (previous: StyleSpecification | undefined, next: StyleSpecification) => StyleSpecification;
}

export function basemapFor(theme: MapThemeId): BasemapChoice {
  switch (theme) {
    case "light":
      return { style: LIBERTY_STYLE_URL };
    case "topo":
      return { style: TOPO_STYLE };
    default:
      return { style: DARK_MATTER_STYLE_URL, transformStyle: transformDarkMatter };
  }
}

/**
 * Bold font for pin counts. Each basemap serves its own glyph files, so ask for one the active style has:
 * CARTO's (dark) carries Open Sans, OpenFreeMap's (street, topo) carries Noto Sans.
 */
export function boldFontFor(theme: MapThemeId): string[] {
  return theme === "dark" ? ["Open Sans Bold"] : ["Noto Sans Bold"];
}

let activeTheme: MapThemeId = "dark";

export function setActiveTheme(theme: MapThemeId): void {
  activeTheme = theme;
}

/** Font stack for text layers p5n adds on top of the basemap. */
export function pinFont(): string[] {
  return boldFontFor(activeTheme);
}

/** The part of a MapLibre map that switching basemaps needs. */
export interface StyleTarget {
  setStyle(style: string | StyleSpecification, options: { diff: boolean; transformStyle?: BasemapChoice["transformStyle"] }): unknown;
}

/** Put a basemap on the map. `diff: false` because the three styles share no layers worth diffing. */
export function applyBasemap(map: StyleTarget, theme: MapThemeId): void {
  setActiveTheme(theme);
  const { style, transformStyle } = basemapFor(theme);
  map.setStyle(style, { diff: false, transformStyle });
}
