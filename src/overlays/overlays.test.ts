import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";
import { EV_DEFAULT_PLUGS, EV_LAYER_ID, featureHasPlugs, ocmPinUrl, parsePlugs, plugsLabel } from "../../shared/ev-chargers.ts";
import {
  latToTileY,
  lngToTileX,
  overlayTilePath,
  padBbox,
  parseOverlayTilePath,
  tileToBbox,
  tilesForBbox,
  type OverlayFeature,
  type OverlayTileResponse,
} from "../../shared/overlays.ts";
import { findEvChargers, operatorMatchesExclude } from "../mcp-tools.ts";
import { buildOverlayTile, featureTokens, handleOverlayTileRequest, mergeSources, nameTokens, type OverlaySource } from "./engine.ts";
import { LAYERS } from "./layers.ts";
import { buildOcmSearchParams, clearOcmOperatorCache, loadOcmOperators, ocmFeature, ocmFeatures } from "./sources/ocm-chargers.ts";
import { snapshotMemory, snapshotSource } from "./sources/snapshot.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./testdata/${name}`, import.meta.url), "utf8"));
const OFFICIAL: OverlayFeature[] = fixture("es-official-alcala.json");
const OCM_RAW: unknown[] = fixture("ocm-alcala.json");
const ORIGIN = "https://example.test";
const ALCALA = { lat: 37.3376, lng: -5.8571 };
const ALCALA_Z11 = { z: 11, x: lngToTileX(ALCALA.lng, 11), y: latToTileY(ALCALA.lat, 11) };

// --- Workers globals for Node ---
const cache = new Map<string, string>();
(globalThis as any).caches = {
  default: {
    async match(req: Request) {
      const v = cache.get(req.url);
      return v == null ? undefined : new Response(v);
    },
    async put(req: Request, resp: Response) {
      cache.set(req.url, await resp.text());
    },
  },
};
let ocmCalls: Request[] = [];
let ocmStatus = 200;
let ocmFailFirst = 0;
let ocmRetryAfter = "";
let refStatus = 200;
const OCM_OPERATORS = { Operators: [{ ID: 2246, Title: "Acciona" }, { ID: 23, Title: "Tesla" }, { ID: 88, Title: "Zunder" }] };
(globalThis as any).fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, init);
  ocmCalls.push(req);
  if (req.url.includes("referencedata")) {
    if (refStatus !== 200) return new Response("no", { status: refStatus });
    return new Response(JSON.stringify(OCM_OPERATORS), { headers: { "content-type": "application/json" } });
  }
  if (ocmFailFirst > 0) {
    ocmFailFirst--;
    return new Response("slow down", { status: 429, headers: ocmRetryAfter ? { "retry-after": ocmRetryAfter } : {} });
  }
  if (ocmStatus !== 200) return new Response("no", { status: ocmStatus });
  return new Response(JSON.stringify(OCM_RAW), { headers: { "content-type": "application/json" } });
};

function bucket(objects: Record<string, unknown>) {
  const reads: string[] = [];
  return {
    reads,
    async get(key: string) {
      reads.push(key);
      if (!(key in objects)) return null;
      return { json: async () => structuredClone(objects[key]) };
    },
  };
}

function officialBucket() {
  return bucket({
    "overlays/es-official-chargers/manifest.json": { source: "es-official-chargers", built_at: "2026-12-07T09:00:00Z", count: 3, chunk_zoom: 8, chunks: ["123/99"] },
    "overlays/es-official-chargers/8/123/99.json": OFFICIAL,
  });
}

const ctx = { waitUntil: (p: Promise<unknown>) => void p, passThroughOnException() {} } as unknown as ExecutionContext;

beforeEach(() => {
  cache.clear();
  snapshotMemory.clear();
  clearOcmOperatorCache();
  ocmCalls = [];
  ocmStatus = 200;
  ocmFailFirst = 0;
  ocmRetryAfter = "";
  refStatus = 200;
});

describe("normalized plugs", () => {
  it("parses compact plugs and the older string list, and matches a default Type 2 filter", () => {
    const plugs = parsePlugs([{ id: "ccs2", n: 2, kw: 150 }, { id: "type2-tethered", n: 1, kw: 43 }]);
    assert.deepEqual(plugs.map((p) => p.id), ["type2-tethered", "ccs2"]);
    assert.equal(plugsLabel(plugs), "1 × Type 2 cable 43 kW · 2 × CCS2 150 kW");
    assert.equal(featureHasPlugs(plugs, EV_DEFAULT_PLUGS), true);
    assert.equal(featureHasPlugs([{ id: "ccs2", n: 1, kw: 50 }], EV_DEFAULT_PLUGS), false);
    assert.equal(featureHasPlugs(parsePlugs(["Type 2", "CCS"]), ["ccs2"]), true);
  });
});

describe("overlay tile paths and math", () => {
  it("parses layer tile paths and rejects bad ones", () => {
    assert.deepEqual(parseOverlayTilePath("/api/overlays/ev-chargers/tiles/12/2178/1398"), { layer: "ev-chargers", tile: { z: 12, x: 2178, y: 1398 } });
    assert.equal(parseOverlayTilePath("/api/overlays/ev-chargers/tiles/12/2178"), null);
    assert.equal(parseOverlayTilePath("/api/overlays/ev-chargers/tiles/99/0/0"), null);
    assert.equal(parseOverlayTilePath(`/api/overlays/ev-chargers/tiles/11/${2 ** 11}/0`), null);
    assert.equal(overlayTilePath("ev-chargers", { z: 11, x: 1, y: 2 }), "/api/overlays/ev-chargers/tiles/11/1/2");
  });
  it("pads a bbox by meters and covers Madrid with few z11 tiles", () => {
    const b = tileToBbox(ALCALA_Z11);
    const p = padBbox(b, 200);
    assert.ok(Math.abs(p.north - b.north - 200 / 111_320) < 1e-9);
    assert.ok(p.west < b.west && p.east > b.east);
    assert.ok(tilesForBbox({ west: -3.75, south: 40.38, east: -3.65, north: 40.46 }, 11).length <= 4);
  });
});

describe("Open Charge Map adapter", () => {
  it("normalizes a POI with an exact pin link, country, Type 2 power and verified date", () => {
    const f = ocmFeature(OCM_RAW[2])!;
    assert.equal(f.id, "ocm:306204");
    assert.equal(f.url, "https://map.openchargemap.io/?id=306204");
    assert.equal(f.url, ocmPinUrl(306204));
    assert.equal(f.country, "ES");
    assert.equal(f.props.kw, 22, "CCS power must not count as Type 2");
    assert.equal(f.props.connectors, 2);
    assert.deepEqual(f.props.plugs, [
      { id: "type2-tethered", n: 2, kw: 22 },
      { id: "ccs2", n: 2, kw: 150 },
    ]);
    assert.equal(f.updated, "2024-02-01", "falls back to the status update date");
    assert.equal(f.props.verified, null);
    assert.equal(ocmFeature(OCM_RAW[1])!.updated, "2022-09-14");
  });
  it("drops removed and private chargers", () => {
    const ids = ocmFeatures(OCM_RAW).map((f) => f.id);
    assert.deepEqual(ids, ["ocm:205154", "ocm:213037", "ocm:306204", "ocm:507807", "ocm:999003"]);
    const ccs = ocmFeatures(OCM_RAW).find((f) => f.id === "ocm:999003")!;
    assert.deepEqual(ccs.props.plugs, [{ id: "ccs2", n: 2, kw: 150 }]);
    assert.equal(ccs.props.kw, 150);
    assert.equal(ccs.props.connectors, 0);
  });
  it("asks OCM for Type 2 + public usage and keeps the key off the URL", async () => {
    const p = buildOcmSearchParams({ west: -5.9, south: 37.3, east: -5.8, north: 37.4 });
    assert.equal(p.get("boundingbox"), "(37.4,-5.9),(37.3,-5.8)");
    const types = new Set(p.get("connectiontypeid")!.split(","));
    assert.deepEqual(types, new Set(["2", "16", "17", "25", "33", "1036"]));
    assert.equal(p.get("usagetypeid"), "1,4,5,7");
    await buildOverlayTile(LAYERS[EV_LAYER_ID], ALCALA_Z11, { OCM_API_KEY: "secret-key", TILES: officialBucket() } as any);
    const poi = ocmCalls.filter((r) => r.url.includes("/poi/"));
    const ref = ocmCalls.filter((r) => r.url.includes("referencedata"));
    assert.equal(poi.length, 1);
    assert.equal(ref.length, 1);
    assert.ok(!poi[0].url.includes("secret-key") && !ref[0].url.includes("secret-key"));
    assert.equal(poi[0].headers.get("x-api-key"), "secret-key");
    assert.equal(ref[0].headers.get("x-api-key"), "secret-key");
  });
  it("fills operator from cached reference data when compact mode omits the name", async () => {
    assert.equal(ocmFeature(OCM_RAW[1])!.props.operator, null);
    assert.equal(ocmFeature(OCM_RAW[1], new Map([[2246, "Acciona"]]))!.props.operator, "Acciona");
    const withName = { ...(OCM_RAW[1] as object), OperatorID: 2246, OperatorInfo: { Title: "Tesla" } };
    assert.equal(ocmFeature(withName, new Map([[2246, "Acciona"]]))!.props.operator, "Tesla", "a present name wins over the id map");
    const tile = await buildOverlayTile(LAYERS[EV_LAYER_ID], ALCALA_Z11, { OCM_API_KEY: "k", TILES: officialBucket() } as any);
    assert.equal(tile.features.find((f) => f.id === "ocm:213037")?.props.operator, "Acciona");
    ocmCalls = [];
    await loadOcmOperators({ OCM_API_KEY: "k" } as any);
    assert.equal(ocmCalls.length, 0, "the isolate memory cache avoids a second reference fetch");
  });
  it("retries once when OCM throttles a burst, and gives up after that", async () => {
    ocmFailFirst = 1;
    const tile = await buildOverlayTile(LAYERS[EV_LAYER_ID], ALCALA_Z11, { OCM_API_KEY: "k", TILES: officialBucket() } as any);
    assert.equal(tile.sources.ocm, "ok");
    assert.equal(ocmCalls.filter((r) => r.url.includes("/poi/")).length, 2);
    ocmCalls = [];
    ocmFailFirst = 5;
    const failed = await buildOverlayTile(LAYERS[EV_LAYER_ID], ALCALA_Z11, { OCM_API_KEY: "k", TILES: officialBucket() } as any);
    assert.equal(failed.sources.ocm, "error");
    assert.equal(ocmCalls.filter((r) => r.url.includes("/poi/")).length, 2, "one retry, not a loop");
  });
  it("waits for Retry-After (capped) and reports it when it still fails", async () => {
    ocmFailFirst = 5;
    ocmRetryAfter = "1";
    const t0 = Date.now();
    const tile = await buildOverlayTile(LAYERS[EV_LAYER_ID], ALCALA_Z11, { OCM_API_KEY: "k", TILES: officialBucket() } as any);
    assert.ok(Date.now() - t0 >= 900, "waited about a second before the retry");
    assert.equal(tile.errors?.ocm, "OCM HTTP 429 (retry-after 1)");
  });
  it("ignores chargers OCM places at or next to 0,0", () => {
    const unlocated = { ...(OCM_RAW[2] as any), ID: 1, AddressInfo: { ...(OCM_RAW[2] as any).AddressInfo, Latitude: 0, Longitude: 0 } };
    assert.equal(ocmFeature(unlocated), null);
    const nearly = { ...unlocated, AddressInfo: { ...unlocated.AddressInfo, Latitude: 0.00003, Longitude: 0.00039 } };
    assert.equal(ocmFeature(nearly), null, "junk a few metres off 0,0 goes too");
    assert.ok(ocmFeature(OCM_RAW[2]));
  });
  it("still returns chargers when reference data is down", async () => {
    refStatus = 500;
    const tile = await buildOverlayTile(LAYERS[EV_LAYER_ID], ALCALA_Z11, { OCM_API_KEY: "k", TILES: officialBucket() } as any);
    assert.equal(tile.sources.ocm, "ok");
    assert.equal(tile.features.find((f) => f.id === "ocm:213037")?.props.operator, null);
  });
});

describe("EV layer merge around Alcalá de Guadaíra", () => {
  it("keeps official sites, merges OCM duplicates into them and flags OCM-only Spanish chargers", async () => {
    const tile = await buildOverlayTile(LAYERS[EV_LAYER_ID], ALCALA_Z11, { OCM_API_KEY: "k", TILES: officialBucket() } as any);
    assert.deepEqual(tile.sources, { "es-official-chargers": "ok", ocm: "ok" });
    const byId = new Map(tile.features.map((f) => [f.id, f]));

    const merged = byId.get("es-official-chargers:2024001845")!;
    assert.equal(merged.title, "Mercadona Alcalá de Guadaíra", "a real name beats a generated register title");
    assert.equal(merged.props.title_generated, undefined);
    assert.equal(merged.flags, undefined);
    assert.equal(merged.url, null);
    assert.deepEqual(merged.also, [{ source: "ocm", id: "ocm:205154", url: "https://map.openchargemap.io/?id=205154", title: "Mercadona Alcalá de Guadaíra" }]);
    assert.ok(!byId.has("ocm:205154"), "the OCM duplicate is not drawn twice");

    for (const id of ["ocm:213037", "ocm:306204", "ocm:507807"]) {
      assert.deepEqual(byId.get(id)?.flags, ["not-in-register"], `${id} (e.g. Zacatín) is OCM-only`);
    }
    const official = tile.features.filter((f) => f.source === "es-official-chargers");
    assert.ok(official.every((f) => !f.flags));
  });

  it("does not flag anything when the register is unavailable", async () => {
    const tile = await buildOverlayTile(LAYERS[EV_LAYER_ID], ALCALA_Z11, { OCM_API_KEY: "k", TILES: bucket({}) } as any);
    assert.deepEqual(tile.sources, { "es-official-chargers": "error", ocm: "ok" });
    assert.ok(tile.features.length >= 4);
    assert.ok(tile.features.every((f) => !f.flags));
  });

  it("merges by name up to 200 m but not unrelated neighbours", () => {
    const src = (id: string, authoritativeFor?: string[]): OverlaySource => ({ id, authoritativeFor, fetch: async () => ({ features: [] }) });
    const f = (source: string, id: string, lat: number, title: string): OverlayFeature => ({ id: `${source}:${id}`, source, lat, lng: -5.85, title, url: null, updated: null, country: "ES", props: {} });
    const out = mergeSources(LAYERS[EV_LAYER_ID], [
      { source: src("a", ["ES"]), ok: true, features: [f("a", "1", 37.3, "Hotel Sol"), f("a", "2", 37.31, "Garage")] },
      { source: src("b"), ok: true, features: [f("b", "1", 37.3013, "Sol Hotel parking"), f("b", "2", 37.3113, "Bakery")] },
    ]);
    assert.deepEqual(out.map((x) => x.id), ["a:1", "a:2", "b:2"]);
    assert.deepEqual(out[2].flags, ["not-in-register"]);
    assert.deepEqual([...nameTokens("C.C. Los Alcores (Zunder)", "Iberdrola")], ["alcores", "zunder", "iberdrola"]);
  });

  it("does not merge neighbours that only share their town's name", () => {
    const src = (id: string, authoritativeFor?: string[]): OverlaySource => ({ id, authoritativeFor, fetch: async () => ({ features: [] }) });
    const official: OverlayFeature = { id: "a:1", source: "a", lat: 37.39, lng: -5.98, title: "Parque Estoril. Sevilla", url: null, updated: null, country: "ES", props: { address: "Calle Estoril, 2, Sevilla" } };
    const other: OverlayFeature = { id: "b:1", source: "b", lat: 37.3912, lng: -5.98, title: "Ayunt. Sevilla: Calle Gema", url: null, updated: null, country: "ES", props: { address: "Calle Gema, Sevilla" } };
    const out = mergeSources(LAYERS[EV_LAYER_ID], [
      { source: src("a", ["ES"]), ok: true, features: [official] },
      { source: src("b"), ok: true, features: [other] },
    ]);
    assert.deepEqual(out.map((x) => x.id), ["a:1", "b:1"]);
    assert.deepEqual([...featureTokens(official)], ["parque", "estoril"]);
  });
});

describe("overlay tile route", () => {
  const env = () => ({ OCM_API_KEY: "k", TILES: officialBucket() }) as any;
  const get = (path: string, e = env()) => handleOverlayTileRequest(new Request(`${ORIGIN}${path}`), e, ctx, LAYERS);

  it("serves a tile, then a cache hit without calling upstream again", async () => {
    const path = overlayTilePath(EV_LAYER_ID, ALCALA_Z11);
    const e = env();
    const first = await get(path, e);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("x-p5n-overlay-cache"), "MISS");
    await new Promise((r) => setTimeout(r, 0));
    const second = await get(path, e);
    assert.equal(second.headers.get("x-p5n-overlay-cache"), "HIT");
    const body = (await second.json()) as OverlayTileResponse;
    assert.equal(body.layer, EV_LAYER_ID);
    assert.equal(ocmCalls.filter((r) => r.url.includes("/poi/")).length, 1);
    assert.equal(ocmCalls.filter((r) => r.url.includes("referencedata")).length, 1);
  });

  it("reuses a snapshot chunk across tiles in the same isolate", async () => {
    const e = env();
    await get(overlayTilePath(EV_LAYER_ID, ALCALA_Z11), e);
    await get(overlayTilePath(EV_LAYER_ID, { z: 12, x: ALCALA_Z11.x * 2, y: ALCALA_Z11.y * 2 }), e);
    assert.equal(e.TILES.reads.filter((k: string) => k.endsWith("123/99.json")).length, 1);
    assert.equal(e.TILES.reads.filter((k: string) => k.endsWith("manifest.json")).length, 1);
  });

  it("rejects unknown layers, low zooms and bad paths; 502 when every source fails", async () => {
    assert.equal((await get("/api/overlays/nope/tiles/12/0/0")).status, 404);
    assert.equal((await get("/api/overlays/ev-chargers/tiles/10/0/0")).status, 400);
    assert.equal((await get("/api/overlays/ev-chargers/tiles/x")).status, 400);
    ocmStatus = 500;
    const r = await get(overlayTilePath(EV_LAYER_ID, ALCALA_Z11), { OCM_API_KEY: "k", TILES: bucket({}) } as any);
    assert.equal(r.status, 502);
  });

  it("says why a source failed on a degraded tile", async () => {
    ocmStatus = 500;
    const r = await get(overlayTilePath(EV_LAYER_ID, ALCALA_Z11));
    const body = (await r.json()) as OverlayTileResponse;
    assert.equal(body.sources.ocm, "error");
    assert.equal(body.errors?.ocm, "OCM HTTP 500");
    assert.ok(!JSON.stringify(body.errors).includes("secret"));
  });

  it("caches a degraded tile only briefly", async () => {
    ocmStatus = 500;
    const r = await get(overlayTilePath(EV_LAYER_ID, ALCALA_Z11));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "public, max-age=300");
  });
});

describe("snapshot source", () => {
  it("returns only features inside the bbox and errors when nothing is published", async () => {
    const s = snapshotSource("es-official-chargers");
    const { features } = await s.fetch({ west: -5.86, south: 37.33, east: -5.84, north: 37.35 }, { TILES: officialBucket() } as any);
    assert.deepEqual(features.map((f) => f.id), ["es-official-chargers:2024001845"]);
    snapshotMemory.clear();
    await assert.rejects(s.fetch({ west: -5.86, south: 37.33, east: -5.84, north: 37.35 }, { TILES: bucket({}) } as any), /not published/);
  });
});

describe("find_ev_chargers (MCP)", () => {
  it("returns source, register flag, last verified date, Google Maps and exact source pin", async () => {
    const out: any = await findEvChargers.run(
      { lat: ALCALA.lat, lng: ALCALA.lng, radius_km: 3 },
      { env: { OCM_API_KEY: "k", TILES: officialBucket() } as any, ctx, origin: ORIGIN, apiBase: "https://api.test" },
    );
    const zac = out.chargers.find((c: any) => c.title === "E.S. Zacatín");
    assert.equal(zac.in_official_register, false);
    assert.equal(zac.source, "Open Charge Map");
    assert.equal(zac.last_verified, "2022-09-14");
    assert.equal(zac.source_url, "https://map.openchargemap.io/?id=213037");
    assert.equal(zac.maps_url, "https://www.google.com/maps/search/?api=1&query=37.352257,-5.846771");
    const merc = out.chargers.find((c: any) => c.title === "Mercadona Alcalá de Guadaíra");
    assert.equal(merc.in_official_register, true);
    assert.equal(merc.source, "Spain's official register (DGT/MITECO)");
    assert.equal(merc.last_verified, "2025-04-07");
    assert.equal(merc.source_url, "https://map.openchargemap.io/?id=205154", "no official page, so the merged OCM pin");
    assert.equal(merc.hours, "Mon–Fri 09:00–21:30 · closed Sat–Sun");
    assert.equal(zac.operator, "Acciona");
    assert.equal(merc.operator, "Iberdrola");
    assert.ok(out.chargers.every((c: any, i: number, a: any[]) => i === 0 || a[i - 1].distance_km <= c.distance_km));
    assert.match(out.attribution, /DGT\/MITECO/);
  });
  it("exclude_operators drops a network by case-insensitive substring", async () => {
    assert.equal(operatorMatchesExclude("ACCIONA Recarga", ["acciona"]), true);
    assert.equal(operatorMatchesExclude("Iberdrola", ["acciona"]), false);
    assert.equal(operatorMatchesExclude(null, ["acciona"]), false);
    const tc = { env: { OCM_API_KEY: "k", TILES: officialBucket() } as any, ctx, origin: ORIGIN, apiBase: "https://api.test" };
    const all: any = await findEvChargers.run({ lat: ALCALA.lat, lng: ALCALA.lng, radius_km: 3 }, tc);
    const hidden: any = await findEvChargers.run({ lat: ALCALA.lat, lng: ALCALA.lng, radius_km: 3, exclude_operators: ["ACCIONA"] }, tc);
    assert.ok(all.chargers.some((c: any) => c.id === "ocm:213037"));
    assert.ok(hidden.chargers.every((c: any) => c.id !== "ocm:213037" && !/acciona/i.test(c.operator ?? "")));
    assert.equal(hidden.matched, all.matched - 1);
    assert.ok(hidden.chargers.some((c: any) => c.title === "Mercadona Alcalá de Guadaíra"));
    assert.ok(all.chargers.every((c: any) => c.id !== "ocm:999003"), "CCS-only is hidden by the default Type 2 filter");
    const obramat = all.chargers.find((c: any) => c.id === "ocm:306204");
    assert.equal(obramat.operator, "Zunder");
    assert.ok(obramat.connectors.some((p: any) => p.type === "type2-tethered"));
    assert.ok(obramat.connectors.some((p: any) => p.type === "ccs2" && p.kw === 150));
  });
  it("include_operators and connector_types narrow the list", async () => {
    const tc = { env: { OCM_API_KEY: "k", TILES: officialBucket() } as any, ctx, origin: ORIGIN, apiBase: "https://api.test" };
    const zunder: any = await findEvChargers.run({ lat: ALCALA.lat, lng: ALCALA.lng, radius_km: 3, include_operators: ["zunder"] }, tc);
    assert.ok(zunder.chargers.length >= 1);
    assert.ok(zunder.chargers.every((c: any) => /zunder/i.test(c.operator ?? "")));
    assert.ok(zunder.chargers.some((c: any) => c.id === "ocm:306204"));
    const ccs: any = await findEvChargers.run({ lat: ALCALA.lat, lng: ALCALA.lng, radius_km: 3, connector_types: ["ccs2"] }, tc);
    assert.ok(ccs.chargers.some((c: any) => c.id === "ocm:999003"));
    assert.ok(ccs.chargers.some((c: any) => c.id === "ocm:306204"), "combo sites stay when asking for CCS2");
    await assert.rejects(findEvChargers.run({ lat: ALCALA.lat, lng: ALCALA.lng, connector_types: ["usb"] }, tc), /connector_types values/);
  });
});
