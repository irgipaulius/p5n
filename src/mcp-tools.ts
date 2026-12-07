/**
 * Read-only MCP tools over the p5n data: spot search and detail (CoGS backend),
 * Type 2 EV chargers (the ev-chargers overlay layer and its edge cache), and place-name lookup (Photon).
 * Upstream responses are cached in the Cloudflare Cache API only — MCP writes nothing to D1, R2 or KV.
 */
import {
  EV_DEFAULT_PLUGS,
  EV_FLAG_NOT_IN_REGISTER,
  EV_LAYER_ID,
  EV_PLUG_IDS,
  EV_PLUG_LABEL,
  EV_SOURCE_ES_OFFICIAL,
  EV_SOURCE_LABELS,
  featureHasPlugs,
  isEvPlugId,
  parsePlugs,
  type EvPlugId,
} from "../shared/ev-chargers";
import { tileToBbox, tilesForBbox, type OverlayFeature, type TileCoord } from "../shared/overlays";
import {
  AMENITIES,
  AMENITY_KEYS,
  LIMITS,
  SPOT_TYPES,
  SPOT_TYPE_KEYS,
  ToolInputError,
  amenityKeys,
  amenityMask,
  bboxAround,
  googleMapsUrl,
  haversineKm,
  inBbox,
  round,
  snapBbox,
  spotUrl,
  typeCodesForKeys,
  typeKeyForCode,
  typeLabelForCode,
  type Bbox,
} from "../shared/mcp-catalog";
import { overlayTile } from "./overlays/engine";
import { LAYERS } from "./overlays/layers";
import type { Env } from "./types";

export type ToolContext = { env: Env; ctx: ExecutionContext; origin: string; apiBase: string };
type Args = Record<string, unknown>;
type JsonSchema = Record<string, unknown>;
export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  run: (args: Args, tc: ToolContext) => Promise<unknown>;
};

const SEARCH_TTL = 15 * 60;
const PLACE_TTL = 60 * 60;
const GEOCODE_TTL = 7 * 24 * 60 * 60;
const UPSTREAM_SEARCH_LIMIT = 2000;
const PHOTON_URL = "https://photon.komoot.io/api/";

// ---------- argument parsing ----------

function num(args: Args, key: string, opts: { min: number; max: number; def?: number; int?: boolean }): number | undefined {
  const v = args[key];
  if (v == null || v === "") return opts.def;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new ToolInputError(`${key} must be a number`);
  if (opts.int && !Number.isInteger(n)) throw new ToolInputError(`${key} must be a whole number`);
  if (n < opts.min || n > opts.max) throw new ToolInputError(`${key} must be between ${opts.min} and ${opts.max}`);
  return n;
}

function str(args: Args, key: string, maxLen: number): string | undefined {
  const v = args[key];
  if (v == null) return undefined;
  if (typeof v !== "string") throw new ToolInputError(`${key} must be a string`);
  const s = v.trim();
  if (!s) return undefined;
  if (s.length > maxLen) throw new ToolInputError(`${key} must be at most ${maxLen} characters`);
  return s;
}

function strList(args: Args, key: string): string[] {
  const v = args[key];
  if (v == null) return [];
  const list = typeof v === "string" ? v.split(",") : v;
  if (!Array.isArray(list) || !list.every((x) => typeof x === "string")) {
    throw new ToolInputError(`${key} must be an array of strings`);
  }
  return [...new Set(list.map((x) => x.trim().toLowerCase()).filter(Boolean))];
}

function bool(args: Args, key: string): boolean {
  const v = args[key];
  if (v == null) return false;
  if (typeof v === "boolean") return v;
  if (v === "true" || v === 1) return true;
  if (v === "false" || v === 0) return false;
  throw new ToolInputError(`${key} must be true or false`);
}

function oneOf<T extends string>(args: Args, key: string, allowed: readonly T[], def: T): T {
  const v = args[key];
  if (v == null || v === "") return def;
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    throw new ToolInputError(`${key} must be one of: ${allowed.join(", ")}`);
  }
  return v as T;
}

export type Area =
  | { kind: "circle"; lat: number; lng: number; radiusKm: number; bbox: Bbox }
  | { kind: "bbox"; bbox: Bbox; lat: number; lng: number }
  | { kind: "none" };

/** lat+lng(+radius_km) or bbox. With required=false, no area is allowed (keyword-only search). */
export function parseArea(args: Args, radius: { def: number; max: number }, required: boolean): Area {
  const hasPoint = args.lat != null || args.lng != null;
  const hasBbox = args.bbox != null;
  if (hasPoint && hasBbox) throw new ToolInputError("give either lat/lng (+ radius_km) or bbox, not both");
  if (hasPoint) {
    const lat = num(args, "lat", { min: -90, max: 90 });
    const lng = num(args, "lng", { min: -180, max: 180 });
    if (lat == null || lng == null) throw new ToolInputError("lat and lng are both required");
    const radiusKm = num(args, "radius_km", { min: 0.1, max: radius.max, def: radius.def })!;
    return { kind: "circle", lat, lng, radiusKm, bbox: bboxAround(lat, lng, radiusKm) };
  }
  if (hasBbox) {
    const b = args.bbox;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ToolInputError("bbox must be an object {west, south, east, north}");
    const ba = b as Args;
    const west = num(ba, "west", { min: -180, max: 180 });
    const south = num(ba, "south", { min: -90, max: 90 });
    const east = num(ba, "east", { min: -180, max: 180 });
    const north = num(ba, "north", { min: -90, max: 90 });
    if (west == null || south == null || east == null || north == null) {
      throw new ToolInputError("bbox needs west, south, east and north");
    }
    if (west >= east || south >= north) throw new ToolInputError("bbox must have west < east and south < north");
    const max = LIMITS.searchBboxSpanMaxDeg;
    if (east - west > max || north - south > max) throw new ToolInputError(`bbox may span at most ${max} degrees each way — zoom in`);
    if (args.radius_km != null) throw new ToolInputError("radius_km only works with lat/lng");
    return { kind: "bbox", bbox: { west, south, east, north }, lat: (south + north) / 2, lng: (west + east) / 2 };
  }
  if (required) throw new ToolInputError("give lat/lng (+ radius_km) or bbox");
  return { kind: "none" };
}

// ---------- cache + upstream ----------

function cacheKey(origin: string, path: string): Request {
  return new Request(`${origin}/__mcp-cache/${path}`, { method: "GET" });
}

/** GET a URL, cached at the edge for ttl seconds. Returns the body text, or throws a short error. */
async function cachedText(tc: ToolContext, key: string, url: string, ttl: number, init: RequestInit = {}): Promise<string> {
  const req = cacheKey(tc.origin, key);
  try {
    const hit = await caches.default.match(req);
    if (hit) return await hit.text();
  } catch {
    /* cache miss */
  }
  let resp: Response;
  try {
    resp = await fetch(url, { ...init, signal: AbortSignal.timeout(9000) });
  } catch {
    throw new Error("upstream is slow or unreachable — try again");
  }
  if (resp.status === 404) throw new ToolInputError("not found");
  if (!resp.ok) throw new Error(`upstream returned ${resp.status}`);
  const text = await resp.text();
  tc.ctx.waitUntil(
    caches.default
      .put(req, new Response(text, { headers: { "content-type": "text/plain", "cache-control": `public, max-age=${ttl}` } }))
      .catch(() => undefined),
  );
  return text;
}

type UpstreamHit = { id: string; lat: number; lng: number; type: string; name?: string; rating?: number | null; reviews?: number };

export function parseNdjson(text: string): UpstreamHit[] {
  const out: UpstreamHit[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const h = JSON.parse(line) as UpstreamHit;
      if (h && h.id != null && Number.isFinite(h.lat) && Number.isFinite(h.lng)) out.push({ ...h, id: String(h.id) });
    } catch {
      /* skip a bad line */
    }
  }
  return out;
}

/** Backend /api/search query. The bbox is snapped outward so nearby queries share a cache entry. */
export function buildSearchQuery(p: {
  bbox?: Bbox;
  keyword?: string;
  minRating?: number;
  hasPhotos?: boolean;
  attrs0?: number;
}): URLSearchParams {
  const q = new URLSearchParams();
  if (p.bbox) {
    const s = snapBbox(p.bbox);
    q.set("west", String(s.west));
    q.set("south", String(s.south));
    q.set("east", String(s.east));
    q.set("north", String(s.north));
  }
  if (p.keyword) q.set("q", p.keyword);
  if (p.minRating) q.set("min_rating", String(p.minRating));
  if (p.hasPhotos) q.set("has_photos", "1");
  if (p.attrs0) q.set("attrs0", String(p.attrs0));
  q.set("limit", String(UPSTREAM_SEARCH_LIMIT));
  return q;
}

// ---------- tools ----------

const AREA_PROPS: JsonSchema = {
  lat: { type: "number", minimum: -90, maximum: 90, description: "Latitude of the centre point (WGS84)." },
  lng: { type: "number", minimum: -180, maximum: 180, description: "Longitude of the centre point (WGS84)." },
  bbox: {
    type: "object",
    description: "Alternative to lat/lng: a box in degrees.",
    properties: {
      west: { type: "number" },
      south: { type: "number" },
      east: { type: "number" },
      north: { type: "number" },
    },
    required: ["west", "south", "east", "north"],
  },
};

const typeList = SPOT_TYPES.map((t) => `${t.key}${t.hint ? ` (${t.hint})` : ""}`).join("; ");

export const searchSpots: ToolDef = {
  name: "search_spots",
  title: "Search overnight and parking spots",
  description:
    "Find motorhome / campervan / car spots (wild nature spots, parkings, campsites, aires, farms, service points) from the park4night-style database. " +
    "Give an area as lat+lng with radius_km (default 15, max 50) or as a bbox (max 2° each way). Call geocode first if you only have a place name. " +
    "An area is optional only when keyword is given (then it searches everywhere by name/town/country). " +
    "Filters combine with AND: types (any of), amenities (all of), min_rating, has_photos, keyword (matches spot name, town or country). " +
    "Results are compact; each has id, name, type, rating (0–5), reviews, distance_km, url (opens the spot on the map — give this link to the user) and maps_url (Google Maps). " +
    "Use get_spot with the id for description, prices, amenities, photos and reviews. " +
    `Type keys: ${typeList}.`,
  inputSchema: {
    type: "object",
    properties: {
      ...AREA_PROPS,
      radius_km: { type: "number", minimum: 0.1, maximum: LIMITS.searchRadiusKmMax, description: `Search radius around lat/lng. Default ${LIMITS.searchRadiusKmDefault}.` },
      keyword: { type: "string", maxLength: LIMITS.keywordMaxLen, description: "Text in the spot name, town or country, e.g. \"playa\", \"lago\", \"Tarifa\". Case-insensitive." },
      types: { type: "array", items: { type: "string", enum: SPOT_TYPE_KEYS }, description: "Only these spot types (any of). Omit for all." },
      amenities: { type: "array", items: { type: "string", enum: AMENITY_KEYS }, description: "Spot must have all of these." },
      min_rating: { type: "number", minimum: 0, maximum: 5, description: "Minimum average rating, 0–5." },
      has_photos: { type: "boolean", description: "Only spots with photos." },
      sort: { type: "string", enum: ["distance", "rating", "reviews"], description: "distance (default with an area), rating (default without), or reviews (most reviewed first)." },
      limit: { type: "integer", minimum: 1, maximum: LIMITS.searchLimitMax, description: `How many results. Default ${LIMITS.searchLimitDefault}.` },
    },
    additionalProperties: false,
  },
  async run(args, tc) {
    const area = parseArea(args, { def: LIMITS.searchRadiusKmDefault, max: LIMITS.searchRadiusKmMax }, false);
    const keyword = str(args, "keyword", LIMITS.keywordMaxLen);
    if (area.kind === "none" && !keyword) throw new ToolInputError("give an area (lat/lng or bbox), a keyword, or both");
    const typeCodes = typeCodesForKeys(strList(args, "types"));
    const amenities = strList(args, "amenities");
    const attrs0 = amenityMask(amenities);
    const minRating = num(args, "min_rating", { min: 0, max: 5, def: 0 })!;
    const hasPhotos = bool(args, "has_photos");
    const sort = oneOf(args, "sort", ["distance", "rating", "reviews"] as const, area.kind === "none" ? "rating" : "distance");
    if (sort === "distance" && area.kind === "none") throw new ToolInputError("sort=distance needs an area");
    const limit = num(args, "limit", { min: 1, max: LIMITS.searchLimitMax, def: LIMITS.searchLimitDefault, int: true })!;

    const query = buildSearchQuery({
      bbox: area.kind === "none" ? undefined : area.bbox,
      keyword,
      minRating,
      hasPhotos,
      attrs0,
    });
    const text = await cachedText(tc, `search?${query}`, `${tc.apiBase}/api/search?${query}`, SEARCH_TTL);
    const hits = parseNdjson(text);
    const upstreamCapped = hits.length >= UPSTREAM_SEARCH_LIMIT;

    const rows: Array<{ h: UpstreamHit; distance: number | null }> = [];
    for (const h of hits) {
      if (typeCodes.size && !typeCodes.has(h.type)) continue;
      let distance: number | null = null;
      if (area.kind !== "none") {
        if (!inBbox(h.lat, h.lng, area.bbox)) continue;
        distance = haversineKm(area.lat, area.lng, h.lat, h.lng);
        if (area.kind === "circle" && distance > area.radiusKm) continue;
      }
      rows.push({ h, distance });
    }
    const rating = (r: (typeof rows)[number]) => r.h.rating ?? -1;
    if (sort === "distance") rows.sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0));
    else if (sort === "rating") rows.sort((a, b) => rating(b) - rating(a) || (b.h.reviews ?? 0) - (a.h.reviews ?? 0));
    else rows.sort((a, b) => (b.h.reviews ?? 0) - (a.h.reviews ?? 0) || rating(b) - rating(a));

    const results = rows.slice(0, limit).map(({ h, distance }) => ({
      id: h.id,
      name: h.name || null,
      type: typeKeyForCode(h.type),
      rating: h.rating ?? null,
      reviews: h.reviews ?? 0,
      ...(distance != null ? { distance_km: round(distance, 1) } : {}),
      lat: round(h.lat, 5),
      lng: round(h.lng, 5),
      url: spotUrl(tc.origin, h.id),
      maps_url: googleMapsUrl(h.lat, h.lng),
    }));
    return {
      matched: rows.length,
      returned: results.length,
      ...(upstreamCapped ? { note: "Area has more spots than one query scans; results favour the best rated. Narrow the radius for a complete list." } : {}),
      results,
    };
  },
};

type PlaceDetail = {
  place_id: string;
  name?: string;
  type?: string;
  city?: string;
  country?: string;
  lat: number;
  lng: number;
  rating?: number | null;
  review_count?: number;
  photo_count?: number;
  attrs0?: number;
  detail?: {
    description?: string;
    route?: unknown;
    hauteur_limite?: unknown;
    prix_stationnement?: unknown;
    prix_services?: unknown;
    date_fermeture?: unknown;
    nb_places?: unknown;
    site?: string;
    tel?: unknown;
    photos?: Array<{ thumb?: string; large?: string }>;
  } | null;
  reviews?: Array<{ rating?: number | null; author?: string; created_at?: string; comment?: string }>;
};

function clean(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

const PRICE_WORDS: Record<string, string> = { gratuit: "free", gratuite: "free", payant: "paid", payante: "paid" };

export function price(v: unknown): string | null {
  const s = clean(v);
  if (!s) return null;
  return PRICE_WORDS[s.toLowerCase()] ?? s;
}

function heightLimit(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function truncate(s: string | null | undefined, max: number): string | null {
  if (!s) return null;
  const t = s.replace(/\s+\n/g, "\n").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function shapeSpot(p: PlaceDetail, origin: string, opts: { reviews: number; photos: number; descriptionChars: number }) {
  const d = p.detail ?? {};
  const code = String(p.type ?? "P");
  return {
    id: String(p.place_id),
    name: p.name || null,
    type: typeKeyForCode(code),
    type_label: typeLabelForCode(code),
    town: p.city || null,
    country: p.country || null,
    lat: round(p.lat, 6),
    lng: round(p.lng, 6),
    rating: p.rating ?? null,
    review_count: p.review_count ?? 0,
    amenities: amenityKeys(p.attrs0 ?? 0),
    description: truncate(clean(d.description), opts.descriptionChars),
    address: clean(d.route),
    parking_price: price(d.prix_stationnement),
    services_price: price(d.prix_services),
    max_height_m: heightLimit(d.hauteur_limite),
    places: clean(d.nb_places),
    open: clean(d.date_fermeture),
    website: clean(d.site),
    phone: clean(d.tel),
    photo_count: p.photo_count ?? (d.photos?.length ?? 0),
    photos: (d.photos ?? []).slice(0, opts.photos).map((ph) => ph.large || ph.thumb).filter(Boolean),
    reviews: (p.reviews ?? []).slice(0, opts.reviews).map((r) => ({
      rating: r.rating ?? null,
      date: clean(r.created_at)?.slice(0, 10) ?? null,
      text: truncate(clean(r.comment), 400),
    })),
    url: spotUrl(origin, String(p.place_id)),
    maps_url: googleMapsUrl(p.lat, p.lng),
  };
}

export const getSpot: ToolDef = {
  name: "get_spot",
  title: "Spot details",
  description:
    "Full details for one or more spots by id (from search_spots): description, address, parking and service prices, max vehicle height, opening period, " +
    "amenities, website/phone, photo URLs, latest reviews, plus url (opens the spot on the map — give this link to the user) and maps_url (Google Maps). " +
    `Pass id for one spot or ids for up to ${LIMITS.spotIdsMax} at once (fetched in parallel).`,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "Spot id, e.g. \"663018\"." },
      ids: { type: "array", items: { type: "string" }, maxItems: LIMITS.spotIdsMax, description: "Several spot ids." },
      reviews: { type: "integer", minimum: 0, maximum: LIMITS.reviewsMax, description: `Latest reviews to include. Default ${LIMITS.reviewsDefault}.` },
      photos: { type: "integer", minimum: 0, maximum: LIMITS.photosMax, description: `Photo URLs to include. Default ${LIMITS.photosDefault}.` },
      full_description: { type: "boolean", description: "Return the whole description instead of the first 800 characters." },
    },
    additionalProperties: false,
  },
  async run(args, tc) {
    const ids = [...strList(args, "ids")];
    const one = str(args, "id", 20);
    if (one) ids.unshift(one);
    const unique = [...new Set(ids)];
    if (!unique.length) throw new ToolInputError("give id or ids");
    if (unique.length > LIMITS.spotIdsMax) throw new ToolInputError(`at most ${LIMITS.spotIdsMax} ids per call`);
    for (const id of unique) if (!/^\d{1,12}$/.test(id)) throw new ToolInputError(`"${id}" is not a spot id (digits only)`);
    const opts = {
      reviews: num(args, "reviews", { min: 0, max: LIMITS.reviewsMax, def: LIMITS.reviewsDefault, int: true })!,
      photos: num(args, "photos", { min: 0, max: LIMITS.photosMax, def: LIMITS.photosDefault, int: true })!,
      descriptionChars: bool(args, "full_description") ? 20000 : 800,
    };
    const spots = await Promise.all(
      unique.map(async (id) => {
        try {
          const text = await cachedText(tc, `place/${id}`, `${tc.apiBase}/api/places/${id}?reviews=1`, PLACE_TTL);
          return shapeSpot(JSON.parse(text) as PlaceDetail, tc.origin, opts);
        } catch (err) {
          return { id, error: err instanceof Error ? err.message : "failed" };
        }
      }),
    );
    if (one && unique.length === 1) {
      const s = spots[0];
      if ("error" in s) throw new ToolInputError(`spot ${one}: ${s.error}`);
      return s;
    }
    return { spots };
  },
};

const EV_LAYER = LAYERS[EV_LAYER_ID];

/**
 * Pick the deepest EV tile zoom whose tiles over the box stay within maxTiles.
 * A cold tile costs 3 of the free plan's 50 subrequests (cache read, Open Charge Map,
 * cache write), so at most 16 tiles. If even the coarsest zoom needs more (far north),
 * keep the tiles nearest the centre and say so.
 */
export function evTilesFor(bbox: Bbox, maxTiles = 16): { tiles: TileCoord[]; truncated: boolean } {
  for (let z = EV_LAYER.maxTileZoom; z >= EV_LAYER.minZoom; z--) {
    const tiles = tilesForBbox(bbox, z);
    if (tiles.length <= maxTiles) return { tiles, truncated: false };
  }
  const tiles = tilesForBbox(bbox, EV_LAYER.minZoom);
  const mid = { lat: (bbox.north + bbox.south) / 2, lng: (bbox.east + bbox.west) / 2 };
  const d = (t: TileCoord) => {
    const b = tileToBbox(t);
    return haversineKm(mid.lat, mid.lng, (b.north + b.south) / 2, (b.east + b.west) / 2);
  };
  return { tiles: tiles.sort((a, b) => d(a) - d(b)).slice(0, maxTiles), truncated: true };
}

function num0(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** MCP row for one merged charger. */
export function shapeCharger(f: OverlayFeature, distanceKm: number) {
  const p = f.props;
  const official = f.source === EV_SOURCE_ES_OFFICIAL;
  const sourceUrl = f.url ?? f.also?.find((a) => a.url)?.url ?? null;
  return {
    id: f.id,
    title: f.title,
    operator: typeof p.operator === "string" ? p.operator : null,
    kw: num0(p.kw),
    connectors: parsePlugs(p.plugs).map((plug) => ({
      type: plug.id,
      label: EV_PLUG_LABEL[plug.id],
      n: plug.n,
      ...(plug.kw != null ? { kw: plug.kw } : {}),
    })),
    access: typeof p.access === "string" ? p.access : "Public",
    ...(typeof p.hours === "string" ? { hours: p.hours } : {}),
    ...(Array.isArray(p.pay) ? { pay: p.pay } : {}),
    ...(typeof p.address === "string" ? { address: p.address } : {}),
    distance_km: round(distanceKm, 1),
    lat: round(f.lat, 5),
    lng: round(f.lng, 5),
    source: EV_SOURCE_LABELS[f.source] ?? f.source,
    in_official_register: official ? true : f.flags?.includes(EV_FLAG_NOT_IN_REGISTER) ? false : null,
    last_verified: f.updated,
    maps_url: googleMapsUrl(f.lat, f.lng),
    source_url: sourceUrl,
    ...(f.also?.length ? { also_on: f.also.map((a) => ({ source: EV_SOURCE_LABELS[a.source] ?? a.source, url: a.url })) } : {}),
  };
}


/** Case-insensitive substring match for exclude_operators (e.g. "acciona" hides "ACCIONA Recarga"). */
export function operatorMatchesExclude(operator: unknown, needles: readonly string[]): boolean {
  if (!needles.length) return false;
  const op = typeof operator === "string" ? operator.trim().toLowerCase() : "";
  if (!op) return false;
  return needles.some((n) => n && op.includes(n));
}



function maxMatchingPlugKw(plugs: unknown, ids: readonly string[]): number | null {
  const want = new Set(ids);
  let max: number | null = null;
  for (const p of parsePlugs(plugs)) {
    if (!want.has(p.id) || p.kw == null) continue;
    if (max == null || p.kw > max) max = p.kw;
  }
  return max;
}

function plugTypes(args: Args, key: string): EvPlugId[] {
  const raw = strList(args, key);
  if (!raw.length) return [...EV_DEFAULT_PLUGS];
  const out: EvPlugId[] = [];
  for (const id of raw) {
    if (!isEvPlugId(id)) throw new ToolInputError(`${key} values: ${EV_PLUG_IDS.join(", ")}`);
    out.push(id);
  }
  return out;
}

export const findEvChargers: ToolDef = {
  name: "find_ev_chargers",
  title: "Find public EV chargers",
  description:
    "Public EV charging points; private and unknown-access chargers are excluded. By default only Type 2 (socket or tethered cable) is included; pass connector_types to also or only see CCS2, CHAdeMO or Schuko. " +
    "In Spain the official register (DGT/MITECO, refreshed daily) is primary and Open Charge Map fills gaps; elsewhere Open Charge Map. " +
    `Give lat+lng with radius_km (default ${LIMITS.evRadiusKmDefault}, max ${LIMITS.evRadiusKmMax}) or a small bbox; pass a spot's lat/lng to find chargers near it. ` +
    "Each result has title, operator (when the source names it), kw (max Type 2 power, or the highest other plug if there is no Type 2), connectors (type, count and kW), access, hours/pay when known, distance_km, source, " +
    "in_official_register (true, false = Spain's register does not list it, null = no register for that country), last_verified (YYYY-MM-DD), " +
    "maps_url (Google Maps at the exact point) and source_url (the exact pin at the source, null when the register has no public page). Sorted by distance. " +
    "Pass include_operators / exclude_operators (case-insensitive substrings, e.g. zunder or acciona) to keep or skip networks.",
  inputSchema: {
    type: "object",
    properties: {
      ...AREA_PROPS,
      radius_km: { type: "number", minimum: 0.1, maximum: LIMITS.evRadiusKmMax, description: `Default ${LIMITS.evRadiusKmDefault}.` },
      min_kw: { type: "number", minimum: 0, maximum: 400, description: "Only chargers with at least this power, e.g. 11 or 22. Street-light sockets are ~4 kW." },
      include_operators: { type: "array", items: { type: "string" }, description: "Only chargers whose operator matches any of these (case-insensitive substring), e.g. zunder." },
      exclude_operators: { type: "array", items: { type: "string" }, description: "Hide chargers whose operator matches any of these (case-insensitive substring), e.g. acciona." },
      connector_types: {
        type: "array",
        items: { type: "string", enum: [...EV_PLUG_IDS] },
        description: "Socket types to include. Default is Type 2 socket and Type 2 cable. Values: type2-socket, type2-tethered, ccs2, chademo, schuko.",
      },
      limit: { type: "integer", minimum: 1, maximum: LIMITS.evLimitMax, description: `Default ${LIMITS.evLimitDefault}.` },
    },
    additionalProperties: false,
  },
  async run(args, tc) {
    const area = parseArea(args, { def: LIMITS.evRadiusKmDefault, max: LIMITS.evRadiusKmMax }, true);
    if (area.kind === "none") throw new ToolInputError("give lat/lng or bbox");
    if (area.kind === "bbox") {
      const km = haversineKm(area.bbox.south, area.bbox.west, area.bbox.north, area.bbox.east);
      if (km > LIMITS.evRadiusKmMax * 2.9) throw new ToolInputError(`bbox too large for chargers — keep it under about ${LIMITS.evRadiusKmMax * 2} km across`);
    }
    const minKw = num(args, "min_kw", { min: 0, max: 400, def: 0 })!;
    const limit = num(args, "limit", { min: 1, max: LIMITS.evLimitMax, def: LIMITS.evLimitDefault, int: true })!;
    const includeOperators = strList(args, "include_operators");
    const excludeOperators = strList(args, "exclude_operators");
    const connectorTypes = plugTypes(args, "connector_types");
    const { tiles, truncated } = evTilesFor(area.bbox);
    const results = await Promise.all(tiles.map((t) => overlayTile(EV_LAYER, t, tc.env, tc.ctx, tc.origin)));
    if (results.every((r) => Object.values(r.payload.sources).every((s) => s === "error"))) {
      throw new Error("charger lookup failed — try again");
    }
    const seen = new Set<string>();
    const rows: Array<{ f: OverlayFeature; distance: number }> = [];
    let capped = false;
    const failed = new Set<string>();
    for (const { payload } of results) {
      capped ||= payload.capped;
      for (const [src, st] of Object.entries(payload.sources)) if (st === "error") failed.add(src);
      for (const f of payload.features) {
        if (seen.has(f.id)) continue;
        seen.add(f.id);
        if (!inBbox(f.lat, f.lng, area.bbox)) continue;
        const kw = maxMatchingPlugKw(f.props.plugs, connectorTypes) ?? num0(f.props.kw);
        if (minKw && (kw == null || kw < minKw)) continue;
        if (includeOperators.length && !operatorMatchesExclude(f.props.operator, includeOperators)) continue;
        if (operatorMatchesExclude(f.props.operator, excludeOperators)) continue;
        if (!featureHasPlugs(f.props.plugs, connectorTypes)) continue;
        const distance = haversineKm(area.lat, area.lng, f.lat, f.lng);
        if (area.kind === "circle" && distance > area.radiusKm) continue;
        rows.push({ f, distance });
      }
    }
    rows.sort((a, b) => a.distance - b.distance);
    const notes: string[] = [];
    if (capped) notes.push("Dense area: some tiles hit the 500-charger cap. Use a smaller radius for a complete list.");
    if (truncated) notes.push("Large area at this latitude: only the part nearest the centre was searched. Use a smaller radius.");
    if (failed.size) notes.push(`Unavailable right now: ${[...failed].map((s) => EV_SOURCE_LABELS[s] ?? s).join(", ")}.`);
    return {
      matched: rows.length,
      returned: Math.min(rows.length, limit),
      ...(notes.length ? { note: notes.join(" ") } : {}),
      chargers: rows.slice(0, limit).map(({ f, distance }) => shapeCharger(f, distance)),
      attribution: "Spain: DGT/MITECO official register (CC BY). Elsewhere and gaps: Open Charge Map (CC BY 4.0).",
    };
  },
};

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    osm_value?: string;
    type?: string;
    city?: string;
    county?: string;
    state?: string;
    country?: string;
    countrycode?: string;
    extent?: [number, number, number, number];
  };
};

export function shapePhoton(f: PhotonFeature) {
  const c = f.geometry?.coordinates;
  const p = f.properties ?? {};
  if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null;
  const e = p.extent;
  return {
    name: p.name ?? null,
    kind: p.osm_value ?? p.type ?? null,
    region: [p.city !== p.name ? p.city : undefined, p.county, p.state].filter(Boolean).join(", ") || null,
    country: p.country ?? null,
    country_code: p.countrycode ?? null,
    lat: round(c[1], 5),
    lng: round(c[0], 5),
    ...(e ? { bbox: { west: round(e[0], 4), south: round(e[3], 4), east: round(e[2], 4), north: round(e[1], 4) } } : {}),
  };
}

export const geocode: ToolDef = {
  name: "geocode",
  title: "Place name to coordinates",
  description:
    "Turn a place name (town, region, beach, lake, mountain, address) into coordinates to use with search_spots and find_ev_chargers. " +
    "Returns up to 10 matches, best first, each with name, kind, region, country, lat, lng and bbox when known. " +
    "Add the country to the query to disambiguate (\"Tarifa, Spain\"), or pass near_lat/near_lng to prefer matches near a point. Data © OpenStreetMap contributors.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 2, maxLength: 120, description: "Place name, e.g. \"Lago di Garda\" or \"Cabo de Gata, Spain\"." },
      near_lat: { type: "number", minimum: -90, maximum: 90 },
      near_lng: { type: "number", minimum: -180, maximum: 180 },
      limit: { type: "integer", minimum: 1, maximum: LIMITS.geocodeLimitMax, description: `Default ${LIMITS.geocodeLimitDefault}.` },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async run(args, tc) {
    const query = str(args, "query", 120);
    if (!query || query.length < 2) throw new ToolInputError("query is required (2+ characters)");
    const limit = num(args, "limit", { min: 1, max: LIMITS.geocodeLimitMax, def: LIMITS.geocodeLimitDefault, int: true })!;
    const nearLat = num(args, "near_lat", { min: -90, max: 90 });
    const nearLng = num(args, "near_lng", { min: -180, max: 180 });
    if ((nearLat == null) !== (nearLng == null)) throw new ToolInputError("near_lat and near_lng go together");
    const q = new URLSearchParams({ q: query.toLowerCase(), limit: String(limit), lang: "en" });
    if (nearLat != null && nearLng != null) {
      q.set("lat", String(round(nearLat, 2)));
      q.set("lon", String(round(nearLng, 2)));
    }
    const text = await cachedText(tc, `geocode?${q}`, `${PHOTON_URL}?${q}`, GEOCODE_TTL, {
      headers: { "User-Agent": "p5n-mcp/1.0", Accept: "application/json" },
    });
    const features = (JSON.parse(text) as { features?: PhotonFeature[] }).features ?? [];
    const places = features.map(shapePhoton).filter((x) => x != null);
    return { places };
  },
};

export const listFilters: ToolDef = {
  name: "list_filters",
  title: "List filter values",
  description: "All valid values for search_spots filters (spot types and amenities with labels), sort options and the limits. The same values are already listed in each tool's schema.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async run() {
    return {
      types: SPOT_TYPES.map((t) => ({ key: t.key, label: t.label, ...(t.hint ? { hint: t.hint } : {}) })),
      amenities: AMENITIES.map((a) => ({ key: a.key, label: a.label })),
      sort: ["distance", "rating", "reviews"],
      limits: LIMITS,
    };
  },
};

export const TOOLS: ToolDef[] = [searchSpots, getSpot, findEvChargers, geocode, listFilters];
