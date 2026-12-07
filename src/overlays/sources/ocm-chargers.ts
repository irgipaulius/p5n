/** Open Charge Map adapter: public Type 2 chargers for any bbox, live from the OCM API (CC BY 4.0). */
import {
  defaultType2Kw,
  ocmPinUrl,
  type2Count,
  EV_SOURCE_OCM,
  OCM_PLUG_BY_ID,
  type EvPlug,
  type EvPlugId,
} from "../../../shared/ev-chargers";
import type { Bbox, OverlayFeature } from "../../../shared/overlays";
import type { Env } from "../../types";
import type { OverlaySource } from "../engine";

const OCM_POI_URL = "https://api.openchargemap.io/v3/poi/";
const OCM_REF_URL = "https://api.openchargemap.io/v3/referencedata/";
/** Compact operator id→name map in the Cache API (not the bulky reference payload). */
const OCM_OPERATORS_CACHE_URL = "https://ocm.internal/operators?v=1";
const OCM_OPERATORS_TTL_SECONDS = 24 * 60 * 60;
const OCM_OPERATORS_MEM_MS = 60 * 60 * 1000;
const OCM_TIMEOUT_MS = 8000;
/** One retry: OCM answers a burst of tile requests with 429 or a 5xx now and then. */
const OCM_RETRY_DELAY_MS = 350;
const OCM_RETRY_MAX_MS = 2000;
export const OCM_MAX_RESULTS = 500;

/** Type 2 socket (25), Type 2 tethered (1036), CCS2 (33), CHAdeMO (2), Schuko F/E (16, 17). */
export const OCM_PLUG_IDS = new Set(Object.keys(OCM_PLUG_BY_ID).map(Number));
/** @deprecated use OCM_PLUG_IDS; kept as the Type 2 subset for tests that name it. */
export const OCM_TYPE2_IDS = new Set([25, 1036]);
/** Public, membership, pay-at-location, notice required. Not private or unknown. */
export const OCM_USAGE_LABELS: Record<number, string> = {
  1: "Public",
  4: "Public — membership required",
  5: "Public — pay at location",
  7: "Public — notice required",
};
/** 100 not operational, 150 planned, 200/210 removed. */
const OCM_DEAD_STATUS_MIN = 100;

/** OCM CountryID -> ISO code, for the countries near the spot map's coverage. */
const OCM_COUNTRY: Record<number, string> = { 210: "ES", 180: "PT", 80: "FR", 10: "AD", 89: "GI", 153: "MA" };

/** "(north,west),(south,east)" — OCM wants top-left then bottom-right. */
export function ocmBoundingBoxParam(b: Bbox): string {
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  return `(${r(b.north)},${r(b.west)}),(${r(b.south)},${r(b.east)})`;
}

/** Query string for OCM; the API key goes in a header, never on the URL. */
export function buildOcmSearchParams(bbox: Bbox): URLSearchParams {
  return new URLSearchParams({
    output: "json",
    boundingbox: ocmBoundingBoxParam(bbox),
    connectiontypeid: [...OCM_PLUG_IDS].join(","),
    usagetypeid: Object.keys(OCM_USAGE_LABELS).join(","),
    compact: "true",
    verbose: "false",
    maxresults: String(OCM_MAX_RESULTS),
    client: "p5n",
  });
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function day(v: unknown): string | null {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

export type OperatorMap = Map<number, string>;

let operatorMem: { at: number; map: OperatorMap } | null = null;

/** Clear the in-isolate operator cache (tests). */
export function clearOcmOperatorCache(): void {
  operatorMem = null;
}

function parseOperatorMap(raw: unknown): OperatorMap {
  const map: OperatorMap = new Map();
  if (Array.isArray(raw)) {
    for (const item of raw) addOperator(map, item);
    return map;
  }
  if (!raw || typeof raw !== "object") return map;
  const operators = (raw as { Operators?: unknown }).Operators;
  if (Array.isArray(operators)) {
    for (const item of operators) addOperator(map, item);
    return map;
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = Number(k);
    const title = str(v);
    if (Number.isFinite(id) && title) map.set(id, title);
  }
  return map;
}

function addOperator(map: OperatorMap, item: unknown): void {
  if (!item || typeof item !== "object") return;
  const id = num((item as { ID?: unknown }).ID);
  const title = str((item as { Title?: unknown }).Title);
  if (id != null && title) map.set(id, title);
}

function compactOperators(map: OperatorMap): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, title] of map) out[String(id)] = title;
  return out;
}

/** Operator names for compact OCM responses, from memory then Cache API then the reference endpoint. */
export async function loadOcmOperators(env: Env): Promise<OperatorMap> {
  const now = Date.now();
  if (operatorMem && now - operatorMem.at < OCM_OPERATORS_MEM_MS) return operatorMem.map;

  try {
    const hit = await caches.default.match(OCM_OPERATORS_CACHE_URL);
    if (hit) {
      const map = parseOperatorMap(await hit.json());
      if (map.size) {
        operatorMem = { at: now, map };
        return map;
      }
    }
  } catch {
    /* cache is optional */
  }

  const key = env.OCM_API_KEY?.trim();
  if (!key) throw new Error("OCM_API_KEY is not set");
  const resp = await fetch(OCM_REF_URL, {
    headers: { "X-API-Key": key, Accept: "application/json", "User-Agent": "p5n-overlays/1.0" },
    signal: AbortSignal.timeout(OCM_TIMEOUT_MS),
  });
  if (!resp.ok) throw new Error(`OCM referencedata HTTP ${resp.status}`);
  const map = parseOperatorMap(await resp.json());
  operatorMem = { at: now, map };
  try {
    await caches.default.put(
      OCM_OPERATORS_CACHE_URL,
      new Response(JSON.stringify(compactOperators(map)), {
        headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${OCM_OPERATORS_TTL_SECONDS}` },
      }),
    );
  } catch {
    /* cache is optional */
  }
  return map;
}

type OcmPoi = {
  ID?: unknown;
  UsageTypeID?: unknown;
  StatusTypeID?: unknown;
  OperatorID?: unknown;
  OperatorInfo?: { Title?: unknown } | null;
  DateLastVerified?: unknown;
  DateLastStatusUpdate?: unknown;
  AddressInfo?: {
    Title?: unknown;
    AddressLine1?: unknown;
    Town?: unknown;
    Latitude?: unknown;
    Longitude?: unknown;
    CountryID?: unknown;
  } | null;
  Connections?: Array<{ ConnectionTypeID?: unknown; PowerKW?: unknown; Quantity?: unknown; StatusTypeID?: unknown }> | null;
  NumberOfPoints?: unknown;
};

/** Normalize one OCM POI, or null when it is not a usable public charger of a known plug type. */
export function ocmFeature(raw: unknown, operators?: OperatorMap): OverlayFeature | null {
  if (!raw || typeof raw !== "object") return null;
  const poi = raw as OcmPoi;
  const id = num(poi.ID);
  const a = poi.AddressInfo;
  const lat = num(a?.Latitude);
  const lng = num(a?.Longitude);
  if (id == null || lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  // OCM lists unlocated chargers at or next to 0,0 ("Null Island", in the Gulf of Guinea).
  if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) return null;
  const usage = num(poi.UsageTypeID);
  if (usage == null || !(usage in OCM_USAGE_LABELS)) return null;
  const status = num(poi.StatusTypeID);
  if (status != null && status >= OCM_DEAD_STATUS_MIN) return null;

  const connections = Array.isArray(poi.Connections) ? poi.Connections : [];
  const byId = new Map<EvPlugId, EvPlug>();
  for (const c of connections) {
    const plugId = OCM_PLUG_BY_ID[num(c.ConnectionTypeID) ?? -1];
    if (!plugId) continue;
    const n = num(c.Quantity);
    const qty = n != null && n > 0 ? n : 1;
    const kw = num(c.PowerKW);
    const prev = byId.get(plugId);
    if (!prev) byId.set(plugId, { id: plugId, n: qty, kw });
    else {
      prev.n += qty;
      if (kw != null && (prev.kw == null || kw > prev.kw)) prev.kw = kw;
    }
  }
  const plugs = [...byId.values()];
  if (!plugs.length) return null;
  const connectors = type2Count(plugs);
  const kw = defaultType2Kw(plugs);
  const address = [str(a?.AddressLine1), str(a?.Town)].filter(Boolean).join(", ") || null;
  const countryId = num(a?.CountryID);

  return {
    id: `${EV_SOURCE_OCM}:${id}`,
    source: EV_SOURCE_OCM,
    lat,
    lng,
    title: str(a?.Title) ?? `Charger ${id}`,
    url: ocmPinUrl(id),
    updated: day(poi.DateLastVerified) ?? day(poi.DateLastStatusUpdate),
    country: countryId != null ? (OCM_COUNTRY[countryId] ?? null) : null,
    props: {
      kw,
      connectors,
      plugs,
      operator: str(poi.OperatorInfo?.Title) ?? (num(poi.OperatorID) != null ? (operators?.get(num(poi.OperatorID)!) ?? null) : null),
      access: OCM_USAGE_LABELS[usage],
      address,
      verified: day(poi.DateLastVerified),
      ...(str(a?.Title) ? {} : { title_generated: true }),
    },
  };
}

export function ocmFeatures(raw: unknown, operators?: OperatorMap): OverlayFeature[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: OverlayFeature[] = [];
  for (const item of raw) {
    const f = ocmFeature(item, operators);
    if (!f || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push(f);
  }
  return out;
}

async function fetchPois(url: string, key: string): Promise<Response> {
  const attempt = () =>
    fetch(url, {
      headers: { "X-API-Key": key, Accept: "application/json", "User-Agent": "p5n-overlays/1.0" },
      signal: AbortSignal.timeout(OCM_TIMEOUT_MS),
    });
  let resp: Response | null = null;
  try {
    resp = await attempt();
  } catch {
    /* network error or timeout: retry once below */
  }
  if (resp && (resp.ok || (resp.status !== 429 && resp.status < 500))) return resp;
  // Wait as long as OCM asks (Retry-After, in seconds), but never long enough to stall the tile.
  const asked = Number(resp?.headers.get("retry-after")) * 1000;
  const wait = Number.isFinite(asked) && asked > 0 ? Math.min(asked, OCM_RETRY_MAX_MS) : OCM_RETRY_DELAY_MS;
  await new Promise((resolve) => setTimeout(resolve, wait));
  return attempt();
}

export const ocmChargers: OverlaySource = {
  id: EV_SOURCE_OCM,
  async fetch(bbox, env: Env) {
    const key = env.OCM_API_KEY?.trim();
    if (!key) throw new Error("OCM_API_KEY is not set");
    const poiReq = fetchPois(`${OCM_POI_URL}?${buildOcmSearchParams(bbox)}`, key);
    const [resp, operators] = await Promise.all([
      poiReq,
      loadOcmOperators(env).catch(() => new Map<number, string>()),
    ]);
    if (!resp.ok) {
      const after = resp.headers.get("retry-after");
      throw new Error(`OCM HTTP ${resp.status}${after ? ` (retry-after ${after.slice(0, 10)})` : ""}`);
    }
    const raw = (await resp.json()) as unknown[];
    return { features: ocmFeatures(raw, operators), capped: Array.isArray(raw) && raw.length >= OCM_MAX_RESULTS };
  },
};
