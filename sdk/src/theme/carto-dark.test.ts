import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StyleSpecification } from "maplibre-gl";
import { patchDarkMatter, transformDarkMatter } from "./carto-dark.ts";

function cartoLike(): StyleSpecification {
  return {
    version: 8,
    name: "Dark Matter",
    glyphs: "https://example.test/fonts/{fontstack}/{range}.pbf",
    sources: { carto: { type: "vector", url: "https://example.test/tiles.json" } },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#0e0e0e" } },
      { id: "water", type: "fill", source: "carto", "source-layer": "water", paint: { "fill-color": "#2c353c", "fill-antialias": true } },
      { id: "waterway", type: "line", source: "carto", "source-layer": "waterway", paint: { "line-color": "#2c353c" } },
      { id: "landuse_residential", type: "fill", source: "carto", "source-layer": "landuse", paint: { "fill-color": "#0e0e0e" } },
      { id: "building", type: "fill", source: "carto", "source-layer": "building", paint: { "fill-color": "#1a1a1a" } },
      { id: "building-top", type: "fill", source: "carto", "source-layer": "building", paint: { "fill-color": "#1a1a1a" } },
      { id: "road", type: "line", source: "carto", "source-layer": "transportation", paint: { "line-color": "#333" } },
    ] as StyleSpecification["layers"],
  };
}

const paintOf = (style: StyleSpecification, id: string) =>
  (style.layers.find((l) => l.id === id) as { paint?: Record<string, unknown> }).paint!;

describe("patchDarkMatter", () => {
  it("makes water steel blue and lightens towns and buildings", () => {
    const out = patchDarkMatter(cartoLike());
    assert.equal(paintOf(out, "water")["fill-color"], "#35506b");
    assert.equal(paintOf(out, "waterway")["line-color"], "#35506b");
    assert.equal(paintOf(out, "landuse_residential")["fill-color"], "#1b1d23");
    assert.equal(paintOf(out, "building")["fill-color"], "#3f3f3f");
    assert.equal(paintOf(out, "building-top")["fill-outline-color"], "#3f3f3f");
    assert.deepEqual(paintOf(out, "building")["fill-opacity"], { stops: [[13, 0.35], [16, 1]] });
  });

  it("keeps everything it does not tweak", () => {
    const out = patchDarkMatter(cartoLike());
    assert.equal(paintOf(out, "water")["fill-antialias"], true);
    assert.equal(paintOf(out, "road")["line-color"], "#333");
    assert.equal(out.glyphs, "https://example.test/fonts/{fontstack}/{range}.pbf");
    assert.deepEqual(out.sources, cartoLike().sources);
    assert.equal(out.layers.length, cartoLike().layers.length);
  });

  it("does not change the style it was given", () => {
    const input = cartoLike();
    patchDarkMatter(input);
    assert.deepEqual(input, cartoLike());
  });

  it("skips layers CARTO no longer has", () => {
    const style = cartoLike();
    style.layers = style.layers.filter((l) => l.id !== "water" && l.id !== "building");
    const out = patchDarkMatter(style);
    assert.equal(out.layers.length, style.layers.length);
    assert.equal(paintOf(out, "waterway")["line-color"], "#35506b");
  });

  it("rejects something that is not a style", () => {
    assert.throws(() => patchDarkMatter({ version: 8 } as unknown as StyleSpecification));
    assert.throws(() => patchDarkMatter(null as unknown as StyleSpecification));
  });
});

describe("transformDarkMatter", () => {
  it("patches the style MapLibre fetched", () => {
    assert.equal(paintOf(transformDarkMatter(undefined, cartoLike()), "water")["fill-color"], "#35506b");
  });

  it("falls back to the stock style when patching fails", () => {
    const odd = { version: 8, sources: {} } as unknown as StyleSpecification;
    assert.equal(transformDarkMatter(undefined, odd), odd);
  });
});
