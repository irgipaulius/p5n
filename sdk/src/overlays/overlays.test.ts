import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OVERLAY_LAYERS, overlayTilePath, parseOverlayTilePath, tileZoomForView, type OverlayFeature, type OverlayTileResponse } from "../../../shared/overlays.ts";
import { OverlayTileSessionCache, mergeOverlayTiles, overlayGeoJson, shownOverlayFeatures } from "./state.ts";
import {
  HIDDEN_EV_OPERATORS_KEY,
  EV_NETWORK_MODE_KEY,
  EV_PLUGS_KEY,
  loadHiddenOperators,
  loadNetworkMode,
  loadSelectedPlugs,
  saveSelectedPlugs,
  operatorChips,
  operatorIsFiltered,
  operatorIsHidden,
  operatorNetworkKey,
  saveHiddenOperators,
  saveNetworkMode,
  visibleOverlayFeatures,
} from "./operators.ts";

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

describe("hide-network helpers", () => {
  const f = (id: string, operator: string | null): OverlayFeature =>
    feature(id, { props: { operator, kw: 22 } });

  it("treats Acciona variants as one network and leaves others visible", () => {
    assert.equal(operatorNetworkKey("ACCIONA Recarga"), "acciona");
    assert.equal(operatorIsHidden("ACCIONA Recarga", ["acciona"]), true);
    assert.equal(operatorIsHidden("Acciona", ["ACCIONA Recarga"]), true);
    assert.equal(operatorIsHidden("Iberdrola", ["acciona"]), false);
    assert.equal(operatorIsHidden(null, ["acciona"]), false);
    const shown = visibleOverlayFeatures(
      [f("ocm:302525", "Acciona"), f("es:1", "ACCIONA Recarga"), f("es:2", "Iberdrola")],
      ["acciona"],
    );
    assert.deepEqual(shown.map((x) => x.id), ["es:2"]);
    assert.equal(operatorIsFiltered("Zunder", ["zunder"], "only"), false);
    assert.equal(operatorIsFiltered("Iberdrola", ["zunder"], "only"), true);
    assert.equal(operatorIsFiltered(null, ["zunder"], "only"), true);
    assert.deepEqual(visibleOverlayFeatures([f("a", "Zunder"), f("b", "Iberdrola")], ["zunder"], "only").map((x) => x.id), ["a"]);
  });

  it("builds one chip per network and keeps a hidden network that is no longer in view", () => {
    const chips = operatorChips([f("a", "ACCIONA Recarga"), f("b", "Acciona"), f("c", "Iberdrola")], ["zunder"]);
    assert.deepEqual(chips.map((c) => c.key), ["acciona", "iberdrola", "zunder"]);
    assert.equal(chips.find((c) => c.key === "acciona")?.label, "Acciona");
    const hidden = operatorChips([f("a", "ACCIONA - Cargacoches")], ["acciona"]);
    assert.equal(hidden.find((c) => c.key === "acciona")?.label, "ACCIONA - Cargacoches");
    assert.equal(operatorChips([], ["acciona"])[0].label, "Acciona");
  });

  it("persists hidden networks in localStorage across reloads", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveHiddenOperators(["ACCIONA Recarga", "Iberdrola"], storage);
    assert.equal(mem.get(HIDDEN_EV_OPERATORS_KEY), JSON.stringify(["acciona", "iberdrola"]));
    assert.deepEqual(loadHiddenOperators(storage), ["acciona", "iberdrola"]);
    assert.deepEqual(loadHiddenOperators({ getItem: () => "not-json" }), []);
    saveNetworkMode("only", storage);
    assert.equal(mem.get(EV_NETWORK_MODE_KEY), "only");
    assert.equal(loadNetworkMode(storage), "only");
    assert.equal(loadNetworkMode({ getItem: () => null }), "hide");
    saveSelectedPlugs(["ccs2"], storage);
    assert.equal(mem.get(EV_PLUGS_KEY), JSON.stringify(["ccs2"]));
    assert.deepEqual(loadSelectedPlugs(storage), ["ccs2"]);
    assert.deepEqual(loadSelectedPlugs({ getItem: () => null }), ["type2-socket", "type2-tethered"]);
    assert.deepEqual(loadSelectedPlugs({ getItem: () => JSON.stringify(["nope"]) }), ["type2-socket", "type2-tethered"]);
  });
});

describe("what the filters leave visible", () => {
  const f = (id: string, operator: string, plug: string): OverlayFeature =>
    feature(id, { props: { operator, plugs: [{ id: plug, n: 1 }] } });
  const all = [f("a", "Zunder", "type2-socket"), f("b", "Tesla", "chademo"), f("c", "Iberdrola", "ccs2")];
  it("applies the network and socket filters together", () => {
    assert.deepEqual(shownOverlayFeatures(all, [], "hide", ["type2-socket", "ccs2"]).map((x) => x.id), ["a", "c"]);
    assert.deepEqual(shownOverlayFeatures(all, ["tesla"], "only", ["chademo"]).map((x) => x.id), ["b"]);
  });
  it("can leave nothing, which is what the empty state reports", () => {
    assert.equal(shownOverlayFeatures(all, ["nobody"], "only", ["type2-socket"]).length, 0);
  });
});
