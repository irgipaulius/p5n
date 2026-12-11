import type { StyleSpecification } from "maplibre-gl";

export const DARK_MATTER_STYLE_URL = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

const WATER = "#35506b";
const BUILT_UP_LAND = "#1b1d23";
const BUILDING = "#3f3f3f";
const BUILDING_FADE_IN = { stops: [[13, 0.35], [16, 1]] };

type Layer = StyleSpecification["layers"][number];
type Paint = Record<string, unknown>;

/** Which paint properties to replace on which Dark Matter layers. Layers CARTO renames are skipped. */
const TWEAKS: Record<string, Paint> = {
  water: { "fill-color": WATER },
  waterway: { "line-color": WATER },
  landuse_residential: { "fill-color": BUILT_UP_LAND },
  building: { "fill-color": BUILDING, "fill-opacity": BUILDING_FADE_IN },
  "building-top": { "fill-color": BUILDING, "fill-outline-color": BUILDING, "fill-opacity": BUILDING_FADE_IN },
};

/**
 * CARTO Dark Matter with clearer water and built-up areas: steel-blue water, towns a shade lighter than the
 * countryside, buildings from zoom 13. Works on a copy of CARTO's live style, so their tile URLs stay theirs.
 * Throws when the input is not a style, so the caller can use the stock style instead.
 */
export function patchDarkMatter(style: StyleSpecification): StyleSpecification {
  if (!style || !Array.isArray(style.layers)) throw new Error("not a map style");
  const layers = style.layers.map((layer: Layer) => {
    const tweak = TWEAKS[layer.id];
    if (!tweak) return layer;
    return { ...layer, paint: { ...("paint" in layer ? layer.paint : {}), ...structuredClone(tweak) } } as Layer;
  });
  return { ...style, layers };
}

/** MapLibre `transformStyle` hook: patch what CARTO sends, keep it as sent if patching fails. */
export function transformDarkMatter(_previous: StyleSpecification | undefined, next: StyleSpecification): StyleSpecification {
  try {
    return patchDarkMatter(next);
  } catch {
    return next;
  }
}
