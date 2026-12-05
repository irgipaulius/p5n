/**
 * Viewport Type 2 charger tiles from Open Charge Map.
 * Cached only in the Cloudflare Cache API (caches.default) with a 12h TTL.
 * Not stored in D1, R2, or KV — the edge cache expires and evicts under pressure.
 */
import {
  EV_CACHE_TTL_SECONDS,
  EV_CONNECTION_TYPE_IDS,
  EV_MAX_RESULTS,
  EV_MIN_ZOOM,
  EV_TYPE2_CONNECTION_IDS,
  EV_USAGE_TYPE_IDS,
  evTilePath,
  ocmBoundingBoxParam,
  parseEvTilePath,
  tileToBbox,
  type EvCharger,
  type EvTileCoord,
  type EvTileResponse,
} from "../shared/ev-chargers";
import type { Env } from "./types";

const OCM_POI_URL = "https://api.openchargemap.io/v3/poi/";
const OCM_TIMEOUT_MS = 8000;
const CACHE_CONTROL = `public, max-age=${EV_CACHE_TTL_SECONDS}`;

export type { EvCharger, EvTileResponse };

export function evCacheRequest(request: Request, tile: EvTileCoord): Request {
  const url = new URL(evTilePath(tile), request.url);
  url.search = "";
  url.hash = "";
  return new Request(url.toString(), { method: "GET" });
}

/** Query string for OCM — the API key is never placed on the URL. */
export function buildOcmSearchParams(tile: EvTileCoord): URLSearchParams {
  const bbox = tileToBbox(tile);
  return new URLSearchParams({
    output: "json",
    boundingbox: ocmBoundingBoxParam(bbox),
    connectiontypeid: EV_CONNECTION_TYPE_IDS,
    usagetypeid: EV_USAGE_TYPE_IDS,
    compact: "true",
    verbose: "false",
    maxresults: String(EV_MAX_RESULTS),
    client: "p5n",
  });
}

export function buildOcmRequestUrl(tile: EvTileCoord): string {
  return `${OCM_POI_URL}?${buildOcmSearchParams(tile).toString()}`;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s ? s : null;
}

type OcmConnection = {
  ConnectionTypeID?: unknown;
  PowerKW?: unknown;
  Quantity?: unknown;
};

type OcmPoi = {
  ID?: unknown;
  UsageTypeID?: unknown;
  OperatorID?: unknown;
  OperatorInfo?: { Title?: unknown } | null;
  AddressInfo?: {
    Title?: unknown;
    Latitude?: unknown;
    Longitude?: unknown;
  } | null;
  Connections?: OcmConnection[] | null;
  NumberOfPoints?: unknown;
};

export function trimOcmPoi(raw: unknown): EvCharger | null {
  if (!raw || typeof raw !== "object") return null;
  const poi = raw as OcmPoi;
  const id = asNumber(poi.ID);
  const addr = poi.AddressInfo;
  const lat = asNumber(addr?.Latitude);
  const lng = asNumber(addr?.Longitude);
  if (id == null || lat == null || lng == null) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

  const usage = asNumber(poi.UsageTypeID);
  if (usage == null) return null;
  const allowed = EV_USAGE_TYPE_IDS.split(",").map(Number);
  if (!allowed.includes(usage)) return null;

  const connections = Array.isArray(poi.Connections) ? poi.Connections : [];
  const type2 = connections.filter((c) => EV_TYPE2_CONNECTION_IDS.has(asNumber(c.ConnectionTypeID) ?? -1));
  const counted = type2.length > 0 ? type2 : connections;
  let connectors = 0;
  let kw: number | null = null;
  for (const c of counted) {
    const qty = asNumber(c.Quantity);
    connectors += qty != null && qty > 0 ? qty : 1;
    const power = asNumber(c.PowerKW);
    if (power != null && (kw == null || power > kw)) kw = power;
  }
  if (connectors <= 0) {
    const points = asNumber(poi.NumberOfPoints);
    connectors = points != null && points > 0 ? points : 1;
  }

  return {
    id,
    lat,
    lng,
    title: asString(addr?.Title) ?? `Charger ${id}`,
    kw,
    operator: asString(poi.OperatorInfo?.Title),
    usage,
    connectors,
  };
}

export function trimOcmPois(raw: unknown): EvCharger[] {
  if (!Array.isArray(raw)) return [];
  const out: EvCharger[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    const charger = trimOcmPoi(item);
    if (!charger || seen.has(charger.id)) continue;
    seen.add(charger.id);
    out.push(charger);
  }
  return out;
}

function json(data: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function evHeaders(cache: "HIT" | "MISS" | "SKIP", extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { "x-p5n-ev-cache": cache, ...extra };
  if (cache === "HIT" || cache === "MISS") headers["cache-control"] = CACHE_CONTROL;
  else headers["cache-control"] = "no-store";
  return headers;
}

async function readCache(request: Request, tile: EvTileCoord): Promise<Response | null> {
  try {
    const hit = await caches.default.match(evCacheRequest(request, tile));
    if (!hit) return null;
    const body = await hit.text();
    return new Response(body, {
      status: 200,
      headers: evHeaders("HIT", {
        "content-type": hit.headers.get("content-type") ?? "application/json; charset=utf-8",
      }),
    });
  } catch {
    return null;
  }
}

async function writeCache(request: Request, tile: EvTileCoord, payload: EvTileResponse): Promise<void> {
  const response = new Response(JSON.stringify(payload), {
    status: 200,
    headers: evHeaders("MISS"),
  });
  try {
    await caches.default.put(evCacheRequest(request, tile), response);
  } catch {
    /* cache write is best-effort */
  }
}

export async function handleEvTileRequest(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "method not allowed" }, 405, evHeaders("SKIP"));
  }

  const tile = parseEvTilePath(new URL(request.url).pathname);
  if (!tile) return json({ error: "invalid tile" }, 400, evHeaders("SKIP"));
  if (tile.z < EV_MIN_ZOOM) {
    return json({ error: "zoom in to load chargers" }, 400, evHeaders("SKIP"));
  }

  const cached = await readCache(request, tile);
  if (cached) return cached;

  const apiKey = env.OCM_API_KEY?.trim() ?? "";
  if (!apiKey) return json({ error: "ev chargers unavailable" }, 503, evHeaders("SKIP"));

  let upstream: Response;
  try {
    upstream = await fetch(buildOcmRequestUrl(tile), {
      method: "GET",
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
        "User-Agent": "p5n-ev/1.0",
      },
      signal: AbortSignal.timeout(OCM_TIMEOUT_MS),
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return json({ error: timeout ? "upstream timeout" : "upstream unavailable" }, timeout ? 504 : 502, evHeaders("SKIP"));
  }

  if (!upstream.ok) {
    return json({ error: "upstream rejected the request" }, 502, evHeaders("SKIP"));
  }

  let raw: unknown;
  try {
    raw = await upstream.json();
  } catch {
    return json({ error: "upstream invalid" }, 502, evHeaders("SKIP"));
  }

  const chargers = trimOcmPois(raw);
  const payload: EvTileResponse = {
    chargers,
    n: chargers.length,
    capped: chargers.length >= EV_MAX_RESULTS,
    z: tile.z,
    x: tile.x,
    y: tile.y,
  };

  ctx.waitUntil(writeCache(request, tile, payload));
  return json(payload, 200, evHeaders("MISS"));
}
