import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EV_MAX_RESULTS,
  EV_MIN_ZOOM,
  evPoiUrl,
  evTilePath,
  tileZoomForView,
  tilesForBbox,
  type EvCharger,
  type EvTileResponse,
} from "../../shared/ev-chargers.ts";
import { EvTileSessionCache, evPopupHtml, mergeEvTiles } from "./ev-charger-state.ts";

function tile(z: number, x: number, y: number, chargers: EvCharger[], capped = false): EvTileResponse {
  return { chargers, n: chargers.length, capped: capped || chargers.length >= EV_MAX_RESULTS, z, x, y };
}

const a: EvCharger = {
  id: 1,
  lat: 40.4,
  lng: -3.7,
  title: "Plaza <Main>",
  kw: 22,
  operator: "Grid & Co",
  usage: 1,
  connectors: 2,
};
const b: EvCharger = { ...a, id: 2, title: "Side street", kw: 3.7, operator: null, usage: 4, connectors: 1 };

describe("tileZoomForView", () => {
  it("does not fetch below min zoom and caps tile zoom at 13", () => {
    assert.equal(tileZoomForView(10.9), EV_MIN_ZOOM);
    assert.equal(tileZoomForView(11.2), 11);
    assert.equal(tileZoomForView(14.8), 13);
  });
});

describe("tilesForBbox", () => {
  it("returns the z11 tile that contains central Madrid", () => {
    const tiles = tilesForBbox({ west: -3.71, south: 40.41, east: -3.69, north: 40.43 }, 11);
    assert.ok(tiles.length >= 1 && tiles.length <= 4);
    assert.ok(tiles.every((t) => t.z === 11));
  });
});

describe("EvTileSessionCache", () => {
  it("returns stored tiles and evicts the oldest after 128 entries", () => {
    const cache = new EvTileSessionCache();
    const first = tile(11, 0, 0, [a]);
    cache.set({ z: 11, x: 0, y: 0 }, first);
    assert.equal(cache.get({ z: 11, x: 0, y: 0 })?.n, 1);
    for (let i = 1; i <= 128; i++) {
      cache.set({ z: 11, x: i, y: 0 }, tile(11, i, 0, []));
    }
    assert.equal(cache.size, 128);
    assert.equal(cache.get({ z: 11, x: 0, y: 0 }), undefined);
    assert.ok(cache.get({ z: 11, x: 128, y: 0 }));
  });
});

describe("mergeEvTiles", () => {
  it("dedupes chargers and surfaces the 500 cap", () => {
    const cap: EvCharger[] = Array.from({ length: EV_MAX_RESULTS }, (_, i) => ({ ...a, id: i + 10 }));
    const merged = mergeEvTiles([tile(12, 1, 1, [a, b]), tile(12, 2, 1, [a]), tile(12, 3, 1, cap, true)]);
    assert.equal(merged.features.length, EV_MAX_RESULTS + 2);
    assert.equal(merged.capped, true);
  });

  it("is not capped when every tile is under the limit", () => {
    const merged = mergeEvTiles([tile(12, 1, 1, [a]), tile(12, 1, 2, [b])]);
    assert.equal(merged.capped, false);
    assert.equal(merged.features.length, 2);
  });
});

describe("evPopupHtml", () => {
  it("escapes titles and links to Open Charge Map", () => {
    const html = evPopupHtml(a);
    assert.ok(html.includes("Plaza &lt;Main&gt;"));
    assert.ok(html.includes("22 kW"));
    assert.ok(html.includes("2 Type 2 connectors"));
    assert.ok(html.includes("Grid &amp; Co"));
    assert.ok(html.includes(evPoiUrl(1)));
    assert.ok(!html.includes("Plaza <Main>"));
  });
});

describe("evTilePath", () => {
  it("matches the Worker route", () => {
    assert.equal(evTilePath({ z: 12, x: 3, y: 4 }), "/api/ev/tiles/12/3/4");
  });
});
