/**
 * Generic overlay engine: one tile = every source of a layer fetched in parallel,
 * normalized features merged and deduped, then cached at the edge (Cache API only).
 *
 * A source is anything that can return OverlayFeature[] for a bbox — a live API
 * adapter (sources/ocm-chargers.ts) or a daily R2 snapshot (sources/snapshot.ts).
 */
import {
  distanceM,
  inBbox,
  overlayTilePath,
  padBbox,
  parseOverlayTilePath,
  tileToBbox,
  type Bbox,
  type OverlayFeature,
  type OverlayLayerMeta,
  type OverlayTileResponse,
  type TileCoord,
} from "../../shared/overlays";
import type { Env } from "../types";

export type SourceResult = { features: OverlayFeature[]; capped?: boolean };

export interface OverlaySource {
  id: string;
  /** Countries where this source is the register of record. Other sources' features there get flagged when it does not list them. */
  authoritativeFor?: string[];
  fetch(bbox: Bbox, env: Env): Promise<SourceResult>;
}

export type DedupeRule = {
  /** Features from different sources this close are the same place. */
  radiusM: number;
  /** Up to this far, they are the same place when their names or operators share a word. */
  nameRadiusM: number;
};

export type OverlayLayer = OverlayLayerMeta & {
  /** Priority order: when two features are the same place, the earlier source's feature is kept. */
  sources: OverlaySource[];
  dedupe?: DedupeRule;
  /** Flag to put on features missing from an authoritative source. */
  missingFlag?: string;
  cacheTtlSeconds: number;
  /** Bump when the tile payload changes shape, so old edge-cached tiles are ignored. */
  version: number;
};

const STOPWORDS = new Set([
  "the", "and", "del", "las", "los", "por", "calle", "avenida", "avda", "plaza", "carretera", "parking", "station", "estacion",
  "charger", "charging", "carga", "recarga", "punto", "puntos", "electrolinera", "public", "publico", "ev",
]);

export function nameTokens(...parts: Array<unknown>): Set<string> {
  const out = new Set<string>();
  for (const p of parts) {
    if (typeof p !== "string") continue;
    const words = p.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/);
    for (const w of words) if (w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w)) out.add(w);
  }
  return out;
}

/** Words of the feature's name and operator, minus its town (the last part of the address): "Sevilla" alone must not merge two chargers. */
export function featureTokens(f: OverlayFeature): Set<string> {
  const tokens = nameTokens(f.title, f.props.operator);
  const address = typeof f.props.address === "string" ? f.props.address : "";
  const town = address.includes(",") ? address.slice(address.lastIndexOf(",") + 1) : address;
  for (const t of nameTokens(town)) tokens.delete(t);
  return tokens;
}

function sharesToken(a: Set<string>, b: Set<string>): boolean {
  for (const t of a) if (b.has(t)) return true;
  return false;
}

/**
 * Merge per-source features (given in layer priority order). A lower-priority feature
 * that matches a kept one is dropped and linked from the kept feature's `also`;
 * missing props are filled from it. Non-authoritative features in a country whose
 * authoritative source answered get `missingFlag`.
 */
export function mergeSources(
  layer: Pick<OverlayLayer, "dedupe" | "missingFlag">,
  results: Array<{ source: OverlaySource; ok: boolean; features: OverlayFeature[] }>,
): OverlayFeature[] {
  const kept: Array<{ f: OverlayFeature; tokens: Set<string> }> = [];
  const grid = new Map<string, number[]>();
  const rule = layer.dedupe;
  const cellDeg = rule ? Math.max(rule.radiusM, rule.nameRadiusM) / 111_320 : 1;
  const cellOf = (lat: number, lng: number) => [Math.floor(lat / cellDeg), Math.floor(lng / cellDeg)];
  const covered = new Set<string>();
  for (const r of results) if (r.ok) for (const c of r.source.authoritativeFor ?? []) covered.add(c);

  for (const r of results) {
    const authoritative = new Set(r.source.authoritativeFor ?? []);
    for (const f of r.features) {
      const tokens = featureTokens(f);
      let match: (typeof kept)[number] | undefined;
      if (rule) {
        const [cy, cx] = cellOf(f.lat, f.lng);
        let best = Infinity;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            for (const i of grid.get(`${cy + dy}:${cx + dx}`) ?? []) {
              const k = kept[i];
              if (k.f.source === f.source) continue;
              const d = distanceM(f.lat, f.lng, k.f.lat, k.f.lng);
              const same = d <= rule.radiusM || (d <= rule.nameRadiusM && sharesToken(tokens, k.tokens));
              if (same && d < best) {
                best = d;
                match = k;
              }
            }
          }
        }
      }
      if (match) {
        const k = match.f;
        (k.also ??= []).push({ source: f.source, id: f.id, url: f.url, title: f.title });
        for (const [key, v] of Object.entries(f.props)) if (k.props[key] == null && v != null) k.props[key] = v;
        // A source may mark its title as generated (e.g. "Operator · street" for a register code); prefer a real name.
        if (k.props.title_generated && !f.props.title_generated && f.title) {
          k.title = f.title;
          delete k.props.title_generated;
        }
        continue;
      }
      const out: OverlayFeature = { ...f, props: { ...f.props }, ...(f.also ? { also: [...f.also] } : {}) };
      if (layer.missingFlag && f.country && !authoritative.has(f.country) && covered.has(f.country)) {
        out.flags = [...(f.flags ?? []), layer.missingFlag];
      }
      kept.push({ f: out, tokens });
      if (rule) {
        const [cy, cx] = cellOf(f.lat, f.lng);
        const key = `${cy}:${cx}`;
        const cell = grid.get(key);
        if (cell) cell.push(kept.length - 1);
        else grid.set(key, [kept.length - 1]);
      }
    }
  }
  return kept.map((k) => k.f);
}

/** Build one tile: fetch every source over the tile plus a dedupe margin, merge, clip to the tile. */
export async function buildOverlayTile(layer: OverlayLayer, tile: TileCoord, env: Env): Promise<OverlayTileResponse> {
  const bbox = tileToBbox(tile);
  const padded = layer.dedupe ? padBbox(bbox, layer.dedupe.nameRadiusM) : bbox;
  const settled = await Promise.all(
    layer.sources.map(async (source) => {
      try {
        const r = await source.fetch(padded, env);
        return { source, ok: true, features: r.features, capped: !!r.capped, reason: undefined as string | undefined };
      } catch (err) {
        const reason = (err instanceof Error ? err.message : String(err)).slice(0, 120);
        return { source, ok: false, features: [] as OverlayFeature[], capped: false, reason };
      }
    }),
  );
  const features = mergeSources(layer, settled).filter((f) => inBbox(f.lat, f.lng, bbox));
  const sources: OverlayTileResponse["sources"] = {};
  const errors: Record<string, string> = {};
  for (const s of settled) {
    sources[s.source.id] = s.ok ? "ok" : "error";
    if (!s.ok && s.reason) errors[s.source.id] = s.reason;
  }
  return {
    layer: layer.id,
    ...tile,
    features,
    n: features.length,
    capped: settled.some((s) => s.capped),
    sources,
    ...(Object.keys(errors).length ? { errors } : {}),
  };
}

function cacheKey(origin: string, layer: OverlayLayer, tile: TileCoord): Request {
  return new Request(`${origin}${overlayTilePath(layer.id, tile)}?v=${layer.version}`, { method: "GET" });
}

/** A tile with a failed source is cached briefly so a flaky upstream heals quickly. */
const DEGRADED_TTL_SECONDS = 300;

/** Cached tile, or build it and cache it. Shared by the map route and MCP. */
export async function overlayTile(
  layer: OverlayLayer,
  tile: TileCoord,
  env: Env,
  ctx: ExecutionContext,
  origin: string,
): Promise<{ payload: OverlayTileResponse; cache: "HIT" | "MISS" }> {
  const key = cacheKey(origin, layer, tile);
  try {
    const hit = await caches.default.match(key);
    if (hit) return { payload: (await hit.json()) as OverlayTileResponse, cache: "HIT" };
  } catch {
    /* cache read is best-effort */
  }
  const payload = await buildOverlayTile(layer, tile, env);
  const degraded = Object.values(payload.sources).includes("error");
  const ttl = degraded ? DEGRADED_TTL_SECONDS : layer.cacheTtlSeconds;
  const stored = new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${ttl}` },
  });
  ctx.waitUntil(caches.default.put(key, stored).catch(() => undefined));
  return { payload, cache: "MISS" };
}

function jsonResponse(data: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

/** GET /api/overlays/{layer}/tiles/{z}/{x}/{y} */
export async function handleOverlayTileRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  layers: Record<string, OverlayLayer>,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return jsonResponse({ error: "method not allowed" }, 405);
  const url = new URL(request.url);
  const parsed = parseOverlayTilePath(url.pathname);
  if (!parsed) return jsonResponse({ error: "invalid tile" }, 400);
  const layer = layers[parsed.layer];
  if (!layer) return jsonResponse({ error: "unknown layer" }, 404);
  if (parsed.tile.z < layer.minZoom) return jsonResponse({ error: "zoom in to load this layer" }, 400);
  const { payload, cache } = await overlayTile(layer, parsed.tile, env, ctx, url.origin);
  if (Object.values(payload.sources).every((s) => s === "error")) {
    return jsonResponse({ error: "overlay sources unavailable" }, 502, { "cache-control": "no-store" });
  }
  const degraded = Object.values(payload.sources).includes("error");
  return jsonResponse(payload, 200, {
    "cache-control": `public, max-age=${degraded ? DEGRADED_TTL_SECONDS : layer.cacheTtlSeconds}`,
    "x-p5n-overlay-cache": cache,
  });
}
