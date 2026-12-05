import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EV_CONNECTION_TYPE_IDS,
  EV_MAX_RESULTS,
  EV_MAX_ZOOM,
  EV_MIN_ZOOM,
  EV_USAGE_TYPE_IDS,
  ocmBoundingBoxParam,
  parseEvTilePath,
  tileCacheKey,
  tileToBbox,
  tilesForBbox,
} from "../shared/ev-chargers.ts";
import {
  buildOcmSearchParams,
  evCacheRequest,
  trimOcmPoi,
  trimOcmPois,
} from "./ev-chargers.ts";

describe("parseEvTilePath", () => {
  it("parses a valid z/x/y path", () => {
    assert.deepEqual(parseEvTilePath("/api/ev/tiles/12/2178/1398"), { z: 12, x: 2178, y: 1398 });
    assert.deepEqual(parseEvTilePath("/api/ev/tiles/11/0/0/"), { z: 11, x: 0, y: 0 });
  });

  it("rejects bad paths and out-of-range indexes", () => {
    assert.equal(parseEvTilePath("/api/ev/tiles/12/2178"), null);
    assert.equal(parseEvTilePath("/api/ev/bbox/12/1/1"), null);
    assert.equal(parseEvTilePath("/api/ev/tiles/12/-1/0"), null);
    assert.equal(parseEvTilePath("/api/ev/tiles/99/0/0"), null);
    const n = 2 ** 11;
    assert.equal(parseEvTilePath(`/api/ev/tiles/11/${n}/0`), null);
    assert.ok(parseEvTilePath(`/api/ev/tiles/${EV_MAX_ZOOM}/0/0`));
  });
});

describe("tileToBbox and OCM boundingbox", () => {
  it("returns the world at z0", () => {
    const bbox = tileToBbox({ z: 0, x: 0, y: 0 });
    assert.ok(Math.abs(bbox.west + 180) < 1e-9);
    assert.ok(Math.abs(bbox.east - 180) < 1e-9);
    assert.ok(bbox.north > 85);
    assert.ok(bbox.south < -85);
  });

  it("builds the OCM top-left / bottom-right pair", () => {
    const bbox = { west: 11.5, south: 48.1, east: 11.6, north: 48.2 };
    assert.equal(ocmBoundingBoxParam(bbox), "(48.2,11.5),(48.1,11.6)");
  });

  it("keeps child tiles inside their parent", () => {
    const parent = tileToBbox({ z: 11, x: 1075, y: 687 });
    const child = tileToBbox({ z: 12, x: 2150, y: 1374 });
    assert.ok(child.west >= parent.west - 1e-9);
    assert.ok(child.east <= parent.east + 1e-9);
    assert.ok(child.south >= parent.south - 1e-9);
    assert.ok(child.north <= parent.north + 1e-9);
  });
});

describe("buildOcmSearchParams", () => {
  it("asks for Type 2, public usage, compact output, and the 500 cap", () => {
    const params = buildOcmSearchParams({ z: 12, x: 2074, y: 1409 });
    assert.equal(params.get("connectiontypeid"), EV_CONNECTION_TYPE_IDS);
    assert.equal(params.get("usagetypeid"), EV_USAGE_TYPE_IDS);
    assert.equal(params.get("compact"), "true");
    assert.equal(params.get("verbose"), "false");
    assert.equal(params.get("maxresults"), String(EV_MAX_RESULTS));
    assert.equal(params.get("output"), "json");
    assert.equal(params.get("client"), "p5n");
    const box = params.get("boundingbox") ?? "";
    assert.match(box, /^\(-?\d+(\.\d+)?,-?\d+(\.\d+)?\),\(-?\d+(\.\d+)?,-?\d+(\.\d+)?\)$/);
    assert.equal(params.get("key"), null);
    assert.ok(!box.toLowerCase().includes("key"));
  });
});

describe("evCacheRequest", () => {
  it("keys the Cache API by tile path only", () => {
    const req = evCacheRequest(new Request("https://example.test/api/ev/tiles/12/1/2?foo=1"), {
      z: 12,
      x: 1,
      y: 2,
    });
    const url = new URL(req.url);
    assert.equal(url.pathname, "/api/ev/tiles/12/1/2");
    assert.equal(url.search, "");
    assert.equal(req.method, "GET");
    assert.equal(tileCacheKey({ z: 12, x: 1, y: 2 }), "12/1/2");
  });
});

describe("trimOcmPoi", () => {
  const publicType2 = {
    ID: 99,
    UsageTypeID: 1,
    OperatorInfo: { Title: "  City Grid  " },
    AddressInfo: { Title: "Market Square", Latitude: 54.687, Longitude: 25.28 },
    Connections: [
      { ConnectionTypeID: 25, PowerKW: 22, Quantity: 2 },
      { ConnectionTypeID: 33, PowerKW: 150, Quantity: 1 },
    ],
  };

  it("keeps Type 2 power and connector count, ignoring CCS", () => {
    const charger = trimOcmPoi(publicType2);
    assert.deepEqual(charger, {
      id: 99,
      lat: 54.687,
      lng: 25.28,
      title: "Market Square",
      kw: 22,
      operator: "City Grid",
      usage: 1,
      connectors: 2,
    });
  });

  it("drops private and unknown access, and incomplete rows", () => {
    assert.equal(trimOcmPoi({ ...publicType2, UsageTypeID: 2 }), null);
    assert.equal(trimOcmPoi({ ...publicType2, UsageTypeID: 0 }), null);
    assert.equal(trimOcmPoi({ ...publicType2, UsageTypeID: 6 }), null);
    assert.equal(trimOcmPoi({ ...publicType2, ID: null }), null);
    assert.equal(trimOcmPoi({ ...publicType2, AddressInfo: { Title: "x", Latitude: 200, Longitude: 0 } }), null);
  });

  it("allows a missing operator and counts connections without Quantity", () => {
    const charger = trimOcmPoi({
      ID: "7",
      UsageTypeID: "4",
      AddressInfo: { Title: "", Latitude: "40.4", Longitude: "-3.7" },
      Connections: [{ ConnectionTypeID: 1036, PowerKW: "7" }],
    });
    assert.equal(charger?.id, 7);
    assert.equal(charger?.title, "Charger 7");
    assert.equal(charger?.operator, null);
    assert.equal(charger?.usage, 4);
    assert.equal(charger?.kw, 7);
    assert.equal(charger?.connectors, 1);
  });

  it("dedupes ids and flags the 500 cap via length", () => {
    const list = trimOcmPois([publicType2, publicType2, { ID: 1 }]);
    assert.equal(list.length, 1);
    assert.equal(list.length >= EV_MAX_RESULTS, false);
  });
});

describe("tilesForBbox", () => {
  it("covers Madrid at z11 with a handful of tiles", () => {
    const tiles = tilesForBbox({ west: -3.8, south: 40.35, east: -3.6, north: 40.5 }, 11);
    assert.ok(tiles.length >= 1 && tiles.length <= 16);
    assert.ok(tiles.every((t) => t.z === 11));
  });
});

void EV_MIN_ZOOM;
