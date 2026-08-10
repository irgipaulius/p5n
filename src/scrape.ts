import type { Env } from "./types";
import {
  crawlWorkRemaining,
  emit,
  enqueueJob,
  ensurePinGrid,
  getState,
  placesCount,
  queueNextDiscoveryCells,
  reclaimStaleLeases,
  startWorldGapPass,
  writeDb,
} from "./db";
import { estimateSweepTotal, STEP_KM_INITIAL, SWEEP_R_MAX_KM } from "./discovery-grid";
import { kickCrawlChain } from "./crawl";

const GAP_QUEUE_BATCH = 12;

export type EnsureResult = {
  ok: boolean;
  reason?: string;
  pass_id: number;
  cells: number;
  resumed: boolean;
  kicked: boolean;
};

/**
 * Always-on scrape: resume the adaptive world sweep from D1 crawler_state.
 * Ignores pause flags (storage handbrake still stops writes). Safe to call from cron / boot.
 */
export async function ensureScraping(env: Env, ctx?: ExecutionContext): Promise<EnsureResult> {
  const db = writeDb(env);
  await reclaimStaleLeases(db);
  // Heal map fallback if a failed bake wiped pin_grid.
  await ensurePinGrid(db).catch(() => 0);

  let state = await getState(db);
  if (state.storage_handbrake) {
    return {
      ok: false,
      reason: "storage_handbrake",
      pass_id: state.pass_id || 0,
      cells: 0,
      resumed: false,
      kicked: false,
    };
  }

  // Pause is obsolete — clear any leftover flags so cron keeps moving.
  if (state.paused || state.continuous_paused) {
    await db
      .prepare(
        `UPDATE crawler_state SET paused = 0, continuous_paused = 0, updated_at = ? WHERE id = 1`,
      )
      .bind(new Date().toISOString())
      .run();
    state = await getState(db);
  }

  const cellCount = estimateSweepTotal(state.sweep_step_km || STEP_KM_INITIAL);
  let passId = state.pass_id || 0;
  let resumed = false;

  const sweepDone =
    state.pass_mode === "world_gap" && (state.sweep_r_km ?? 0) >= SWEEP_R_MAX_KM;

  if (!passId || state.pass_mode !== "world_gap" || sweepDone) {
    // No active sweep (or finished a full-world lap) → new pass. Cursor lives in D1.
    const started = await startWorldGapPass(db);
    passId = started.passId;
    await emit(
      db,
      sweepDone
        ? `World sweep lap complete — starting pass #${passId} from Germany`
        : `Adaptive world sweep armed — pass #${passId}, origin Germany (DB cursor)`,
      "info",
      { pass_id: passId, gap_total: cellCount, adaptive: true },
    );
  } else {
    resumed = true;
  }

  await queueNextDiscoveryCells(db, GAP_QUEUE_BATCH);

  let kicked = false;
  if (ctx && (await crawlWorkRemaining(db))) {
    kickCrawlChain(env, ctx);
    kicked = true;
  }

  return { ok: true, pass_id: passId, cells: cellCount, resumed, kicked };
}

/** @deprecated use ensureScraping — kept for old /api/scrape/start callers */
export async function startScrape(env: Env, ctx?: ExecutionContext): Promise<EnsureResult> {
  return ensureScraping(env, ctx);
}

/** @deprecated pause is disabled — scraper is always on */
export async function pauseScrape(_env: Env): Promise<{ paused: boolean }> {
  return { paused: false };
}

/** @deprecated use ensureScraping */
export async function resumeScrape(env: Env, ctx?: ExecutionContext): Promise<EnsureResult> {
  return ensureScraping(env, ctx);
}

/** @deprecated spiral seed when no pass — ensureScraping covers this */
export async function seedFilterJob(db: D1Database, env: Env): Promise<string | null> {
  const state = await getState(db);
  if (state.storage_handbrake) return null;
  if (state.pass_id && state.pass_mode) {
    await queueNextDiscoveryCells(db, 1);
    return null;
  }

  const known = await placesCount(db);
  if (known >= state.max_places) return null;

  const pending = await db
    .prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('pending','running')")
    .first<{ n: number }>();
  if ((pending?.n ?? 0) > 0) return null;

  const baseLat = Number(env.DEFAULT_LAT || 41.688908);
  const baseLng = Number(env.DEFAULT_LNG || 19.641004);
  const ring = Math.floor(Math.sqrt(known + 1));
  const angle = (known + 1) * 0.85;
  const lat = baseLat + Math.sin(angle) * ring * 0.06;
  const lng = baseLng + Math.cos(angle) * ring * 0.06;

  const id = `filter:${lat.toFixed(4)}:${lng.toFixed(4)}:${Date.now()}`;
  await enqueueJob(db, "filter_cell", { lat, lng, mode: "new_only", role: "spiral" }, id);
  return id;
}
