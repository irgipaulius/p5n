import { clearStaleTileBake, emit, getState, nowIso, rebuildPinGrid, updateTileManifest, writeDb } from "./db";
import { buildPmtilesBytes, boundsFromGrid, ensurePmtilesBounds, storePmtiles, type BakeProgress } from "./pmtiles-bake";
import type { Env } from "./types";

/**
 * Bake must finish within this window or we mark it stale.
 * Keep well above real bake time so cron doesn't kill a live bake and restart a storm.
 */
const STALE_BAKE_MS = 12 * 60 * 1000;
/** Min time between auto-bake *attempts* (success or fail). */
const AUTO_BAKE_COOLDOWN_MS = 45 * 60 * 1000;
/** Auto-rebuild when this many new pins landed since last successful bake. */
const AUTO_BAKE_NEW_PINS = 1000;
/** Or at least this often when there is any growth (and cooldown elapsed). */
const AUTO_BAKE_INTERVAL_MS = 60 * 60 * 1000;

export interface TileBakeStatus {
  bake_status: string;
  bake_progress: number;
  bake_total: number;
  bake_error: string | null;
  bake_started_at: string | null;
  bake_phase?: string | null;
  version: number;
  place_count: number;
  built_at: string | null;
  bytes: number;
  r2_key: string | null;
  grid_cells: number;
  tile_count: number;
}

export async function clearStaleBake(db: D1Database): Promise<boolean> {
  return clearStaleTileBake(db, STALE_BAKE_MS);
}

export async function getTileBakeStatus(env: Env): Promise<TileBakeStatus | null> {
  const db = writeDb(env);
  await clearStaleBake(db);
  return db
    .prepare(
      `SELECT bake_status, bake_progress, bake_total, bake_error, bake_started_at, bake_phase,
              version, place_count, built_at, bytes, r2_key, grid_cells, tile_count
       FROM tile_manifest WHERE id = 1`,
    )
    .first<TileBakeStatus>();
}

/**
 * Atomically claim the bake slot. Only one caller wins — stops the retry storm.
 */
export async function startTileBake(_env: Env): Promise<{ ok: boolean; error?: string }> {
  const db = writeDb(_env);
  await clearStaleBake(db);

  const t = nowIso();
  const res = await db
    .prepare(
      `UPDATE tile_manifest
       SET bake_status = 'running', bake_progress = 0, bake_total = 100,
           bake_error = NULL, bake_started_at = ?, bake_phase = 'grid'
       WHERE id = 1 AND bake_status != 'running'`,
    )
    .bind(t)
    .run();

  if ((res.meta.changes ?? 0) < 1) {
    return { ok: false, error: "bake already running" };
  }
  return { ok: true };
}

/**
 * Cron-only: at most one bake, with a long cooldown after any attempt.
 * Do NOT call from every fetch — that stampeded D1.
 */
export async function maybeAutoBake(env: Env, ctx: ExecutionContext): Promise<{ started: boolean; reason?: string }> {
  const db = writeDb(env);
  await clearStaleBake(db);

  const status = await db
    .prepare(
      `SELECT bake_status, place_count, built_at, bake_started_at, version FROM tile_manifest WHERE id = 1`,
    )
    .first<{
      bake_status: string;
      place_count: number;
      built_at: string | null;
      bake_started_at: string | null;
      version: number;
    }>();

  if (status?.bake_status === "running") {
    return { started: false, reason: "already_running" };
  }

  const state = await getState(db);
  if (state.storage_handbrake) {
    return { started: false, reason: "handbrake" };
  }

  const places = state.places_crawled || 0;
  const bakedCount = status?.place_count ?? 0;
  const builtAt = status?.built_at ? Date.parse(status.built_at) : 0;
  const lastAttempt = status?.bake_started_at ? Date.parse(status.bake_started_at) : 0;
  const ageMs = builtAt > 0 ? Date.now() - builtAt : Number.POSITIVE_INFINITY;
  const sinceAttempt = lastAttempt > 0 ? Date.now() - lastAttempt : Number.POSITIVE_INFINITY;
  const newPins = places - bakedCount;

  // Hard cooldown from last attempt (running→error or success) — prevents stampede.
  if (sinceAttempt < AUTO_BAKE_COOLDOWN_MS) {
    return { started: false, reason: "cooldown" };
  }

  const neverBaked = !status?.version;
  const pinThreshold = newPins >= AUTO_BAKE_NEW_PINS;
  const hourlyGrowth = ageMs >= AUTO_BAKE_INTERVAL_MS && newPins > 0;
  const retryAfterFail = status?.bake_status === "error" && newPins > 0;

  if (!neverBaked && !pinThreshold && !hourlyGrowth && !retryAfterFail) {
    return { started: false, reason: "fresh" };
  }

  const start = await startTileBake(env);
  if (!start.ok) return { started: false, reason: start.error };

  const why = neverBaked
    ? "initial"
    : pinThreshold
      ? `+${newPins} pins`
      : retryAfterFail
        ? "retry after error"
        : `hourly (+${newPins})`;
  await emit(db, `tile bake auto-started (${why})`, "info", { places, bakedCount, newPins });
  ctx.waitUntil(runTileBake(env));
  return { started: true, reason: why };
}

/** Legacy chunk manifest — kept for optional regional metadata. */
export async function listTileChunks(
  env: Env,
  ids: string[],
  request: Request,
): Promise<
  Array<{ chunk_id: string; version: number; place_count: number; bytes: number; url: string; format: string }>
> {
  if (ids.length === 0) return [];
  const db = writeDb(env);
  const placeholders = ids.map(() => "?").join(",");
  const rows = await db
    .prepare(`SELECT chunk_id, version, place_count, bytes, r2_key FROM tile_chunks WHERE chunk_id IN (${placeholders})`)
    .bind(...ids)
    .all<{ chunk_id: string; version: number; place_count: number; bytes: number; r2_key: string }>();

  const base = env.TILES_PUBLIC_URL || new URL(request.url).origin;
  return (rows.results ?? []).map((r) => ({
    chunk_id: r.chunk_id,
    version: r.version,
    place_count: r.place_count,
    bytes: r.bytes,
    url: `${base}/api/pins/bbox?west=-180&south=-90&east=180&north=90&limit=1`,
    format: "deprecated",
  }));
}

async function setBakeProgress(db: D1Database, progress: BakeProgress): Promise<void> {
  let pct = 0;
  if (progress.total > 0) {
    pct = Math.min(99, Math.round((progress.done / progress.total) * 100));
  }
  const phaseOffset =
    progress.phase === "grid" ? 0 : progress.phase === "export" ? 15 : progress.phase === "tile" ? 45 : 90;
  const phaseWeight =
    progress.phase === "grid" ? 15 : progress.phase === "export" ? 30 : progress.phase === "tile" ? 45 : 10;
  const overall = Math.min(99, phaseOffset + Math.round((pct / 100) * phaseWeight));

  await db
    .prepare(`UPDATE tile_manifest SET bake_progress = ?, bake_phase = ? WHERE id = 1`)
    .bind(overall, progress.phase)
    .run();
}

/**
 * Dashboard / auto bake: pin_grid → PMTiles MVT heatmap → R2 (or D1 blob locally).
 */
export async function runTileBake(env: Env): Promise<void> {
  const db = writeDb(env);
  try {
    const total =
      (await db.prepare("SELECT COUNT(*) AS n FROM places WHERE lat IS NOT NULL").first<{ n: number }>())?.n ?? 0;
    await db.prepare("UPDATE tile_manifest SET bake_total = ? WHERE id = 1").bind(Math.max(total, 1)).run();
    await emit(db, `tile bake: building PMTiles heatmap for ${total.toLocaleString()} places…`);

    await setBakeProgress(db, { phase: "grid", done: 0, total: 1 });
    // Prefer existing pin_grid when present — full rebuild hammers D1 under load.
    const existing =
      (await db.prepare("SELECT COUNT(*) AS n FROM pin_grid").first<{ n: number }>())?.n ?? 0;
    let gridCells = existing;
    if (existing < 100) {
      gridCells = await rebuildPinGrid(db);
    } else {
      // Cheap refresh: rebuild still needed for accuracy, but skip if D1 is hot — use cached grid.
      try {
        gridCells = await rebuildPinGrid(db);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/overload|too long|429/i.test(msg)) throw err;
        await emit(db, `tile bake: pin_grid rebuild skipped (D1 busy), using ${existing} cached cells`, "info");
        gridCells = existing;
      }
    }
    await setBakeProgress(db, { phase: "grid", done: 1, total: 1 });

    if (gridCells === 0) {
      throw new Error("no places with coordinates to bake");
    }

    const { bytes, placeCount, tileCount, gridRows } = await buildPmtilesBytes(db, (p) => setBakeProgress(db, p));

    const version = Date.now();
    const r2Key = `pins-v${version}.pmtiles`;

    await setBakeProgress(db, { phase: "upload", done: 0, total: 1 });
    await emit(db, `tile bake: uploading ${(bytes.byteLength / 1024 / 1024).toFixed(2)} MB PMTiles (${tileCount} tiles)…`);
    const finalBytes = ensurePmtilesBounds(bytes, boundsFromGrid(gridRows));
    await storePmtiles(env, db, r2Key, finalBytes);
    await setBakeProgress(db, { phase: "upload", done: 1, total: 1 });

    await updateTileManifest(db, version, placeCount, r2Key, bytes.byteLength, gridCells, tileCount);
    await db
      .prepare(
        `UPDATE tile_manifest SET bake_status = 'idle', bake_progress = 100, bake_phase = NULL, bake_error = NULL WHERE id = 1`,
      )
      .run();

    const store = env.TILES ? "R2" : "D1";
    await emit(
      db,
      `tile bake done — ${placeCount.toLocaleString()} pins → PMTiles (${tileCount} tiles, ${(bytes.byteLength / 1024 / 1024).toFixed(2)} MB on ${store}). Map uses MVT heatmap.`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db
      .prepare(`UPDATE tile_manifest SET bake_status = 'error', bake_error = ?, bake_phase = NULL WHERE id = 1`)
      .bind(msg)
      .run();
    await emit(db, `tile bake failed: ${msg}`, "error");
  }
}

export async function readTileBlob(env: Env, key: string): Promise<{ data: ArrayBuffer; bytes: number } | null> {
  const { readStoredPmtiles } = await import("./pmtiles-bake");
  const db = writeDb(env);
  const data = await readStoredPmtiles(env, db, key);
  if (!data) return null;
  return { data, bytes: data.byteLength };
}
