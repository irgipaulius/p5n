import type maplibregl from "maplibre-gl";
import type { P5nConfig, PinFeature } from "./types";
import { fetchPlaceDetail } from "./detail/place-detail";
import { scheduleViewportEnrich } from "./enrich/viewport-enrich";
import { resolveInitialView, type InitialView, type InitialViewOptions } from "./geo/initial-view";
import {
  addBboxPinLayers,
  addGridPinLayers,
  addPinLayers,
  bboxPinLayerIds,
  gridPinLayerIds,
  removeGeoJsonPinLayers,
  setLayerVisibility,
  setScrapePinFeature,
  setSelectedPinFeature,
  setTypeFilter,
  vectorPinLayerIds,
} from "./layers/pins";
import { registerPinInteractions } from "./pin-interactions";
import {
  expandedBbox,
  MAX_PINS_IN_VIEW,
  pinInBbox,
  syncViewportPins,
  shouldFetchPins,
  shouldUseGrid,
} from "./pins/viewport-pins";
import { PinSessionCache } from "./pins/pin-cache";
import { GridPinLoader } from "./pins/grid-loader";
import { registerPinIcons } from "./icons/pin-icons";
import { installPmtilesZoomPrefetch } from "./pmtiles-prefetch";
import {
  addDeltaGeoJsonSource,
  addPinsVectorSource,
  createMap,
  fetchTileManifest,
  pinsPmtilesUrl,
  registerPmtilesProtocol,
} from "./map-core";
import { PMTILES_ARCHIVE_MAX_ZOOM, PMTILES_CACHE_MIN_ZOOM, PMTILES_DELTA_MIN_ZOOM } from "./pins/zoom-policy";
import { downloadPinsPmtiles, getOfflineTilesUrl, hasOfflineTiles, loadOfflineManifest, saveOfflineManifest, clearOfflineTiles } from "./offline/opfs";
import { streamSearch } from "./search/streaming-search";
import { applyBasemap } from "./theme/basemap";
import type { MapThemeId } from "./theme/themes";

export class P5nMap {
  readonly map: maplibregl.Map;
  readonly config: P5nConfig;
  private pinsSourceId = "pins-baked";
  private deltaSourceId = "pins-delta";
  private gridSourceId = "pins-grid";
  private deltaFeatures: GeoJSON.Feature[] = [];
  private styleReady = false;
  private layerAttach?: () => void;
  theme: MapThemeId;

  private layersReady: Promise<void>;
  private resolveLayersReady!: () => void;

  constructor(container: HTMLElement, config: P5nConfig) {
    this.config = config;
    this.theme = config.theme ?? "dark";
    this.layersReady = new Promise((resolve) => {
      this.resolveLayersReady = resolve;
    });
    registerPmtilesProtocol();
    this.map = createMap(container, config);
    this.gridLoader = new GridPinLoader(this.map, config.apiBase, this.gridSourceId);
    this.map.on("load", () => {
      this.styleReady = true;
      if (this.manifestReady) void this.finishAttach();
    });
  }

  private finishAttach(): Promise<void> {
    return this.attachSources().then(async () => {
      this.resolveLayersReady();
      if (!shouldUseGrid(this.map) && !this.filterMode) {
        await this.loadViewportPins();
      }
    });
  }

  private filteredSourceId = "pins-filtered";
  private filterMode = false;
  private activeTypeFilter: number[] | null = null;
  private selectedPin: { id: string; lat: number; lng: number; t: number } | null = null;
  private scrapePosition: { lat: number; lng: number } | null = null;

  private filteredFeatures: GeoJSON.Feature[] = [];
  private pinCache = new PinSessionCache();
  private gridLoader!: GridPinLoader;
  private gridAvailable = false;
  private useBakedTiles = false;
  private deltaFeatureCount = -1;
  private manifestReady = false;
  private deltaClustered = false;
  private pmtilesPrefetchCleanup: (() => void) | null = null;
  private pmtilesArchiveMaxZoom = PMTILES_ARCHIVE_MAX_ZOOM;
  private pmtilesSyncing = false;
  private pmtilesMoveHooked = false;

  private pmtilesActive(): boolean {
    return this.useBakedTiles && pinsPmtilesUrl(this.config) != null;
  }

  /** Fetch pins for z10+ from Worker (MVT features max out at z9 in tiles). */
  private async fetchDeltaPins(): Promise<PinFeature[]> {
    const bbox = expandedBbox(this.map);
    const q = new URLSearchParams({
      west: String(bbox.west),
      south: String(bbox.south),
      east: String(bbox.east),
      north: String(bbox.north),
      limit: String(MAX_PINS_IN_VIEW),
    });
    const resp = await fetch(`${this.config.apiBase}/api/tiles/viewport-pins?${q}`);
    if (!resp.ok) return [];
    const data = (await resp.json()) as { pins?: PinFeature[] };
    return data.pins ?? [];
  }

  private async syncPmtilesToDelta(): Promise<void> {
    if (!this.pmtilesActive() || this.filterMode || this.pmtilesSyncing) return;

    this.ensureDeltaOverlay();

    const viewZoom = this.map.getZoom();
    if (viewZoom < PMTILES_DELTA_MIN_ZOOM) {
      this.setDeltaPins([]);
      this.applyVisibilityState();
      return;
    }

    this.pmtilesSyncing = true;
    try {
      this.setDeltaPins(await this.fetchDeltaPins());
      this.applyVisibilityState();
    } finally {
      this.pmtilesSyncing = false;
    }
  }

  private async attachSources(): Promise<void> {
    await registerPinIcons(this.map);
    const url = pinsPmtilesUrl(this.config);
    if (url) {
      const existing = this.map.getSource(this.pinsSourceId) as { maxzoom?: number } | undefined;
      if (existing && existing.maxzoom !== this.pmtilesArchiveMaxZoom) {
        for (const id of vectorPinLayerIds(this.pinsSourceId)) {
          if (this.map.getLayer(id)) this.map.removeLayer(id);
        }
        this.map.removeSource(this.pinsSourceId);
        this.pmtilesPrefetchCleanup?.();
        this.pmtilesPrefetchCleanup = null;
      }
      if (!this.map.getSource(this.pinsSourceId)) {
        addPinsVectorSource(this.map, this.pinsSourceId, url, this.pmtilesArchiveMaxZoom);
      }
      addPinLayers(this.map, this.pinsSourceId, { heatmapOnly: false });
      if (!this.pmtilesPrefetchCleanup) {
        this.pmtilesPrefetchCleanup = installPmtilesZoomPrefetch(
          this.map,
          this.pinsSourceId,
          this.pmtilesArchiveMaxZoom,
        );
      }
    }
    addDeltaGeoJsonSource(this.map, this.deltaSourceId, false);
    addBboxPinLayers(this.map, this.deltaSourceId);
    this.deltaClustered = false;
    this.ensureFilteredLayer();
    this.raiseBboxLayers();
    if (!this.pmtilesActive()) {
      this.ensureGridLayer();
    }
    setSelectedPinFeature(this.map, this.selectedPin);
    setScrapePinFeature(this.map, this.scrapePosition);
    this.applyVisibilityState();
    if (!this.pmtilesMoveHooked) {
      this.onMoveEndLoadPins();
    }
    this.layerAttach = () => {
      void this.attachSources();
    };
  }

  /** PMTiles heatmap when zoomed out; compact bbox pins when zoomed in. Never client-cluster. */
  private ensureDeltaOverlay(): void {
    const setup = (): void => {
      const wantCluster = false;
      if (this.map.getSource(this.deltaSourceId) && this.deltaClustered && !wantCluster) {
        removeGeoJsonPinLayers(this.map, this.deltaSourceId);
        this.map.removeSource(this.deltaSourceId);
        this.deltaFeatureCount = -1;
      }

      addDeltaGeoJsonSource(this.map, this.deltaSourceId, wantCluster);
      addBboxPinLayers(this.map, this.deltaSourceId);
      this.deltaClustered = wantCluster;
      this.ensureFilteredLayer();
      this.raiseBboxLayers();
    };

    if (this.map.isStyleLoaded() || this.map.loaded()) {
      setup();
      return;
    }
    this.map.once("load", setup);
  }

  /** Wait until pin sources/layers are on the map. */
  whenReady(): Promise<void> {
    return this.layersReady;
  }

  /** Keep viewport pin markers above PMTiles heatmap. */
  private raiseBboxLayers(): void {
    for (const id of bboxPinLayerIds(this.deltaSourceId)) {
      if (this.map.getLayer(id)) {
        try {
          this.map.moveLayer(id);
        } catch {
          /* already on top */
        }
      }
    }
  }

  private ensureFilteredLayer(): void {
    if (!this.map.getSource(this.filteredSourceId)) {
      this.map.addSource(this.filteredSourceId, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        promoteId: "id",
      });
      addBboxPinLayers(this.map, this.filteredSourceId);
    }
  }

  private ensureGridLayer(): void {
    if (!this.map.getSource(this.gridSourceId)) {
      this.map.addSource(this.gridSourceId, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      addGridPinLayers(this.map, this.gridSourceId);
    }
  }

  private applyVisibilityState(): void {
    const usePmtiles = this.pmtilesActive();
    const zoomedIn = !shouldUseGrid(this.map);
    const useGrid =
      !usePmtiles && shouldUseGrid(this.map) && (this.gridAvailable || this.gridLoader.isReady());
    const showDelta =
      !this.filterMode &&
      (usePmtiles ? zoomedIn : this.deltaFeatures.length > 0 || !useGrid);

    if (usePmtiles) {
      const useDelta = !this.filterMode && this.map.getZoom() >= PMTILES_DELTA_MIN_ZOOM;
      setLayerVisibility(this.map, vectorPinLayerIds(this.pinsSourceId), !this.filterMode && !useDelta);
      setLayerVisibility(this.map, bboxPinLayerIds(this.deltaSourceId), useDelta);
    } else {
      setLayerVisibility(this.map, vectorPinLayerIds(this.pinsSourceId), !this.filterMode);
      setLayerVisibility(this.map, bboxPinLayerIds(this.deltaSourceId), showDelta);
    }
    setLayerVisibility(this.map, gridPinLayerIds(this.gridSourceId), !this.filterMode && useGrid);
    setLayerVisibility(this.map, bboxPinLayerIds(this.filteredSourceId), this.filterMode);

    if (this.activeTypeFilter && !this.filterMode) {
      this.filterTypes(this.activeTypeFilter);
    } else if (this.activeTypeFilter && this.filterMode) {
      setTypeFilter(this.map, this.activeTypeFilter, bboxPinLayerIds(this.filteredSourceId));
    }
  }

  private flushDeltaPins(): void {
    if (!this.map.getSource(this.deltaSourceId)) {
      this.ensureDeltaOverlay();
    }
    const src = this.map.getSource(this.deltaSourceId) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const n = this.deltaFeatures.length;
    if (n === this.deltaFeatureCount) return;
    this.deltaFeatureCount = n;
    src.setData({ type: "FeatureCollection", features: this.deltaFeatures });
    this.applyVisibilityState();
  }

  async loadViewportPins(): Promise<number> {
    if (this.pmtilesActive()) {
      if (this.map.getZoom() >= PMTILES_CACHE_MIN_ZOOM) {
        await this.syncPmtilesToDelta();
      } else {
        this.setDeltaPins([]);
        this.applyVisibilityState();
      }
      return 0;
    }

    if (!this.map.getLayer(`${this.deltaSourceId}-circles`)) {
      this.ensureDeltaOverlay();
    }

    if (!this.pmtilesActive() && shouldUseGrid(this.map)) {
      this.applyVisibilityState();
      const n = await this.gridLoader.sync();
      this.gridAvailable = this.gridAvailable || this.gridLoader.isReady();
      if (this.gridLoader.isReady()) {
        this.setDeltaPins([]);
        this.applyVisibilityState();
        return n;
      }
    }

    this.applyVisibilityState();
    const refresh = () => this.setDeltaPins(this.pinCache.pinsInBbox(expandedBbox(this.map)));
    const { visible } = await syncViewportPins(this.config.apiBase, this.map, this.pinCache, refresh);
    refresh();
    this.applyVisibilityState();
    this.raiseBboxLayers();
    this.scheduleEnrichForViewport();
    return visible;
  }

  private scheduleEnrichForViewport(): void {
    if (this.filterMode || shouldUseGrid(this.map) || this.pmtilesActive()) return;
    const ids = this.deltaFeatures
      .slice(0, 500)
      .map((f) => String(f.properties?.id ?? f.id ?? ""))
      .filter(Boolean);
    scheduleViewportEnrich(this.map, this.config.apiBase, this.deltaSourceId, ids);
  }

  setDeltaPins(pins: PinFeature[]): void {
    this.deltaFeatures = pins.slice(0, MAX_PINS_IN_VIEW).map((p) => this.pinFeature(p));
    this.flushDeltaPins();
  }

  /** IP geolocation first, then browser location prompt; centers the map. */
  async resolveInitialView(opts?: InitialViewOptions): Promise<InitialView> {
    return resolveInitialView(this.map, this.config.apiBase, opts);
  }

  isPinInView(pin: { lat: number; lng: number }): boolean {
    const b = this.map.getBounds();
    return pinInBbox(pin, {
      west: b.getWest(),
      south: b.getSouth(),
      east: b.getEast(),
      north: b.getNorth(),
    });
  }

  selectPin(pin: { id: string; lat: number; lng: number; t: number } | null): void {
    this.selectedPin = pin;
    setSelectedPinFeature(this.map, pin);
  }

  getSelectedPinId(): string | null {
    return this.selectedPin?.id ?? null;
  }

  onMoveEndLoadPins(): void {
    if (this.pmtilesMoveHooked) return;
    this.pmtilesMoveHooked = true;
    let moveTimer: ReturnType<typeof setTimeout> | null = null;
    let pmtilesSyncTimer: ReturnType<typeof setTimeout> | null = null;

    this.map.on("zoom", () => {
      if (this.pmtilesSyncing) return;
      if (this.pmtilesActive() && this.map.getZoom() >= PMTILES_CACHE_MIN_ZOOM) {
        if (pmtilesSyncTimer) return;
        pmtilesSyncTimer = setTimeout(() => {
          pmtilesSyncTimer = null;
          void this.syncPmtilesToDelta();
        }, 40);
      }
    });

    this.map.on("move", () => {
      if (this.pmtilesActive() || this.filterMode || !shouldUseGrid(this.map) || !this.gridAvailable) return;
      if (moveTimer) return;
      moveTimer = setTimeout(() => {
        moveTimer = null;
        this.gridLoader.repaint();
      }, 50);
    });

    const reload = () => {
      if (this.filterMode || this.pmtilesSyncing) return;
      void this.loadViewportPins();
    };

    this.map.on("moveend", reload);
    this.map.on("zoomend", reload);
  }

  addLivePinIfVisible(pin: { id: string; lat: number; lng: number; t: number; name?: string | null }): boolean {
    if (this.filterMode || !shouldFetchPins(this.map)) return false;
    if (!this.isPinInView(pin)) return false;
    this.pinCache.addPin(pin as PinFeature);
    this.addLivePin(pin);
    return true;
  }

  /** Pins held in this browser session (survives pan/zoom without refetch). */
  cachedPinCount(): number {
    return this.pinCache.size;
  }

  async initTilesFromManifest(): Promise<boolean> {
    let ok = false;
    try {
      const manifest = await fetchTileManifest(this.config.apiBase);
      this.gridAvailable = (manifest.grid_cells ?? 0) > 0;
      if (manifest.url) {
        this.config.offlineTilesPath = null;
        this.config.tilesUrl = manifest.url.startsWith("pmtiles://")
          ? manifest.url
          : `pmtiles://${manifest.url}`;
        this.pmtilesArchiveMaxZoom = manifest.max_zoom ?? PMTILES_ARCHIVE_MAX_ZOOM;
        this.useBakedTiles = true;
        ok = true;
      }
    } catch {
      /* no baked tiles yet */
    }
    this.manifestReady = true;
    if (this.styleReady) await this.finishAttach();
    return ok;
  }

  /** Reload grid/baked state after dashboard bake. */
  async reloadBakedTiles(): Promise<boolean> {
    try {
      this.gridLoader.clear();

      const manifest = await fetchTileManifest(this.config.apiBase);
      this.gridAvailable = (manifest.grid_cells ?? 0) > 0;

      if (manifest.url) {
        const url = manifest.url.startsWith("pmtiles://") ? manifest.url : `pmtiles://${manifest.url}`;
        this.pmtilesArchiveMaxZoom = manifest.max_zoom ?? PMTILES_ARCHIVE_MAX_ZOOM;
        if (this.config.tilesUrl !== url || !this.map.getSource(this.pinsSourceId)) {
          this.config.tilesUrl = url;
          this.useBakedTiles = true;
          for (const id of vectorPinLayerIds(this.pinsSourceId)) {
            if (this.map.getLayer(id)) this.map.removeLayer(id);
          }
          if (this.map.getSource(this.pinsSourceId)) this.map.removeSource(this.pinsSourceId);
          if (this.styleReady) await this.attachSources();
        }
      } else {
        this.config.tilesUrl = null;
        this.useBakedTiles = false;
      }

      await this.loadViewportPins();
      return this.useBakedTiles || this.pinCache.size > 0;
    } catch {
      return false;
    }
  }

  hasBakedTiles(): boolean {
    return this.useBakedTiles;
  }

  /** Geohash4 grid fallback when PMTiles manifest is absent. */
  hasGridFallback(): boolean {
    return this.gridAvailable;
  }

  async tryOfflineFirst(): Promise<boolean> {
    if (!(await hasOfflineTiles())) return false;
    try {
      const online = await fetchTileManifest(this.config.apiBase);
      const offline = await loadOfflineManifest();
      if (online.url && offline?.version && online.version > offline.version) {
        await clearOfflineTiles();
        return false;
      }
    } catch {
      /* offline-only mode when manifest unreachable */
    }
    const blobUrl = await getOfflineTilesUrl();
    if (!blobUrl) return false;
    this.config.offlineTilesPath = blobUrl;
    this.config.tilesUrl = null;
    this.useBakedTiles = true;
    return true;
  }

  /**
   * Switch the basemap. A new style wipes every source, layer and image p5n added, so once it is in they are put
   * back from state kept here: pins, filters, search results, the selected spot and the scraper cursor.
   */
  async setTheme(theme: MapThemeId): Promise<void> {
    if (theme === this.theme) return;
    this.theme = theme;
    if (!this.styleReady) {
      applyBasemap(this.map, theme); // the first "load" is still to come and attaches everything
      return;
    }
    const loaded = new Promise<void>((resolve) => this.map.once("style.load", () => resolve()));
    applyBasemap(this.map, theme);
    await loaded;
    if (this.theme !== theme) return; // a newer switch replaced this one while it loaded
    this.deltaFeatureCount = -1;
    this.deltaClustered = false;
    await this.attachSources();
    this.flushDeltaPins();
    this.flushFilteredPins();
    if (!this.pmtilesActive() && this.gridAvailable) this.gridLoader.repaint();
  }

  addLivePin(pin: { id: string; lat: number; lng: number; t: number; name?: string | null }): void {
    if (this.pmtilesActive() && shouldUseGrid(this.map)) return;
    const t = Number(pin.t) || 3;
    const idx = this.deltaFeatures.findIndex((f) => String(f.properties?.id) === pin.id);
    const feature: GeoJSON.Feature = {
      type: "Feature",
      id: pin.id,
      geometry: { type: "Point", coordinates: [pin.lng, pin.lat] },
      properties: { id: pin.id, t, name: pin.name ?? "" },
    };
    if (idx >= 0) this.deltaFeatures[idx] = feature;
    else this.deltaFeatures.push(feature);
    this.flushDeltaPins();
  }

  /** Orange cursor — last filter query position while scraping. */
  setScrapePosition(pos: { lat: number; lng: number } | null): void {
    this.scrapePosition = pos;
    setScrapePinFeature(this.map, pos);
  }

  connectLiveStream(
    onStats?: (stats: unknown) => void,
    onPin?: (pin: PinFeature) => void,
    onScrape?: (pos: { lat: number; lng: number } | null) => void,
  ): EventSource {
    const es = new EventSource(`${this.config.apiBase}/api/stream`);
    es.addEventListener("place", (ev) => {
      const pin = JSON.parse((ev as MessageEvent).data) as PinFeature;
      this.addLivePin(pin);
      onPin?.(pin);
    });
    es.addEventListener("scrape", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as { lat?: number; lng?: number } | null;
      const pos =
        data && typeof data.lat === "number" && typeof data.lng === "number"
          ? { lat: data.lat, lng: data.lng }
          : null;
      this.setScrapePosition(pos);
      onScrape?.(pos);
    });
    es.addEventListener("stats", (ev) => onStats?.(JSON.parse((ev as MessageEvent).data)));
    return es;
  }

  async search(opts: Parameters<typeof streamSearch>[1]): Promise<ReturnType<typeof streamSearch>> {
    return streamSearch(this.config.apiBase, opts);
  }

  async placeDetail(placeId: string): Promise<unknown> {
    return fetchPlaceDetail(this.config.apiBase, placeId);
  }

  async downloadOffline(onProgress?: (pct: number) => void): Promise<void> {
    const manifest = await fetchTileManifest(this.config.apiBase);
    if (!manifest.url) throw new Error("No baked tiles available yet");
    await downloadPinsPmtiles(manifest.url, onProgress);
    await saveOfflineManifest(manifest);
  }

  filterTypes(types: number[] | null): void {
    this.activeTypeFilter = types;
    const layers = this.filterMode
      ? bboxPinLayerIds(this.filteredSourceId)
      : bboxPinLayerIds(this.deltaSourceId);
    setTypeFilter(this.map, types, layers);
  }

  isFilterMode(): boolean {
    return this.filterMode;
  }

  private pinFeature(pin: PinFeature): GeoJSON.Feature {
    const t = Number(pin.t) || 3;
    return {
      type: "Feature",
      id: pin.id,
      geometry: { type: "Point", coordinates: [pin.lng, pin.lat] },
      properties: { id: pin.id, t, name: pin.name ?? "" },
    };
  }

  private flushFilteredPins(): void {
    const src = this.map.getSource(this.filteredSourceId) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    src.setData({ type: "FeatureCollection", features: [...this.filteredFeatures] });
  }

  /** Show only matching pins (search / feature filter). Hides the full set. */
  showFilteredPins(pins: PinFeature[]): void {
    this.filterMode = true;
    this.filteredFeatures = pins.map((p) => this.pinFeature(p));
    this.flushFilteredPins();
    this.applyVisibilityState();
    if (this.activeTypeFilter) {
      setTypeFilter(this.map, this.activeTypeFilter, bboxPinLayerIds(this.filteredSourceId));
    }
  }

  clearFilteredPins(): void {
    this.filterMode = false;
    this.filteredFeatures = [];
    this.flushFilteredPins();
    this.applyVisibilityState();
    void this.loadViewportPins();
  }

  onPinClick(handler: (pin: { id: string; lat: number; lng: number; t: number }) => void): void {
    registerPinInteractions(this.map, handler);
  }
}

export { installOverlayLayer, type OverlayController, type OverlayHint, type OverlayOptions } from "./overlays/install";
export {
  HIDDEN_EV_OPERATORS_KEY,
  loadHiddenOperators,
  loadNetworkMode,
  loadSelectedPlugs,
  saveSelectedPlugs,
  operatorChips,
  operatorIsFiltered,
  operatorIsHidden,
  operatorNetworkKey,
  saveHiddenOperators,
  saveNetworkMode,
  visibleOverlayFeatures,
  type NetworkMode,
  type OperatorChip,
} from "./overlays/operators";
export type { OverlayStyle } from "./overlays/style";
export { evChargerStyle } from "./layers/ev-chargers";
export { OVERLAY_LAYERS, type OverlayFeature } from "../../shared/overlays";
export { EV_DEFAULT_PLUGS, EV_PLUGS, featureHasPlugs, type EvPlugId } from "../../shared/ev-chargers";

export * from "./colors";
export {
  MAP_THEMES,
  MAP_THEME_KEY,
  MAP_THEME_LABELS,
  chromeFor,
  defaultTheme,
  isMapTheme,
  loadMapTheme,
  saveMapTheme,
  savedMapTheme,
  type MapThemeId,
} from "./theme/themes";
export { typeIconSvg, attrIcon, ATTR_ICONS } from "./icons/pin-icons";
export * from "./types";
export { streamSearch, fetchPlaceDetail, downloadPinsPmtiles, hasOfflineTiles };
