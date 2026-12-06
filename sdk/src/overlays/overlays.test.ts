import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OVERLAY_LAYERS, overlayTilePath, parseOverlayTilePath, tileZoomForView, type OverlayFeature, type OverlayTileResponse } from "../../../shared/overlays.ts";
import { OverlayTileSessionCache, mergeOverlayTiles, overlayGeoJson } from "./state.ts";

const EV = OVERLAY_LAYERS["ev-chargers"];

function feature(id: string, extra: Partial<OverlayFeature> = {}): OverlayFeature {
  return { id, source: "ocm", lat: 37.3, lng: -5.8, title: id, url: null, updated: null, country: "ES", props: { kw: 22 }, ...extra };
}

function tile(x: number, features: OverlayFeature[], capped = false): OverlayTileResponse {
  return { layer: "ev-chargers", z: 12, x, y: 1, features, n: features.length, capped, sources: { ocm: "ok" } };
}

describe("overlay tiles on the client", () => {
  it("does not fetch below min zoom and shares tiles above zoom 13", () => {
    assert.equal(tileZoomForView(9.5, EV), 11);
    assert.equal(tileZoomForView(12.7, EV), 12);
    assert.equal(tileZoomForView(17, EV), 13);
  });

  it("builds the same path the Worker parses", () => {
    const path = overlayTilePath("ev-chargers", { z: 12, x: 2005, y: 1593 });
    assert.deepEqual(parseOverlayTilePath(path), { layer: "ev-chargers", tile: { z: 12, x: 2005, y: 1593 } });
  });

  it("session cache returns stored tiles and evicts the oldest after 128", () => {
    const c = new OverlayTileSessionCache();
    for (let i = 0; i < 130; i++) c.set({ z: 12, x: i, y: 1 }, tile(i, []));
    assert.equal(c.size, 128);
    assert.equal(c.get({ z: 12, x: 0, y: 1 }), undefined);
    assert.ok(c.get({ z: 12, x: 129, y: 1 }));
  });

  it("merges tiles without duplicates and surfaces the cap", () => {
    const a = feature("ocm:1");
    const merged = mergeOverlayTiles([tile(1, [a, feature("ocm:2")]), tile(2, [a], true)]);
    assert.deepEqual(merged.features.map((f) => f.id), ["ocm:1", "ocm:2"]);
    assert.equal(merged.capped, true);
    assert.equal(mergeOverlayTiles([tile(1, [a])]).capped, false);
  });

  it("emits GeoJSON with style props and the feature id", () => {
    const fc = overlayGeoJson([feature("ocm:7", { flags: ["not-in-register"] })], (f) => ({ kw: f.props.kw as number, unverified: !!f.flags?.length }));
    assert.deepEqual(fc.features[0], {
      type: "Feature",
      geometry: { type: "Point", coordinates: [-5.8, 37.3] },
      properties: { kw: 22, unverified: true, fid: "ocm:7" },
    });
  });
});

describe("EV charger style", () => {
  it("marks register-missing chargers and passes kW for dimming", async () => {
    const { evChargerStyle } = await import("../layers/ev-chargers.ts");
    assert.deepEqual(evChargerStyle.properties(feature("ocm:1", { flags: ["not-in-register"] })), { kw: 22, unverified: true });
    assert.deepEqual(evChargerStyle.properties(feature("es:1", { props: { kw: "x" } })), { kw: null, unverified: false });
    assert.deepEqual(evChargerStyle.layerIds("overlay-ev-chargers"), [
      "overlay-ev-chargers-selected",
      "overlay-ev-chargers-clusters",
      "overlay-ev-chargers-cluster-count",
      "overlay-ev-chargers-icons",
    ]);
  });
});
