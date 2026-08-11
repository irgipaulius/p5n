import type { Env } from "./types";

/** Canonical object key for the latest full SQL dump (gzip). */
export const EXPORT_OBJECT_KEY = "exports/p5n-full.sql.gz";

/**
 * Stream a prepared D1 SQL dump from R2 with HTTP Range support.
 * Resume with: curl -C - -o p5n-full.sql.gz 'URL?token=...'
 */
export async function handleDbExportDownload(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? request.headers.get("x-export-token") ?? "";
  const expected = env.EXPORT_DOWNLOAD_TOKEN;
  if (!expected || token !== expected) {
    return new Response(JSON.stringify({ error: "forbidden" }), {
      status: 403,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }

  const bucket = env.EXPORTS ?? env.TILES;
  if (!bucket) {
    return new Response(JSON.stringify({ error: "exports bucket not configured" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }

  if (request.method === "HEAD") {
    const head = await bucket.head(EXPORT_OBJECT_KEY);
    if (!head) {
      return new Response(JSON.stringify({ error: "export not ready" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(null, {
      status: 200,
      headers: exportHeaders(head.size, head.httpEtag, /* full */ true),
    });
  }

  if (request.method !== "GET") {
    return new Response("method not allowed", { status: 405 });
  }

  const rangeHeader = request.headers.get("Range");
  const object = await bucket.get(EXPORT_OBJECT_KEY, rangeHeader ? { range: request.headers } : undefined);
  if (!object) {
    return new Response(JSON.stringify({ error: "export not ready — dump not uploaded yet" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }

  const headers = exportHeaders(object.size, object.httpEtag, !rangeHeader);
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

function exportHeaders(size: number, etag: string | undefined, full: boolean): Headers {
  const headers = new Headers({
    "content-type": "application/gzip",
    "content-disposition": 'attachment; filename="p5n-full.sql.gz"',
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-export-bytes": String(size),
  });
  if (etag) headers.set("etag", etag);
  if (full) headers.set("content-length", String(size));
  return headers;
}
