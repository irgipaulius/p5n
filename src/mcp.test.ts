import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AMENITIES, amenityKeys, amenityMask, bboxAround, googleMapsUrl, snapBbox, spotUrl, typeCodesForKeys, ToolInputError } from "../shared/mcp-catalog.ts";
import { buildSearchQuery, evTilesFor, findEvChargers, getSpot, parseArea, price, searchSpots, shapePhoton, shapeSpot, type ToolContext } from "./mcp-tools.ts";
import { handleMcpRequest, handleMessage, presentedToken, tokenMatches } from "./mcp.ts";

const ORIGIN = "https://example.test";
const TOKEN = "test-token-123";

// Minimal Workers globals for Node.
const store = new Map<string, string>();
(globalThis as any).caches = {
  default: {
    async match(req: Request) {
      const v = store.get(req.url);
      return v == null ? undefined : new Response(v);
    },
    async put(req: Request, resp: Response) {
      store.set(req.url, await resp.text());
    },
  },
};

function ctx(): ExecutionContext {
  return { waitUntil: (p: Promise<unknown>) => void p, passThroughOnException() {} } as unknown as ExecutionContext;
}

function tc(env: Record<string, unknown> = {}): ToolContext {
  return { env: env as any, ctx: ctx(), origin: ORIGIN, apiBase: "https://api.test" };
}

const realFetch = globalThis.fetch;
let fetched: string[] = [];
function mockFetch(handler: (url: string) => Response) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetched.push(url);
    return handler(url);
  }) as typeof fetch;
}

beforeEach(() => {
  store.clear();
  fetched = [];
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("filter mapping", () => {
  it("maps amenity keys to the attrs0 mask and back", () => {
    assert.equal(amenityMask(["wifi", "water"]), 1 | 16);
    assert.equal(amenityMask(["hiking", "sightseeing"]), (1 << 20) | (1 << 28));
    assert.deepEqual(amenityKeys((1 << 20) | (1 << 28) | 16 | 1), ["wifi", "water", "hiking", "sightseeing"]);
    assert.deepEqual(amenityKeys(0), []);
  });

  it("matches the backend's amenity bits", () => {
    const go = readFileSync(new URL("../backend/internal/store/amenities.go", import.meta.url), "utf8");
    const rows = [...go.matchAll(/\{(\d+), "[a-z_]+", "([a-z_]+)", "[^"]+"\}/g)].map((m) => ({ bit: Number(m[1]), key: m[2] }));
    assert.ok(rows.length > 20);
    assert.deepEqual(AMENITIES.map((a) => ({ bit: a.bit, key: a.key })), rows);
  });

  it("maps type keys to park4night codes and rejects unknown keys", () => {
    assert.deepEqual([...typeCodesForKeys(["nature", "free_aire"])], ["PN", "ACC_G"]);
    assert.throws(() => typeCodesForKeys(["beach"]), ToolInputError);
    assert.throws(() => amenityMask(["sauna"]), /unknown amenity "sauna"/);
  });

  it("builds the backend search query with a snapped bbox", () => {
    const q = buildSearchQuery({ bbox: { west: -5.61, south: 36.01, east: -5.58, north: 36.04 }, keyword: "Playa", minRating: 4, hasPhotos: true, attrs0: 16 });
    assert.equal(q.get("west"), "-5.65");
    assert.equal(q.get("south"), "36");
    assert.equal(q.get("east"), "-5.55");
    assert.equal(q.get("north"), "36.05");
    assert.equal(q.get("q"), "Playa");
    assert.equal(q.get("min_rating"), "4");
    assert.equal(q.get("has_photos"), "1");
    assert.equal(q.get("attrs0"), "16");
    assert.equal(q.get("limit"), "2000");
  });

  it("snapBbox always contains the original box", () => {
    const b = bboxAround(36.0129, -5.605, 10);
    const s = snapBbox(b);
    assert.ok(s.west <= b.west && s.south <= b.south && s.east >= b.east && s.north >= b.north);
  });
});

describe("links", () => {
  it("builds the spot deep link and Google Maps link", () => {
    assert.equal(spotUrl(ORIGIN, "663018"), "https://example.test/663018");
    assert.equal(googleMapsUrl(37.9219281, -1.2270961), "https://www.google.com/maps/search/?api=1&query=37.921928,-1.227096");
  });
});

describe("parameter validation", () => {
  const r = { def: 15, max: 50 };
  it("accepts a point with default radius", () => {
    const a = parseArea({ lat: 36, lng: -5.6 }, r, true);
    assert.equal(a.kind, "circle");
    assert.equal(a.kind === "circle" && a.radiusKm, 15);
  });
  it("rejects bad areas", () => {
    assert.throws(() => parseArea({ lat: 36 }, r, true), /lat and lng/);
    assert.throws(() => parseArea({ lat: 95, lng: 0 }, r, true), /lat must be between/);
    assert.throws(() => parseArea({ lat: 36, lng: -5, radius_km: 51 }, r, true), /radius_km must be between 0.1 and 50/);
    assert.throws(() => parseArea({ lat: 36, lng: -5, bbox: { west: 0, south: 0, east: 1, north: 1 } }, r, true), /not both/);
    assert.throws(() => parseArea({ bbox: { west: 0, south: 0, east: 3, north: 1 } }, r, true), /at most 2 degrees/);
    assert.throws(() => parseArea({ bbox: { west: 1, south: 0, east: 0, north: 1 } }, r, true), /west < east/);
    assert.throws(() => parseArea({}, r, true), /give lat\/lng/);
    assert.equal(parseArea({}, r, false).kind, "none");
  });
  it("search_spots rejects missing area+keyword, bad limit, bad sort and bad enum values", async () => {
    await assert.rejects(searchSpots.run({}, tc()), /area .* keyword/);
    await assert.rejects(searchSpots.run({ lat: 36, lng: -5, limit: 51 }, tc()), /limit must be between 1 and 50/);
    await assert.rejects(searchSpots.run({ lat: 36, lng: -5, limit: 2.5 }, tc()), /whole number/);
    await assert.rejects(searchSpots.run({ keyword: "x", sort: "distance" }, tc()), /needs an area/);
    await assert.rejects(searchSpots.run({ lat: 36, lng: -5, types: ["castle"] }, tc()), /unknown type/);
    await assert.rejects(searchSpots.run({ lat: 36, lng: -5, keyword: "x".repeat(81) }, tc()), /at most 80/);
  });
  it("get_spot rejects non-numeric and too many ids", async () => {
    await assert.rejects(getSpot.run({}, tc()), /id or ids/);
    await assert.rejects(getSpot.run({ id: "../x" }, tc()), /not a spot id/);
    await assert.rejects(getSpot.run({ ids: Array.from({ length: 11 }, (_, i) => String(i)) }, tc()), /at most 10/);
  });
  it("find_ev_chargers caps the radius", async () => {
    await assert.rejects(findEvChargers.run({ lat: 40, lng: -3, radius_km: 25 }, tc()), /radius_km must be between 0.1 and 20/);
  });
});

describe("search_spots", () => {
  const rows = [
    { id: "1", lat: 36.013, lng: -5.605, t: 4, type: "PN", name: "Near nature", rating: 4.5, reviews: 10 },
    { id: "2", lat: 36.05, lng: -5.6, t: 3, type: "P", name: "Parking", rating: 5, reviews: 3 },
    { id: "3", lat: 36.9, lng: -5.6, t: 4, type: "PN", name: "Far nature", rating: 4, reviews: 50 },
  ];
  const ndjson = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

  it("filters types and radius, sorts by distance and adds links; second call hits the edge cache", async () => {
    mockFetch(() => new Response(ndjson));
    const out = (await searchSpots.run({ lat: 36.0129, lng: -5.605, radius_km: 20, types: ["nature"] }, tc())) as any;
    assert.equal(out.matched, 1);
    assert.equal(out.results[0].id, "1");
    assert.equal(out.results[0].type, "nature");
    assert.equal(out.results[0].url, "https://example.test/1");
    assert.match(out.results[0].maps_url, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=36\.013,-5\.605$/);
    assert.equal(out.results[0].distance_km, 0);
    await new Promise((r) => setTimeout(r, 0));
    await searchSpots.run({ lat: 36.0129, lng: -5.605, radius_km: 20, types: ["nature"] }, tc());
    assert.equal(fetched.length, 1, "second identical search must come from the cache");
  });

  it("keyword-only search sorts by rating and omits distance", async () => {
    mockFetch((url) => {
      assert.match(url, /\/api\/search\?q=nat&limit=2000$/);
      return new Response(ndjson);
    });
    const out = (await searchSpots.run({ keyword: "nat" }, tc())) as any;
    assert.deepEqual(out.results.map((r: any) => r.id), ["2", "1", "3"]);
    assert.equal(out.results[0].distance_km, undefined);
  });
});

describe("get_spot shaping", () => {
  const place = {
    place_id: "663018",
    name: "Farm",
    type: "F",
    city: "Murcia",
    country: "Spain",
    lat: 37.921928,
    lng: -1.227096,
    rating: 5,
    review_count: 7,
    photo_count: 8,
    attrs0: 1 | 4,
    detail: {
      description: "x".repeat(1000),
      prix_stationnement: "gratuit",
      prix_services: "5€",
      hauteur_limite: "0.00",
      date_fermeture: "all_year",
      photos: [{ thumb: "t1", large: "l1" }, { thumb: "t2", large: "l2" }],
    },
    reviews: [{ rating: 5, author: "a", created_at: "2026-11-22 13:08:22", comment: "great" }],
  };
  it("shapes details compactly with links", () => {
    const s = shapeSpot(place as any, ORIGIN, { reviews: 3, photos: 1, descriptionChars: 800 });
    assert.equal(s.type, "farm");
    assert.deepEqual(s.amenities, ["wifi", "electricity"]);
    assert.equal(s.parking_price, "free");
    assert.equal(s.services_price, "5€");
    assert.equal(s.max_height_m, null);
    assert.equal(s.description?.length, 800);
    assert.deepEqual(s.photos, ["l1"]);
    assert.deepEqual(s.reviews, [{ rating: 5, date: "2026-11-22", text: "great" }]);
    assert.equal(s.url, "https://example.test/663018");
  });
  it("translates French price words", () => {
    assert.equal(price("Gratuit"), "free");
    assert.equal(price(""), null);
  });
  it("returns per-id errors for batches", async () => {
    mockFetch((url) => (url.includes("/2?") ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(place))));
    const out = (await getSpot.run({ ids: ["663018", "2"] }, tc())) as any;
    assert.equal(out.spots[0].id, "663018");
    assert.deepEqual(out.spots[1], { id: "2", error: "not found" });
  });
});

describe("EV tiles and geocode shaping", () => {
  it("keeps the tile count bounded", () => {
    assert.ok(evTilesFor(bboxAround(48.137, 11.575, 20)).tiles.length <= 16);
    assert.equal(evTilesFor(bboxAround(48.137, 11.575, 1)).tiles[0].z, 13);
  });
  it("covers a full 20 km radius in Spain without dropping tiles (Tarifa to Algeciras)", () => {
    const { tiles, truncated } = evTilesFor(bboxAround(36.0129, -5.605, 20));
    assert.equal(truncated, false);
    assert.ok(tiles.some((t) => t.x === 992 && t.z === 11), "the tile holding Algeciras is searched");
  });
  it("keeps the tiles nearest the centre when the area is too big", () => {
    const { tiles, truncated } = evTilesFor(bboxAround(69.65, 18.96, 20));
    assert.equal(truncated, true);
    assert.equal(tiles.length, 16);
  });
  it("shapes Photon features", () => {
    const p = shapePhoton({
      geometry: { coordinates: [-5.6050213, 36.0129082] },
      properties: { name: "Tarifa", osm_value: "town", county: "Campo de Gibraltar", state: "Andalucía", country: "Spain", countrycode: "ES", extent: [-5.84, 36.26, -5.49, 36.0] },
    });
    assert.deepEqual(p, {
      name: "Tarifa",
      kind: "town",
      region: "Campo de Gibraltar, Andalucía",
      country: "Spain",
      country_code: "ES",
      lat: 36.01291,
      lng: -5.60502,
      bbox: { west: -5.84, south: 36, east: -5.49, north: 36.26 },
    });
  });
});

describe("MCP protocol", () => {
  const env = { P5N_MCP_TOKEN: TOKEN } as any;
  const post = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) =>
    new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });

  it("rejects missing or wrong tokens with 401", async () => {
    assert.equal((await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "ping" }, {}), env, ctx())).status, 401);
    const bad = await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: "Bearer nope" }), env, ctx());
    assert.equal(bad.status, 401);
    assert.match(bad.headers.get("www-authenticate") ?? "", /^Bearer/);
    assert.equal((await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "ping" }), {} as any, ctx())).status, 401, "no secret set means closed");
  });

  it("accepts the token as a header or ?key=", async () => {
    assert.equal(presentedToken(new Request(`${ORIGIN}/mcp?key=abc`)), "abc");
    assert.equal(presentedToken(new Request(`${ORIGIN}/mcp`, { headers: { authorization: "Bearer xyz" } })), "xyz");
    assert.equal(await tokenMatches("a", "a"), true);
    assert.equal(await tokenMatches("a", "b"), false);
    assert.equal(await tokenMatches("", ""), false);
  });

  it("initializes, lists read-only tools, and acknowledges notifications with 202", async () => {
    const init = await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }), env, ctx());
    const ib = (await init.json()) as any;
    assert.equal(ib.result.protocolVersion, "2025-06-18");
    assert.ok(ib.result.capabilities.tools);
    const note = await handleMcpRequest(post({ jsonrpc: "2.0", method: "notifications/initialized" }), env, ctx());
    assert.equal(note.status, 202);
    const list = (await (await handleMcpRequest(post({ jsonrpc: "2.0", id: 2, method: "tools/list" }), env, ctx())).json()) as any;
    assert.deepEqual(list.result.tools.map((t: any) => t.name), ["search_spots", "get_spot", "find_ev_chargers", "geocode", "list_filters"]);
    assert.ok(list.result.tools.every((t: any) => t.annotations.readOnlyHint === true));
  });

  it("returns tool input errors as isError results and unknown tools as JSON-RPC errors", async () => {
    const t = tc();
    const bad = (await handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_spots", arguments: { lat: 999, lng: 0 } } }, t)) as any;
    assert.equal(bad.result.isError, true);
    assert.match(bad.result.content[0].text, /lat must be between/);
    const unknown = (await handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } }, t)) as any;
    assert.equal(unknown.error.code, -32602);
  });

  it("refuses GET streams with 405 and unsupported protocol versions with 400", async () => {
    const get = new Request(`${ORIGIN}/mcp`, { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal((await handleMcpRequest(get, env, ctx())).status, 405);
    assert.equal((await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${TOKEN}`, "mcp-protocol-version": "1999-01-01" }), env, ctx())).status, 400);
  });
});
