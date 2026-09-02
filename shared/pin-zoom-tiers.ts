/** Zoom tiers — server grid bubbles → bbox pins → (future) chunk detail. */

/** Pre-aggregated geohash4 counts from pin_grid (tiny payload). */
export const GRID_MAX_ZOOM = 8;

/** Native max zoom in the PMTiles archive (NOT MapLibre view zoom). Source maxzoom must match
 *  so MapLibre overzooms the highest native tiles instead of requesting missing z levels. */
export const PMTILES_ARCHIVE_MAX_ZOOM = 14;

/** Start prefetching detail tiles when user zooms past this level. */
export const PMTILES_PREFETCH_MIN_ZOOM = 5;

/** Heatmap fully faded out by this zoom (pins take over below). */
export const PMTILES_HEATMAP_END_ZOOM = 9.5;

/** Above this view zoom, PMTiles MVT features stop rendering (tile feature maxzoom 9). */
export const PMTILES_DELTA_MIN_ZOOM = 10;

/** Start syncing viewport pins while vector layers are still visible (before z10 cliff). */
export const PMTILES_CACHE_MIN_ZOOM = 9;

/** Individual pin circles begin appearing (overlap with fading heatmap). */
export const PMTILES_PINS_START_ZOOM = 6.5;

/** No minimum zoom — grid/bbox always eligible. */
export const PIN_FETCH_MIN_ZOOM = 0;

/** Max pins requested per bbox fetch (scales with zoom on client). */
export function bboxPinLimit(zoom: number): number {
  if (zoom < 8) return 800;
  if (zoom < 10) return 1500;
  if (zoom < 12) return 2200;
  return 2500;
}
