/**
 * Generic source for daily snapshots the backend publishes to R2
 * (backend/internal/overlays): overlays/<source>/manifest.json plus one JSON
 * array per zoom-8 tile at overlays/<source>/8/<x>/<y>.json.
 */
import { latToTileY, lngToTileX, inBbox, type Bbox, type OverlayFeature } from "../../../shared/overlays";
import type { Env } from "../../types";
import type { OverlaySource } from "../engine";

type Manifest = { source: string; built_at: string; count: number; chunk_zoom: number; chunks: string[] };

const MANIFEST_TTL_MS = 30 * 60 * 1000;
const MAX_CHUNKS_IN_MEMORY = 8;

type SnapshotState = {
  manifest: { value: Manifest; chunks: Set<string>; at: number } | null;
  chunks: Map<string, OverlayFeature[]>;
};

/** Per-isolate memory: one R2 read serves many tiles. Exported for tests. */
export const snapshotMemory = new Map<string, SnapshotState>();

function state(id: string): SnapshotState {
  let s = snapshotMemory.get(id);
  if (!s) {
    s = { manifest: null, chunks: new Map() };
    snapshotMemory.set(id, s);
  }
  return s;
}

async function readManifest(id: string, env: Env, now: number): Promise<{ value: Manifest; chunks: Set<string> }> {
  const s = state(id);
  if (s.manifest && now - s.manifest.at < MANIFEST_TTL_MS) return s.manifest;
  if (!env.TILES) throw new Error("TILES bucket is not bound");
  const obj = await env.TILES.get(`overlays/${id}/manifest.json`);
  if (!obj) throw new Error(`${id}: snapshot not published yet`);
  const value = (await obj.json()) as Manifest;
  if (s.manifest?.value.built_at !== value.built_at) s.chunks.clear();
  s.manifest = { value, chunks: new Set(value.chunks), at: now };
  return s.manifest;
}

async function readChunk(id: string, zoom: number, key: string, env: Env): Promise<OverlayFeature[]> {
  const s = state(id);
  const cached = s.chunks.get(key);
  if (cached) {
    s.chunks.delete(key);
    s.chunks.set(key, cached);
    return cached;
  }
  const obj = await env.TILES!.get(`overlays/${id}/${zoom}/${key}.json`);
  const raw = obj ? ((await obj.json()) as Array<Omit<OverlayFeature, "url" | "updated" | "country"> & Partial<OverlayFeature>>) : [];
  const features = raw.map((f) => ({ ...f, url: f.url ?? null, updated: f.updated ?? null, country: f.country ?? null, props: f.props ?? {} }));
  s.chunks.set(key, features);
  while (s.chunks.size > MAX_CHUNKS_IN_MEMORY) s.chunks.delete(s.chunks.keys().next().value!);
  return features;
}

export function snapshotSource(id: string, opts: { authoritativeFor?: string[] } = {}): OverlaySource {
  return {
    id,
    authoritativeFor: opts.authoritativeFor,
    async fetch(bbox: Bbox, env: Env) {
      const { value: m, chunks } = await readManifest(id, env, Date.now());
      const z = m.chunk_zoom;
      const keys: string[] = [];
      const x0 = lngToTileX(bbox.west, z);
      const x1 = lngToTileX(bbox.east, z);
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
        for (let y = latToTileY(bbox.north, z); y <= latToTileY(bbox.south, z); y++) {
          const key = `${x}/${y}`;
          if (chunks.has(key)) keys.push(key);
        }
      }
      const lists = await Promise.all(keys.map((k) => readChunk(id, z, k, env)));
      return { features: lists.flat().filter((f) => inBbox(f.lat, f.lng, bbox)) };
    },
  };
}
