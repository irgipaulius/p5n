import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import worker from "./index.ts";
import { ROBOTS_TXT, X_ROBOTS_TAG } from "./robots.ts";

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const assets = {
  async fetch(req: Request) {
    return new Response(`<html>${new URL(req.url).pathname}</html>`, { headers: { "content-type": "text/html" } });
  },
};
const env = { ASSETS: assets } as any;

async function get(path: string, method = "GET"): Promise<Response> {
  return worker.fetch(new Request(`https://example.test${path}`, { method }), env, ctx);
}

describe("noindex", () => {
  it("serves robots.txt that disallows everything", async () => {
    const res = await get("/robots.txt");
    assert.equal(res.status, 200);
    assert.equal(await res.text(), ROBOTS_TXT);
    assert.match(ROBOTS_TXT, /^User-agent: \*\nDisallow: \/\n$/);
    assert.equal(res.headers.get("x-robots-tag"), X_ROBOTS_TAG);
  });

  it("sets X-Robots-Tag on HTML, API, tile and MCP responses", async () => {
    for (const path of ["/", "/12345", "/api/nope", "/tiles/x.pmtiles", "/mcp", "/assets/app.js"]) {
      const res = await get(path);
      assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow, noarchive, nosnippet", path);
    }
  });

  it("sets the header on static assets too, which Cloudflare serves without running the Worker", () => {
    const headers = readFileSync(new URL("../app/public/_headers", import.meta.url), "utf8");
    assert.match(headers, /^\/\*\n  X-Robots-Tag: noindex, nofollow, noarchive, nosnippet\n/);
  });

  it("marks the HTML page noindex and has no social preview or sitemap tags", () => {
    const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
    assert.match(html, /<meta name="robots" content="noindex,nofollow"/);
    assert.doesNotMatch(html, /og:|twitter:|sitemap/i);
  });
});
