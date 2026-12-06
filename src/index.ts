/**
 * Phase 1 — R2-only map Worker.
 * Serves SPA assets, PMTiles from R2, manifest from R2, stub place detail.
 */
import { handleDbExportDownload } from "./db-export";
import { handleOverlayTileRequest } from "./overlays/engine";
import { LAYERS } from "./overlays/layers";
import { MCP_PATH, handleMcpRequest } from "./mcp";
import { robotsTxtResponse, withNoIndex } from "./robots";
import { queryViewportPinsFromR2 } from "./tiles-viewport-pins";
import type { Env } from "./types";

const COGS_API = "https://p5n-api.hyperreader.eu";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return withNoIndex(await route(request, env, ctx));
  },

  async scheduled(): Promise<void> {
    /* no cron in Phase 1 */
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/robots.txt") return robotsTxtResponse();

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

    if (pathname === MCP_PATH || pathname === `${MCP_PATH}/`) {
      return handleMcpRequest(request, env, ctx);
    }
    // No OAuth here: MCP clients probing for it must get a 404, not the SPA page.
    if (pathname.startsWith("/.well-known/oauth-")) {
      return json({ error: "not found" }, 404);
    }

    if (pathname.startsWith("/tiles/")) {
      return serveTileFromR2(request, env, pathname.slice("/tiles/".length));
    }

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

    if (request.method === "GET" && pathname === "/api/tiles/manifest") {
      return serveManifest(request, env, url);
    }

    if (request.method === "GET" && pathname === "/api/tiles/viewport-pins") {
      return (await cogsViewportPins(env, url)) ?? serveViewportPins(request, env, url);
    }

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

    const placeMatch = pathname.match(/^\/api\/places\/([^/]+)$/);
    if (request.method === "GET" && placeMatch) {
      return proxyAPI(request, `/api/places/${encodeURIComponent(placeMatch[1])}${url.search}`);
    }
    if (request.method === "GET" && pathname === "/api/search") {
      return proxyAPI(request, `/api/search${url.search}`);
    }
    if (request.method === "GET" && pathname === "/api/attributes") {
      return proxyAPI(request, "/api/attributes");
    }

    if (request.method === "GET" && pathname === "/api/pins/bbox") {
      return json({ p: [], n: 0 }, 200, { "cache-control": "public, max-age=3600" });
    }
    if (request.method === "GET" && pathname === "/api/pins/grid") {
      return json({ cells: [], count: 0, pin_count: 0 }, 200, { "cache-control": "public, max-age=3600" });
    }
    if (request.method === "GET" && pathname === "/api/pins/tiles") {
      return json({ t: {}, n: 0 }, 200, { "cache-control": "public, max-age=3600" });
    }
    if (request.method === "GET" && pathname === "/api/enrich") {
      return json({ e: [], n: 0 }, 200, { "cache-control": "public, max-age=3600" });
    }
    if (request.method === "POST" && pathname === "/api/tiles/bake") {
      return proxyAPI(request, "/api/tiles/bake");
    }
    if (request.method === "GET" && pathname === "/api/tiles/bake/status") {
      return proxyAPI(request, "/api/tiles/bake/status");
    }
    if ((request.method === "GET" || request.method === "HEAD") && pathname.startsWith("/api/overlays/")) {
      return handleOverlayTileRequest(request, env, ctx, LAYERS);
    }

    if (request.method === "GET" && pathname === "/api/stats") {
      const live = await cogsStats(env);
      if (live) return json(live, 200, { "cache-control": "public, max-age=30", "x-p5n-source": "cogs" });
      const manifest = await readManifest(env);
      return json({
        places: manifest?.place_count ?? 0,
        message: "Map uses baked PMTiles from R2",
        scrape: { code: "disabled", label: "Scrape disabled — Phase 1" },
      });
    }

    if (pathname.startsWith("/api/")) {
      return json({ error: "not available" }, 404);
    }

    if (env.ASSETS) {
      const assetUrl = new URL(request.url);
      assetUrl.pathname = "/index.html";
      return env.ASSETS.fetch(new Request(assetUrl, request));
    }
    return json({ error: "not found" }, 404);
}

async function readManifest(env: Env): Promise<Record<string, unknown> | null> {
  if (!env.TILES) return null;
  const obj = await env.TILES.get("manifest.json");
  if (!obj) return null;
  try {
    return (await obj.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Pin count and scraper state from the CoGS backend, in the shape the stats bar reads. */
async function cogsStats(env: Env): Promise<Record<string, unknown> | null> {
  if (!env.COGS_API_URL) return null;
  try {
    const resp = await fetch(`${env.COGS_API_URL}/api/stats`, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return null;
    const s = (await resp.json()) as {
      places?: number;
      policy?: { Enabled?: boolean; DelayMs?: number };
      tile_manifest?: Record<string, unknown>;
    };
    const on = Boolean(s.policy?.Enabled);
    return {
      places: s.places ?? 0,
      message: "Pins from the CoGS backend",
      scrape: {
        code: on ? "running" : "disabled",
        label: on ? "Scraping (CoGS)" : "Scrape paused (CoGS)",
        request_delay_ms: s.policy?.DelayMs,
      },
      tile_manifest: s.tile_manifest,
    };
  } catch {
    return null;
  }
}

/** Zoomed-in pins come from the CoGS backend's SQLite. Null when it is unreachable, so the map falls back to the baked tiles. */
async function cogsViewportPins(env: Env, url: URL): Promise<Response | null> {
  if (!env.COGS_API_URL) return null;
  try {
    const resp = await fetch(`${env.COGS_API_URL}/api/tiles/viewport-pins${url.search}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return null;
    return new Response(resp.body, {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60", "x-p5n-source": "cogs" },
    });
  } catch {
    return null;
  }
}

async function serveViewportPins(_request: Request, env: Env, url: URL): Promise<Response> {
  const manifest = await readManifest(env);
  if (!manifest) return json({ error: "manifest missing" }, 503);

  const key = String(manifest.r2_key ?? manifest.file ?? "");
  if (!key) return json({ error: "manifest invalid" }, 503);

  const west = Number(url.searchParams.get("west"));
  const south = Number(url.searchParams.get("south"));
  const east = Number(url.searchParams.get("east"));
  const north = Number(url.searchParams.get("north"));
  if (![west, south, east, north].every(Number.isFinite)) {
    return json({ error: "bbox required" }, 400);
  }

  const maxPins = Math.min(2500, Math.max(1, Number(url.searchParams.get("limit") ?? 2500)));
  const nativeMaxZoom = Number(manifest.max_zoom ?? 9);

  try {
    const pins = await queryViewportPinsFromR2(env, key, nativeMaxZoom, { west, south, east, north }, maxPins);
    return json({ pins }, 200, { "cache-control": "public, max-age=60", "x-p5n-source": "r2" });
  } catch (err) {
    return json({ error: String(err instanceof Error ? err.message : err) }, 500);
  }
}

async function serveManifest(_request: Request, env: Env, url: URL): Promise<Response> {
  const manifest = await readManifest(env);
  if (!manifest) return json({ error: "manifest missing" }, 503);

  const key = String(manifest.r2_key ?? manifest.file ?? "");
  if (!key) return json({ error: "manifest invalid" }, 503);

  return json(
    {
      version: manifest.version ?? 0,
      built_at: manifest.built_at ?? null,
      place_count: manifest.place_count ?? 0,
      grid_cells: manifest.grid_cells ?? 0,
      tile_count: manifest.tile_count ?? 0,
      bytes: manifest.bytes ?? 0,
      max_zoom: manifest.max_zoom ?? 9,
      url: `${url.origin}/tiles/${key}`,
      bake_status: "published",
      bake_progress: 0,
      bake_total: 0,
      bake_error: null,
      bake_started_at: null,
      bake_phase: null,
    },
    200,
    { "cache-control": "public, max-age=300" },
  );
}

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

async function proxyAPI(request: Request, path: string): Promise<Response> {
  try {
    const upstream = await fetch(`${COGS_API}${path}`, {
      method: request.method,
      headers: { accept: request.headers.get("accept") ?? "*/*" },
    });
    const headers = new Headers();
    headers.set("content-type", upstream.headers.get("content-type") ?? "application/json; charset=utf-8");
    headers.set("cache-control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (err) {
    return json({ error: String(err instanceof Error ? err.message : err) }, 502);
  }
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
  });
}
