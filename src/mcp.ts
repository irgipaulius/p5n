/**
 * Stateless MCP server (Streamable HTTP, JSON responses) at /mcp.
 * Hand-rolled JSON-RPC instead of the SDK: this Worker also serves the map, and the SDK
 * would add ~650 KB to every cold start for five read-only tools.
 * Every request needs the P5N_MCP_TOKEN bearer token.
 */
import { TOOLS, type ToolContext } from "./mcp-tools";
import { ToolInputError } from "../shared/mcp-catalog";
import type { Env } from "./types";

export const MCP_PATH = "/mcp";
export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "p5n", title: "Park5Night spots", version: "1.0.0" };

export const INSTRUCTIONS =
  "Find places to park or sleep with a motorhome, campervan or car, and EV chargers near them. " +
  "Workflow: 1) geocode the place the user names (skip if you have coordinates). " +
  "2) search_spots with lat/lng + radius_km and filters (types, amenities, min_rating, keyword). " +
  "3) get_spot for the best few ids (ids accepts up to 10) to read descriptions, prices, height limits and reviews. " +
  "4) optionally find_ev_chargers at a spot's lat/lng. " +
  "Always give the user each spot's url (opens it on the map) and maps_url. Never invent spots or links.";

type JsonRpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version, www-authenticate",
  "access-control-max-age": "86400",
};

function reply(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body == null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body == null ? {} : { "content-type": "application/json" }),
      "cache-control": "no-store",
      ...CORS_HEADERS,
      ...extra,
    },
  });
}

function rpcError(id: JsonRpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/** Bearer header, or ?key= for clients that cannot send headers. */
export function presentedToken(request: Request): string {
  const auth = request.headers.get("authorization") ?? "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  return new URL(request.url).searchParams.get("key")?.trim() ?? "";
}

async function sha256(s: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

/** Constant-time token check over SHA-256 digests (equal length by construction). */
export async function tokenMatches(presented: string, expected: string | undefined): Promise<boolean> {
  if (!expected || !presented) return false;
  const [a, b] = await Promise.all([sha256(presented), sha256(expected)]);
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean };
  if (typeof subtle.timingSafeEqual === "function") return subtle.timingSafeEqual(a, b);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Links always use https except for local dev. */
export function publicOrigin(url: URL): string {
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return local ? url.origin : `https://${url.host}`;
}

export async function handleMcpRequest(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method === "OPTIONS") return reply(null, 204);

  if (!(await tokenMatches(presentedToken(request), env.P5N_MCP_TOKEN?.trim()))) {
    return reply({ error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="p5n-mcp"' });
  }
  // Stateless server: no server-initiated stream and no sessions to delete.
  if (request.method !== "POST") return reply({ error: "method not allowed" }, 405, { allow: "POST, OPTIONS" });

  const version = request.headers.get("mcp-protocol-version");
  if (version && !SUPPORTED_VERSIONS.includes(version)) {
    return reply(rpcError(null, -32600, `unsupported MCP-Protocol-Version ${version}`), 400);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply(rpcError(null, -32700, "parse error"), 400);
  }

  const url = new URL(request.url);
  const tc: ToolContext = {
    env,
    ctx,
    origin: publicOrigin(url),
    apiBase: env.COGS_API_URL || "https://p5n-api.invalid",
  };

  const messages = Array.isArray(body) ? body : [body];
  const results = (await Promise.all(messages.map((m) => handleMessage(m as JsonRpcRequest, tc)))).filter((r) => r != null);
  if (!results.length) return reply(null, 202);
  return reply(Array.isArray(body) ? results : results[0]);
}

export async function handleMessage(msg: JsonRpcRequest, tc: ToolContext): Promise<unknown | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    // Responses from the client (we never ask) and malformed input without an id need no reply.
    return msg && typeof msg === "object" && "id" in msg && !("result" in msg) && !("error" in msg)
      ? rpcError(msg.id, -32600, "invalid request")
      : null;
  }
  const isNotification = !("id" in msg) || msg.id === undefined;
  if (isNotification) return null;
  const id = msg.id;
  const params = (msg.params ?? {}) as Record<string, unknown>;

  switch (msg.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: TOOLS.map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
          })),
        },
      };
    case "tools/call": {
      const name = params.name;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return rpcError(id, -32602, `unknown tool ${String(name)}`);
      const args = params.arguments ?? {};
      if (typeof args !== "object" || Array.isArray(args)) return rpcError(id, -32602, "arguments must be an object");
      try {
        const out = await tool.run(args as Record<string, unknown>, tc);
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out) }] } };
      } catch (err) {
        const message = err instanceof ToolInputError ? err.message : err instanceof Error ? err.message : "tool failed";
        return { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: message }] } };
      }
    }
    case "resources/list":
      return { jsonrpc: "2.0", id, result: { resources: [] } };
    case "resources/templates/list":
      return { jsonrpc: "2.0", id, result: { resourceTemplates: [] } };
    case "prompts/list":
      return { jsonrpc: "2.0", id, result: { prompts: [] } };
    default:
      return rpcError(id, -32601, `method not found: ${msg.method}`);
  }
}
