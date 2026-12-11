import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAP_THEMES } from "./themes.ts";
import { DARK_MATTER_STYLE_URL, transformDarkMatter } from "./carto-dark.ts";
import { LIBERTY_STYLE_URL, TOPO_STYLE, applyBasemap, basemapFor, boldFontFor, pinFont } from "./basemap.ts";

describe("basemapFor", () => {
  it("dark is CARTO Dark Matter patched on the fly", () => {
    const b = basemapFor("dark");
    assert.equal(b.style, DARK_MATTER_STYLE_URL);
    assert.equal(b.transformStyle, transformDarkMatter);
  });

  it("light is OpenFreeMap Liberty, unpatched", () => {
    const b = basemapFor("light");
    assert.equal(b.style, LIBERTY_STYLE_URL);
    assert.equal(b.style, "https://tiles.openfreemap.org/styles/liberty");
    assert.equal(b.transformStyle, undefined);
  });

  it("topo is OpenTopoMap raster tiles with credit and zoom cap", () => {
    const b = basemapFor("topo");
    assert.equal(b.style, TOPO_STYLE);
    const src = TOPO_STYLE.sources.opentopomap as { type: string; tiles: string[]; maxzoom: number; attribution: string };
    assert.equal(src.type, "raster");
    assert.equal(src.maxzoom, 17);
    assert.deepEqual(
      src.tiles,
      ["a", "b", "c"].map((s) => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`),
    );
    for (const credit of ["OpenTopoMap", "CC-BY-SA", "OpenStreetMap", "SRTM"]) assert.match(src.attribution, new RegExp(credit));
    assert.ok(TOPO_STYLE.glyphs, "text layers on top of the raster need a glyph source");
  });
});

describe("applyBasemap", () => {
  it("replaces the whole style and picks the matching pin font", () => {
    const calls: { style: unknown; options: { diff: boolean; transformStyle?: unknown } }[] = [];
    const map = { setStyle: (style: unknown, options: never) => void calls.push({ style, options }) };
    for (const theme of ["light", "topo", "dark"] as const) {
      applyBasemap(map, theme);
      const call = calls.at(-1)!;
      assert.equal(call.style, basemapFor(theme).style);
      assert.equal(call.options.diff, false);
      assert.deepEqual(pinFont(), boldFontFor(theme));
    }
    assert.equal(calls.length, 3);
  });

  it("only the dark style is patched", () => {
    const seen: unknown[] = [];
    const map = { setStyle: (_s: unknown, o: { transformStyle?: unknown }) => void seen.push(o.transformStyle) };
    for (const theme of MAP_THEMES) applyBasemap(map, theme);
    assert.deepEqual(seen, [transformDarkMatter, undefined, undefined]);
  });
});

describe("pin fonts", () => {
  it("use a face the active basemap's glyph server has", () => {
    assert.deepEqual(boldFontFor("dark"), ["Open Sans Bold"]);
    assert.deepEqual(boldFontFor("light"), ["Noto Sans Bold"]);
    assert.deepEqual(boldFontFor("topo"), ["Noto Sans Bold"]);
  });
});
