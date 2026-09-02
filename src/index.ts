/**
 * ARCHIVE MODE — project cancelled.
 * No D1. No scrape. No cron work.
 * Serve static frontend + R2 PMTiles so already-baked map data stays browsable.
 */
import { handleDbExportDownload } from "./db-export";
import type { Env } from "./types";

/** Last known baked PMTiles (from tile_manifest before D1 was frozen). */
const ARCHIVED_PMTILES = {
  version: 1786377937749,
  r2_key: "pins-v1786377937749.pmtiles",
  place_count: 88867,
  grid_cells: 0,
  tile_count: 0,
  bytes: 1002076,
  built_at: "2026-08-10T16:05:38.480Z",
} as const;

const GONE = {
  ok: false,
  archived: true,
  reason: "p5n cancelled — D1 disabled to stop quota burn; map uses baked PMTiles only",
};

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    // Static assets / SPA shell — never touch storage backends beyond ASSETS.
    if (
      pathname.startsWith("/assets/") ||
      pathname === "/sw.js" ||
      pathname === "/manifest.webmanifest" ||
      pathname === "/icon.svg" ||
      pathname === "/favicon.ico"
    ) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return json({ error: "not found" }, 404);
    }

    if (pathname.startsWith("/tiles/")) {
      return serveTileFromR2(request, env, pathname.slice("/tiles/".length));
    }

    // Emergency dump — R2 only (no D1).
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      (pathname === "/api/export/db" || pathname === "/api/export/db.sql.gz")
    ) {
      return handleDbExportDownload(request, env);
    }

    if (request.method === "GET" && (pathname === "/" || pathname === "/dashboard")) {
      if (env.ASSETS) {
        const assetUrl = new URL(request.url);
        assetUrl.pathname = "/index.html";
        return env.ASSETS.fetch(new Request(assetUrl, request));
      }
      return json({ error: "assets missing" }, 503);
    }

    // Manifest from constants + R2 key — zero D1.
    if (request.method === "GET" && pathname === "/api/tiles/manifest") {
      const tilesUrl = `${url.origin}/tiles/${ARCHIVED_PMTILES.r2_key}`;
      return json(
        {
          version: ARCHIVED_PMTILES.version,
          built_at: ARCHIVED_PMTILES.built_at,
          place_count: ARCHIVED_PMTILES.place_count,
          grid_cells: ARCHIVED_PMTILES.grid_cells,
          tile_count: ARCHIVED_PMTILES.tile_count,
          bytes: ARCHIVED_PMTILES.bytes,
          url: tilesUrl,
          bake_status: "archived",
          bake_progress: 0,
          bake_total: 0,
          bake_error: null,
          bake_started_at: null,
          bake_phase: null,
          archived: true,
        },
        200,
        { "cache-control": "public, max-age=3600" },
      );
    }

    // IP geo uses CF request metadata only.
    if (request.method === "GET" && pathname === "/api/geo/ip") {
      const cf = request.cf as { latitude?: string; longitude?: string; city?: string; country?: string } | undefined;
      if (cf?.latitude && cf?.longitude) {
        const lat = Number(cf.latitude);
        const lng = Number(cf.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          return json({ lat, lng, city: cf.city ?? null, country: cf.country ?? null, source: "ip" });
        }
      }
      return json({ lat: 50, lng: 10, city: null, country: null, source: "default" });
    }

    // Empty stubs so the map client does not hammer failing endpoints.
    if (request.method === "GET" && pathname === "/api/pins/bbox") {
      return json({ p: [], n: 0, archived: true }, 200, { "cache-control": "public, max-age=3600" });
    }
    if (request.method === "GET" && pathname === "/api/pins/grid") {
      return json({ cells: [], count: 0, pin_count: 0, archived: true }, 200, {
        "cache-control": "public, max-age=3600",
      });
    }
    if (request.method === "GET" && pathname === "/api/pins/tiles") {
      return json({ t: {}, n: 0, archived: true }, 200, { "cache-control": "public, max-age=3600" });
    }
    if (request.method === "GET" && pathname === "/api/enrich") {
      return json({ e: [], n: 0, archived: true }, 200, { "cache-control": "public, max-age=3600" });
    }
    if (request.method === "GET" && pathname === "/api/attributes") {
      return json({ attributes: [], archived: true }, 200, { "cache-control": "public, max-age=3600" });
    }
    if (request.method === "GET" && pathname === "/api/tiles/bake/status") {
      return json({ bake_status: "archived", archived: true });
    }
    if (request.method === "GET" && pathname === "/api/stats") {
      return json({
        archived: true,
        places: ARCHIVED_PMTILES.place_count,
        message: GONE.reason,
        scrape: { code: "archived", label: "Project archived — D1 off" },
      });
    }

    // Everything that used to touch D1 (scrape, search, places, stream, bake, crawl).
    if (pathname.startsWith("/api/")) {
      return json(GONE, 410);
    }

    if (env.ASSETS) {
      const assetUrl = new URL(request.url);
      assetUrl.pathname = "/index.html";
      return env.ASSETS.fetch(new Request(assetUrl, request));
    }
    return json({ error: "not found" }, 404);
  },

  // Cron removed from wrangler.toml; no-op if a stale trigger still fires.
  async scheduled(): Promise<void> {
    /* intentionally empty — D1 scrape disabled */
  },
} satisfies ExportedHandler<Env>;

async function serveTileFromR2(request: Request, env: Env, key: string): Promise<Response> {
  if (!env.TILES) return json({ error: "tiles bucket missing" }, 503);
  if (!key || key.includes("..")) return json({ error: "not found" }, 404);

  const rangeHeader = request.headers.get("Range");
  const object = await env.TILES.get(key, rangeHeader ? { range: request.headers } : undefined);
  if (!object) return json({ error: "not found" }, 404);

  const headers = new Headers();
  headers.set("cache-control", "public, max-age=31536000, immutable");
  headers.set("accept-ranges", "bytes");
  headers.set("content-type", "application/vnd.pmtiles");
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);

  if (object.range && typeof object.range === "object" && "offset" in object.range) {
    const offset = object.range.offset ?? 0;
    const length = object.range.length ?? Math.max(0, object.size - offset);
    const end = offset + length - 1;
    headers.set("content-range", `bytes ${offset}-${end}/${object.size}`);
    headers.set("content-length", String(length));
    return new Response(object.body, { status: 206, headers });
  }

  headers.set("content-length", String(object.size));
  return new Response(object.body, { status: 200, headers });
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
  });
}
