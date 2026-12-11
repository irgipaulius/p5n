import {
  OVERLAY_LAYERS,
  P5nMap,
  TYPE_LABELS,
  attrIcon,
  EV_DEFAULT_PLUGS,
  EV_PLUGS,
  evChargerStyle,
  featureHasPlugs,
  chromeFor,
  defaultTheme,
  installOverlayLayer,
  loadHiddenOperators,
  loadNetworkMode,
  loadMapTheme,
  loadSelectedPlugs,
  operatorChips,
  operatorIsFiltered,
  operatorIsHidden,
  saveHiddenOperators,
  saveMapTheme,
  saveNetworkMode,
  saveSelectedPlugs,
  savedMapTheme,
  type EvPlugId,
  type MapThemeId,
  type NetworkMode,
  typeIconSvg,
  typeToInt,
  type OverlayFeature,
  type OverlayHint,
  type PinFeature,
} from "@p5n/sdk";
import maplibregl from "maplibre-gl";
import { installDrawerSwipe } from "./drawer-swipe";
import { installDetailSwipe } from "./detail-swipe";
import { installPullRefreshGuard } from "./pull-guard";
import { ThemeControl } from "./theme-control";
import { placeLoadError } from "./place-error";
import { COMPACT_CARD_QUERY } from "./overlay-detail";
import { SEARCH_PLACEHOLDER } from "./search-hint";
import { closePlaceEntry, openPlaceEntry } from "./place-history";
import { emptyState } from "./empty-state";
import { clearOfCard, offsetFor, type MapView } from "./card-clearance";
import { SCRAPE_POLL_MS, shouldPollScrape } from "./scrape-poll";
import { canShowInstallButton, promptInstall, watchInstallPrompt } from "./install-app";
import { evChargerPresenter } from "./ev-charger-detail";
import { renderOverlayDetail } from "./overlay-detail";
import { initPlaceDetailPanel, loadPlaceDetail, parsePlaceIdFromPath, renderPlaceDetail, renderPlaceDetailSkeleton, renderPlaceDisabled } from "./place-detail";

const API_BASE = import.meta.env.DEV ? "" : "";

/** Match the page chrome (panels, text, browser bar) to the map underneath. */
function showChrome(theme: MapThemeId): void {
  const chrome = chromeFor(theme);
  document.documentElement.dataset.chrome = chrome;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", chrome === "dark" ? "#0f172a" : "#f1f5f9");
}

interface AttributeDef {
  bit_index: number;
  column_name: "attrs0" | "attrs1";
  key: string;
  label: string;
}

export function mountApp(root: HTMLElement): void {
  root.innerHTML = `
    <div class="layout">
      <div id="map"></div>

      <header class="top-bar">
        <label class="search-field glass" for="search">
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C8.01 14 6 11.99 6 9.5S8.01 5 10.5 5 15 7.01 15 9.5 12.99 14 10.5 14z"/></svg>
          <input type="text" inputmode="search" enterkeyhint="search" id="search" placeholder="${SEARCH_PLACEHOLDER}" autocomplete="off" autocapitalize="off" spellcheck="false" />
        </label>
        <button type="button" id="btn-search" class="btn btn-accent desktop-only">Search</button>
        <button type="button" class="float-filters-btn glass" id="btn-filters" aria-expanded="false">
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z"/></svg>
          <span class="filters-label">Filters</span>
        </button>
      </header>
      <p class="search-meta" id="search-meta" aria-live="polite"></p>
      <p class="ev-hint" id="ev-hint" hidden aria-live="polite"></p>
      <div class="empty-state glass" id="empty-state" hidden role="status">
        <span id="empty-msg"></span>
        <button type="button" class="btn" id="empty-action"></button>
      </div>


      <button type="button" class="float float-admin-toggle glass mobile-only" id="btn-admin-toggle" aria-expanded="false" aria-label="Scraper &amp; log">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>
      </button>

      <button type="button" class="float float-install glass mobile-only" id="btn-install" hidden aria-label="Add to home screen">
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>
        <span>Install</span>
      </button>

      <div class="admin-wrap" id="admin-wrap">
        <div class="float float-scrape glass">
          <button type="button" id="btn-bake" class="btn" title="Build PMTiles heatmap pyramid and publish to tile storage">Bake tiles</button>
          <div class="stats" id="stats">…</div>
          <span class="status" id="status"></span>
          <span class="scrape-here" id="scrape-here"></span>
          <span class="bake-status" id="bake-status"></span>
        </div>
      </div>

      <aside class="float float-drawer glass" id="drawer" aria-hidden="true">
        <div class="drawer-handle" aria-hidden="true"></div>
        <header class="drawer-head">
          <h2>Filters</h2>
          <button type="button" class="btn-icon" id="btn-close-drawer" aria-label="Close">✕</button>
        </header>
        <div class="drawer-scroll">
        <section class="drawer-section">
          <h3>Layers</h3>
          <label class="chip" id="chip-ev">
            <input type="checkbox" id="ev-chargers" />
            <span class="ev-chip-bolt" aria-hidden="true">⚡</span>
            <span>EV chargers</span>
          </label>
          <p class="ev-layer-note">Public chargers from zoom 11. Type 2 by default. Amber bolts are missing from Spain's official register.</p>
          <div id="ev-hide-networks" hidden>
            <h4>Networks</h4>
            <div class="chip-grid ev-mode-toggle" role="group" aria-label="Network filter">
              <label class="chip" id="ev-mode-only">
                <input type="radio" name="ev-network-mode" id="ev-network-only" value="only" />
                <span>Only show</span>
              </label>
              <label class="chip active" id="ev-mode-hide">
                <input type="radio" name="ev-network-mode" id="ev-network-hide" value="hide" checked />
                <span>Hide</span>
              </label>
            </div>
            <p class="ev-layer-note" id="ev-hide-empty">Networks appear once chargers load.</p>
            <div class="chip-grid" id="ev-operator-filters"></div>
            <h4>Sockets</h4>
            <div class="chip-grid" id="ev-plug-filters"></div>
          </div>
        </section>
        <section class="drawer-section">
          <h3>Quality</h3>
          <div class="filter-row">
            <div class="field">
              <span>Minimum rating</span>
              <div class="star-min" id="min-rating-stars" role="group" aria-label="Minimum rating">
                <button type="button" class="star-btn" data-min="1" aria-label="At least 1 star">★</button>
                <button type="button" class="star-btn" data-min="2" aria-label="At least 2 stars">★</button>
                <button type="button" class="star-btn" data-min="3" aria-label="At least 3 stars">★</button>
                <button type="button" class="star-btn" data-min="4" aria-label="At least 4 stars">★</button>
              </div>
              <span class="star-hint" id="star-hint">Any rating</span>
            </div>
            <label class="chip" id="chip-photos">
              <input type="checkbox" id="has-photos" />
              <span>📷 Has photos</span>
            </label>
          </div>
        </section>
        <section class="drawer-section">
          <h3>Place type</h3>
          <div class="chip-grid" id="type-filters"></div>
        </section>
        <section class="drawer-section">
          <h3>Facilities & features</h3>
          <div class="chip-grid" id="attr-filters"></div>
        </section>
        </div>
        <footer class="drawer-foot">
          <button type="button" class="btn" id="btn-clear-filters">Clear all</button>
        </footer>
      </aside>

      <aside class="float float-detail glass" id="detail"></aside>
    </div>
  `;

  const mapEl = root.querySelector("#map") as HTMLElement;
  const statsEl = root.querySelector("#stats") as HTMLElement;
  const detailEl = root.querySelector("#detail") as HTMLElement;
  const statusEl = root.querySelector("#status") as HTMLElement;
  const scrapeHereEl = root.querySelector("#scrape-here") as HTMLElement;
  const searchInput = root.querySelector("#search") as HTMLInputElement;
  const searchMeta = root.querySelector("#search-meta") as HTMLElement;
  const btnBake = root.querySelector("#btn-bake") as HTMLButtonElement;
  const bakeStatusEl = root.querySelector("#bake-status") as HTMLElement;
  const drawer = root.querySelector("#drawer") as HTMLElement;
  const btnFilters = root.querySelector("#btn-filters") as HTMLButtonElement;
  const typeFiltersEl = root.querySelector("#type-filters") as HTMLElement;
  const attrFiltersEl = root.querySelector("#attr-filters") as HTMLElement;
  const minRatingStars = root.querySelector("#min-rating-stars") as HTMLElement;
  const starHint = root.querySelector("#star-hint") as HTMLElement;
  const hasPhotosEl = root.querySelector("#has-photos") as HTMLInputElement;
  const chipPhotos = root.querySelector("#chip-photos") as HTMLElement;
  const evToggle = root.querySelector("#ev-chargers") as HTMLInputElement;
  const chipEv = root.querySelector("#chip-ev") as HTMLElement;
  const evHintEl = root.querySelector("#ev-hint") as HTMLElement;
  const emptyEl = root.querySelector("#empty-state") as HTMLElement;
  const emptyMsg = root.querySelector("#empty-msg") as HTMLElement;
  const emptyAction = root.querySelector("#empty-action") as HTMLButtonElement;
  const evHideBox = root.querySelector("#ev-hide-networks") as HTMLElement;
  const evHideEmpty = root.querySelector("#ev-hide-empty") as HTMLElement;
  const evOperatorFiltersEl = root.querySelector("#ev-operator-filters") as HTMLElement;
  const evModeOnly = root.querySelector("#ev-network-only") as HTMLInputElement;
  const evModeHide = root.querySelector("#ev-network-hide") as HTMLInputElement;
  const evModeOnlyChip = root.querySelector("#ev-mode-only") as HTMLElement;
  const evModeHideChip = root.querySelector("#ev-mode-hide") as HTMLElement;
  const evPlugFiltersEl = root.querySelector("#ev-plug-filters") as HTMLElement;
  const adminWrap = root.querySelector("#admin-wrap") as HTMLElement;
  const btnAdminToggle = root.querySelector("#btn-admin-toggle") as HTMLButtonElement;
  const btnInstall = root.querySelector("#btn-install") as HTMLButtonElement;

  let minRating = 0;
  let searchAbort: AbortController | null = null;
  let searchInputTimer: number | undefined;
  let viewportSearchTimer: number | undefined;
  let searchGeneration = 0;

  let mapTheme = loadMapTheme();
  showChrome(mapTheme);
  const p5n = new P5nMap(mapEl, { apiBase: API_BASE, theme: mapTheme });
  let hiddenOperators = loadHiddenOperators();
  let networkMode: NetworkMode = loadNetworkMode();
  let selectedPlugs: EvPlugId[] = loadSelectedPlugs();
  let openOverlay: OverlayFeature | null = null;
  let evFeatures: OverlayFeature[] = [];
  let evCounts = { shown: 0, total: 0 };
  let spotsShown: number | null = null;

  const evChargers = installOverlayLayer(p5n.map, API_BASE, OVERLAY_LAYERS["ev-chargers"], evChargerStyle, {
    onSelect: (f) => openOverlayFeature(f),
    onFeatures: (features) => renderOperatorChips(features),
    onShown: (shown, total) => {
      evCounts = { shown, total };
      renderEmptyState();
    },
    onHint(hint: OverlayHint) {
      if (!hint) {
        evHintEl.hidden = true;
        evHintEl.textContent = "";
        return;
      }
      evHintEl.hidden = false;
      evHintEl.textContent = hint === "zoom-in-for-more" ? "Zoom in for more chargers" : "Zoom in to see EV chargers";
    },
  });
  installPullRefreshGuard(mapEl);
  p5n.map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
  p5n.map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true }), "bottom-right");
  p5n.map.addControl(new maplibregl.ScaleControl(), "bottom-left");

  const themeControl = new ThemeControl(mapTheme, (theme) => chooseTheme(theme, true));
  p5n.map.addControl(themeControl, "bottom-right");

  function chooseTheme(theme: MapThemeId, remember: boolean): void {
    mapTheme = theme;
    showChrome(theme);
    themeControl.select(theme);
    if (remember) saveMapTheme(theme);
    void p5n.setTheme(theme);
  }

  // Until the visitor picks a map themselves, follow the device's light/dark setting.
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
    if (!savedMapTheme()) chooseTheme(defaultTheme(e.matches), false);
  });

  let baking = false;
  let bakePollTimer: number | undefined;
  let attributes: AttributeDef[] = [];
  const selectedTypes = new Set(Object.keys(TYPE_LABELS).map(Number));
  const selectedAttrs = new Set<string>();
  const deepPlaceId = parsePlaceIdFromPath();

  void (async () => {
    await p5n.tryOfflineFirst();
    await p5n.initTilesFromManifest();
    await p5n.whenReady();

    let deepCenter: { lat: number; lng: number; zoom: number } | undefined;
    if (deepPlaceId) {
      try {
        const data = await loadPlaceDetail(API_BASE, deepPlaceId, false);
        if (data.lat != null && data.lng != null) {
          deepCenter = { lat: data.lat, lng: data.lng, zoom: 14 };
        }
      } catch {
        /* openPlaceById will show the error */
      }
    }

    const view = await p5n.resolveInitialView(
      deepCenter
        ? { center: deepCenter }
        : deepPlaceId
          ? { skipGeolocation: true }
          : undefined,
    );
    p5n.map.on("moveend", () => {
      scheduleViewportSearch(450);
    });
    p5n.filterTypes([...selectedTypes]);
    const n = await p5n.loadViewportPins();
    statusEl.textContent = p5n.hasBakedTiles()
      ? "PMTiles loaded"
      : p5n.hasGridFallback()
        ? "grid fallback"
        : n
          ? `${n} pins nearby`
          : view.source === "place"
            ? "shared place"
            : "ready — pan to explore";
    await refreshStats();
    await refreshScrapeHere();
    window.setInterval(() => {
      if (shouldPollScrape(scrapePanelState())) void refreshScrapeHere();
    }, SCRAPE_POLL_MS);
    if (baking) startBakePoll();
    await loadAttributes();
    buildTypeFilters();
    buildAttrFilters();

    if (deepPlaceId) {
      await openPlaceById(deepPlaceId, { updateUrl: false, flyTo: !deepCenter });
    }
  })();

  async function openPlaceById(
    placeId: string,
    opts: { pin?: { id: string; lat: number; lng: number; t: number }; updateUrl?: boolean; flyTo?: boolean } = {},
  ): Promise<void> {
    const updateUrl = opts.updateUrl !== false;
    if (updateUrl) openPlaceEntry(history, parsePlaceIdFromPath(), placeId);

    if (opts.pin) p5n.selectPin(opts.pin);
    openOverlay = null;
    evChargers.select(null);
    detailEl.classList.add("open");
    detailEl.innerHTML = renderPlaceDetailSkeleton();
    detailEl.querySelector("#btn-close-detail")?.addEventListener("click", closeDetail);

    try {
      const data = await loadPlaceDetail(API_BASE, placeId, true);
      if (data.disabled) {
        detailEl.innerHTML = renderPlaceDisabled(data.message ?? "pins are disabled for now");
        detailEl.querySelector("#btn-close-detail")?.addEventListener("click", closeDetail);
        return;
      }
      const typeInt = typeToInt(String(data.type || "P"));
      if (data.lat != null && data.lng != null) {
        p5n.selectPin({ id: placeId, lat: data.lat, lng: data.lng, t: typeInt });
      }
      detailEl.innerHTML = renderPlaceDetail(data, attributes, typeInt);
      initPlaceDetailPanel(detailEl, data);
      detailEl.querySelector("#btn-close-detail")?.addEventListener("click", closeDetail);
      if (data.lat != null && data.lng != null) {
        revealAboveCard(data.lng, data.lat, opts.flyTo !== false);
      }
    } catch (err) {
      const failure = placeLoadError(err);
      detailEl.innerHTML = `<header class="detail-head"><h2>${escapeHtml(failure.title)}</h2><button class="btn-icon" id="btn-close-detail" aria-label="Close">✕</button></header><p class="muted">${escapeHtml(failure.text)}</p>`;
      detailEl.querySelector("#btn-close-detail")?.addEventListener("click", closeDetail);
    }
  }


  function renderEmptyState(): void {
    const s = emptyState({
      spotsFiltered: hasAdvancedFilters() || selectedTypes.size < Object.keys(TYPE_LABELS).length,
      spotsShown: selectedTypes.size === 0 ? 0 : spotsShown,
      evOn: evToggle.checked,
      evTotal: evCounts.total,
      evShown: evCounts.shown,
    });
    emptyEl.hidden = !s;
    emptyEl.dataset.kind = s?.kind ?? "";
    emptyMsg.textContent = s?.message ?? "";
    emptyAction.textContent = s?.action ?? "";
  }

  emptyAction.addEventListener("click", () => {
    if (emptyEl.dataset.kind === "ev") showAllChargers();
    else clearSpotFilters();
  });

  /** Undo every charger filter so whatever is loaded in view shows. */
  function showAllChargers(): void {
    hiddenOperators = [];
    saveHiddenOperators([]);
    networkMode = "hide";
    saveNetworkMode("hide");
    syncNetworkModeUi();
    selectedPlugs = EV_PLUGS.map((p) => p.id);
    saveSelectedPlugs(selectedPlugs);
    evChargers.setNetworkFilter("hide", []);
    evChargers.setPlugFilter(selectedPlugs);
    renderOperatorChips(evFeatures);
    renderPlugChips();
  }

  function mapView(): MapView {
    const r = mapEl.getBoundingClientRect();
    const bar = root.querySelector(".top-bar")?.getBoundingClientRect();
    return { width: r.width, height: r.height, topInset: bar ? bar.bottom - r.top + 8 : 64 };
  }

  /**
   * Bring a spot into view without leaving it under its own card.
   * `fly` re-centres on it at street level; otherwise the map only moves if the card covers it.
   */
  function revealAboveCard(lng: number, lat: number, fly: boolean): void {
    // Measure after layout so the card has its real height.
    requestAnimationFrame(() => {
      const view = mapView();
      const mr = mapEl.getBoundingClientRect();
      const cr = detailEl.getBoundingClientRect();
      const card = { left: cr.left - mr.left, top: cr.top - mr.top, width: cr.width, height: cr.height };
      const at = fly ? { x: view.width / 2, y: view.height / 2 } : p5n.map.project([lng, lat]);
      const target = clearOfCard(at, view, detailEl.classList.contains("open") ? card : null);
      if (fly) {
        p5n.map.flyTo({ center: [lng, lat], zoom: 14, duration: 700, offset: offsetFor(target, view) });
      } else if (target) {
        p5n.map.easeTo({ center: [lng, lat], offset: offsetFor(target, view), duration: 350 });
      }
    });
  }

  function syncNetworkModeUi(): void {
    evModeOnly.checked = networkMode === "only";
    evModeHide.checked = networkMode === "hide";
    evModeOnlyChip.classList.toggle("active", networkMode === "only");
    evModeHideChip.classList.toggle("active", networkMode === "hide");
  }

  function setNetworkMode(mode: NetworkMode): void {
    networkMode = mode;
    saveNetworkMode(mode);
    syncNetworkModeUi();
  renderPlugChips();
    evChargers.setNetworkFilter(networkMode, hiddenOperators);
    renderOperatorChips(evFeatures);
    if (openOverlay && operatorIsFiltered(openOverlay.props.operator, hiddenOperators, networkMode)) closeDetail();
  }


  function renderPlugChips(): void {
    evPlugFiltersEl.innerHTML = "";
    for (const plug of EV_PLUGS) {
      const label = document.createElement("label");
      label.className = "chip";
      const on = selectedPlugs.includes(plug.id);
      if (on) label.classList.add("active");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = on;
      input.setAttribute("aria-label", plug.label);
      input.addEventListener("change", () => {
        const next = new Set(selectedPlugs);
        if (input.checked) next.add(plug.id);
        else next.delete(plug.id);
        applyPlugFilter([...next]);
      });
      const span = document.createElement("span");
      span.textContent = plug.label;
      label.append(input, span);
      evPlugFiltersEl.appendChild(label);
    }
  }

  function applyPlugFilter(ids: EvPlugId[]): void {
    selectedPlugs = ids;
    saveSelectedPlugs(ids);
    evChargers.setPlugFilter(ids);
    renderPlugChips();
    if (openOverlay && !featureHasPlugs(openOverlay.props.plugs, ids)) closeDetail();
  }

  function renderOperatorChips(features: OverlayFeature[]): void {
    evFeatures = features;
    const chips = operatorChips(features, hiddenOperators);
    evHideEmpty.hidden = chips.length > 0;
    evOperatorFiltersEl.innerHTML = "";
    for (const chip of chips) {
      const label = document.createElement("label");
      label.className = "chip";
      const on = hiddenOperators.includes(chip.key);
      if (on) label.classList.add("active");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = on;
      input.setAttribute("aria-label", `${networkMode === "only" ? "Only show" : "Hide"} ${chip.label}`);
      input.addEventListener("change", () => {
        const next = new Set(hiddenOperators);
        if (input.checked) next.add(chip.key);
        else next.delete(chip.key);
        applyHiddenOperators([...next]);
      });
      const span = document.createElement("span");
      span.textContent = chip.label;
      label.append(input, span);
      evOperatorFiltersEl.appendChild(label);
    }
  }

  function applyHiddenOperators(names: string[]): void {
    hiddenOperators = names;
    saveHiddenOperators(names);
    evChargers.setNetworkFilter(networkMode, names);
    renderOperatorChips(evFeatures);
    if (openOverlay && operatorIsFiltered(openOverlay.props.operator, names, networkMode)) closeDetail();
  }

  function openOverlayFeature(f: OverlayFeature): void {
    openOverlay = f;
    p5n.selectPin(null);
    closePlaceEntry(history, parsePlaceIdFromPath());
    detailEl.style.transform = "";
    detailEl.classList.add("open");
    detailEl.innerHTML = renderOverlayDetail(f, evChargerPresenter);
    detailEl.scrollTop = 0;
    if (window.matchMedia(COMPACT_CARD_QUERY).matches) {
      detailEl.querySelectorAll<HTMLDetailsElement>("details.fact-more").forEach((d) => (d.open = false));
    }
    detailEl.querySelector("#btn-close-detail")?.addEventListener("click", closeDetail);
    revealAboveCard(f.lng, f.lat, false);
  }

  p5n.onPinClick(async (pin) => {
    await openPlaceById(pin.id, { pin });
  });

  function closeDetail(): void {
    openOverlay = null;
    detailEl.classList.remove("open");
    detailEl.style.transform = "";
    p5n.selectPin(null);
    evChargers.select(null);
    closePlaceEntry(history, parsePlaceIdFromPath());
  }

  installDetailSwipe(detailEl, closeDetail);

  window.addEventListener("popstate", () => {
    const id = parsePlaceIdFromPath();
    if (id) {
      void openPlaceById(id, { updateUrl: false });
      return;
    }
    detailEl.classList.remove("open");
    p5n.selectPin(null);
  });

  async function loadAttributes(): Promise<void> {
    const resp = await fetch(`${API_BASE}/api/attributes`);
    if (!resp.ok) return;
    const data = await resp.json();
    attributes = (data as { attributes: AttributeDef[] }).attributes ?? [];
  }

  function buildTypeFilters(): void {
    typeFiltersEl.innerHTML = "";
    for (const [t, label] of Object.entries(TYPE_LABELS)) {
      const n = Number(t);
      const chip = document.createElement("label");
      chip.className = "chip active";
      chip.innerHTML = `<input type="checkbox" checked data-t="${n}" /><span class="type-icon">${typeIconSvg(n, 18)}</span>${label}`;
      chip.querySelector("input")!.addEventListener("change", (e) => {
        const on = (e.target as HTMLInputElement).checked;
        chip.classList.toggle("active", on);
        if (on) selectedTypes.add(n);
        else selectedTypes.delete(n);
        applyFilters();
      });
      typeFiltersEl.appendChild(chip);
    }
  }

  function buildAttrFilters(): void {
    attrFiltersEl.innerHTML = "";
    for (const attr of attributes) {
      const chip = document.createElement("label");
      chip.className = "chip";
      chip.innerHTML = `<input type="checkbox" data-key="${attr.key}" data-col="${attr.column_name}" data-bit="${attr.bit_index}" /><span class="attr-icon">${attrIcon(attr.key)}</span><span>${attr.label}</span>`;
      chip.querySelector("input")!.addEventListener("change", (e) => {
        const on = (e.target as HTMLInputElement).checked;
        chip.classList.toggle("active", on);
        if (on) selectedAttrs.add(attr.key);
        else selectedAttrs.delete(attr.key);
        applyFilters();
      });
      attrFiltersEl.appendChild(chip);
    }
  }

  function attrMasks(): { attrs0?: number; attrs1?: number } {
    let attrs0 = 0;
    let attrs1 = 0;
    for (const key of selectedAttrs) {
      const def = attributes.find((a) => a.key === key);
      if (!def) continue;
      if (def.column_name === "attrs0") attrs0 |= 1 << def.bit_index;
      else attrs1 |= 1 << def.bit_index;
    }
    return { attrs0: attrs0 || undefined, attrs1: attrs1 || undefined };
  }

  function filterByTypes(pins: PinFeature[]): PinFeature[] {
    if (selectedTypes.size === 0) return [];
    return pins.filter((p) => selectedTypes.has(Number(p.t)));
  }

  function mapBbox(): { west: number; south: number; east: number; north: number } {
    const b = p5n.map.getBounds();
    return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
  }

  function hasAdvancedFilters(): boolean {
    return Boolean(searchInput.value.trim()) || selectedAttrs.size > 0 || minRating > 0 || hasPhotosEl.checked;
  }

  function scheduleSearchInput(): void {
    window.clearTimeout(searchInputTimer);
    searchInputTimer = window.setTimeout(() => {
      if (!hasAdvancedFilters()) {
        applyFilters();
        return;
      }
      void applyAllFilters();
    }, 250);
  }

  function scheduleViewportSearch(ms: number): void {
    if (!hasAdvancedFilters()) return;
    window.clearTimeout(viewportSearchTimer);
    viewportSearchTimer = window.setTimeout(() => void applyAllFilters(), ms);
  }

  function applyFilters(): void {
    if (hasAdvancedFilters()) {
      void applyAllFilters();
      return;
    }
    p5n.clearFilteredPins();
    p5n.filterTypes(selectedTypes.size ? [...selectedTypes] : []);
    searchMeta.textContent = "";
    spotsShown = null;
    renderEmptyState();
    void p5n.loadViewportPins();
  }

  async function applyAllFilters(): Promise<void> {
    const gen = ++searchGeneration;
    searchAbort?.abort();
    searchAbort = new AbortController();
    const signal = searchAbort.signal;

    const q = searchInput.value.trim();
    const { attrs0, attrs1 } = attrMasks();
    const hasPhotos = hasPhotosEl.checked;
    const bbox = mapBbox();

    const results: PinFeature[] = [];
    searchMeta.textContent = "searching…";
    spotsShown = null;
    renderEmptyState();
    p5n.showFilteredPins([]);

    try {
      await p5n.search({
        q: q || undefined,
        attrs0,
        attrs1,
        minRating: minRating || undefined,
        hasPhotos: hasPhotos || undefined,
        limit: 500,
        west: bbox.west,
        south: bbox.south,
        east: bbox.east,
        north: bbox.north,
        signal,
        onPin: (pin) => {
          if (gen !== searchGeneration) return;
          results.push(pin);
          const typed = filterByTypes(results);
          p5n.showFilteredPins(typed);
          searchMeta.textContent = `${typed.length}…`;
        },
      });
    } catch (err) {
      if (signal.aborted) return;
      searchMeta.textContent = "search failed";
      return;
    }

    if (gen !== searchGeneration) return;
    const typed = filterByTypes(results);
    p5n.showFilteredPins(typed);
    p5n.filterTypes(selectedTypes.size ? [...selectedTypes] : []);
    searchMeta.textContent = typed.length ? `${typed.length} in view` : "none in view";
    spotsShown = typed.length;
    renderEmptyState();
  }

  function updateStarUi(): void {
    minRatingStars.querySelectorAll<HTMLButtonElement>(".star-btn").forEach((btn) => {
      const n = Number(btn.dataset.min);
      btn.classList.toggle("active", minRating > 0 && n <= minRating);
    });
    starHint.textContent = minRating > 0 ? `${minRating}+ stars minimum` : "Any rating";
  }

  minRatingStars.querySelectorAll<HTMLButtonElement>(".star-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const n = Number(btn.dataset.min);
      minRating = minRating === n ? 0 : n;
      updateStarUi();
      applyFilters();
    });
  });

  hasPhotosEl.addEventListener("change", () => {
    chipPhotos.classList.toggle("active", hasPhotosEl.checked);
    applyFilters();
  });

  function closeDrawer(): void {
    drawer.classList.remove("open");
    btnFilters.setAttribute("aria-expanded", "false");
    drawer.setAttribute("aria-hidden", "true");
    drawer.style.transform = "";
  }

  installDrawerSwipe(drawer, closeDrawer);

  root.querySelector("#btn-search")!.addEventListener("click", () => void applyAllFilters());
  searchInput.addEventListener("input", () => scheduleSearchInput());
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      window.clearTimeout(searchInputTimer);
      void applyAllFilters();
    }
  });

  btnAdminToggle.addEventListener("click", () => {
    const open = adminWrap.classList.toggle("open");
    btnAdminToggle.setAttribute("aria-expanded", String(open));
    if (open) void refreshScrapeHere();
  });

  watchInstallPrompt(() => {
    if (canShowInstallButton()) btnInstall.hidden = false;
  });
  if (canShowInstallButton()) btnInstall.hidden = false;

  btnInstall.addEventListener("click", () => {
    void (async () => {
      const outcome = await promptInstall();
      if (outcome === "ios-help") {
        window.alert("Tap Share in Safari, then “Add to Home Screen” to install this app.");
      } else if (outcome === "accepted") {
        btnInstall.hidden = true;
      }
    })();
  });


  evModeOnly.addEventListener("change", () => { if (evModeOnly.checked) setNetworkMode("only"); });
  evModeHide.addEventListener("change", () => { if (evModeHide.checked) setNetworkMode("hide"); });
  syncNetworkModeUi();
  renderPlugChips();

  evToggle.addEventListener("change", () => {
    const on = evToggle.checked;
    chipEv.classList.toggle("active", on);
    evHideBox.hidden = !on;
    evChargers.setNetworkFilter(networkMode, hiddenOperators);
    evChargers.setPlugFilter(selectedPlugs);
    evChargers.setEnabled(on);
    if (!on) {
      if (detailEl.querySelector(".overlay-attribution")) closeDetail();
      evHintEl.hidden = true;
      evHintEl.textContent = "";
    }
  });

  btnFilters.addEventListener("click", () => {
    const open = drawer.classList.toggle("open");
    btnFilters.setAttribute("aria-expanded", String(open));
    drawer.setAttribute("aria-hidden", String(!open));
  });
  root.querySelector("#btn-close-drawer")!.addEventListener("click", closeDrawer);
  function clearSpotFilters(): void {
    selectedAttrs.clear();
    attrFiltersEl.querySelectorAll<HTMLInputElement>("input").forEach((el) => {
      el.checked = false;
      el.closest(".chip")?.classList.remove("active");
    });
    selectedTypes.clear();
    Object.keys(TYPE_LABELS).forEach((t) => selectedTypes.add(Number(t)));
    typeFiltersEl.querySelectorAll<HTMLInputElement>("input").forEach((el) => {
      el.checked = true;
      el.closest(".chip")?.classList.add("active");
    });
    minRating = 0;
    updateStarUi();
    hasPhotosEl.checked = false;
    chipPhotos.classList.remove("active");
    p5n.clearFilteredPins();
    p5n.filterTypes([...selectedTypes]);
    searchMeta.textContent = "";
    searchInput.value = "";
    applyFilters();
  }

  function clearChargerFilters(): void {
    evToggle.checked = false;
    chipEv.classList.remove("active");
    evChargers.setEnabled(false);
    evHideBox.hidden = true;
    hiddenOperators = [];
    networkMode = "hide";
    saveHiddenOperators([]);
    saveNetworkMode("hide");
    syncNetworkModeUi();
    renderPlugChips();
    evChargers.setNetworkFilter("hide", []);
    selectedPlugs = [...EV_DEFAULT_PLUGS];
    saveSelectedPlugs(selectedPlugs);
    evChargers.setPlugFilter(selectedPlugs);
    renderOperatorChips([]);
    renderPlugChips();
    evHintEl.hidden = true;
    evHintEl.textContent = "";
  }

  root.querySelector("#btn-clear-filters")!.addEventListener("click", () => {
    clearChargerFilters();
    clearSpotFilters();
  });

  async function post(path: string): Promise<Record<string, unknown>> {
    const resp = await fetch(`${API_BASE}${path}`, { method: "POST" });
    return resp.json();
  }

  async function refreshStats(): Promise<void> {
    const resp = await fetch(`${API_BASE}/api/stats`);
    const data = await resp.json();
    if (!resp.ok || (data as { error?: string }).error) return;
    applyStats(data);
  }

  function hem(v: number, pos: string, neg: string): string {
    const n = Math.abs(Number(v) || 0);
    return n.toFixed(2) + "°" + (v >= 0 ? pos : neg);
  }

  function scrapePanelState(): { tabHidden: boolean; phone: boolean; panelOpen: boolean } {
    return {
      tabHidden: document.hidden,
      phone: window.matchMedia("(max-width: 640px)").matches,
      panelOpen: adminWrap.classList.contains("open"),
    };
  }

  async function refreshScrapeHere(): Promise<void> {
    try {
      const resp = await fetch("https://p5n-api.hyperreader.eu/api/stats");
      if (!resp.ok) return;
      const j = (await resp.json()) as {
        places?: number;
        here?: {
          lat?: number;
          lng?: number;
          r_km?: number;
          bearing_deg?: number;
          step_km?: number;
          lap?: number;
          surface?: string;
          enabled?: boolean;
          origin_name?: string;
          nearby_places?: number;
          skipping?: boolean;
        };
      };
      const h = j.here;
      if (!h || typeof h.lat !== "number" || typeof h.lng !== "number") return;
      scrapeHereEl.textContent = [
        `${h.origin_name || "spiral"} · ${hem(h.lat, "N", "S")} ${hem(h.lng, "E", "W")}`,
        h.enabled ? "scraping" : "paused",
        `${Math.round(h.r_km || 0)} km out`,
        `bearing ${Math.round(h.bearing_deg || 0)}°`,
        `step ${Math.round(h.step_km || 0)} km`,
        `lap ${h.lap || 1}`,
        h.surface === "water" ? "open water, not querying" : "on land",
        typeof h.nearby_places === "number" ? `${h.nearby_places} stored nearby` : "",
        h.skipping ? "skipping ahead" : "",
        typeof j.places === "number" ? `${j.places.toLocaleString()} places` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      p5n.setScrapePosition({ lat: h.lat, lng: h.lng });
    } catch {
      /* API not up yet */
    }
  }

  function applyStats(stats: unknown): void {
    const s = stats as {
      places?: number;
      db_mb?: number;
      db_limit_mb?: number;
      jobs?: Record<string, number>;
      state?: {
        paused: number;
        storage_handbrake?: number;
        max_places: number;
        last_scrape_at?: string | null;
      };
      scrape?: {
        code?: string;
        label?: string;
        last_scrape_age_s?: number | null;
        outbound_wait_ms?: number;
        request_delay_ms?: number;
        lease_active?: boolean;
        lease_remaining_s?: number;
        pending_jobs?: number;
      };
      pass?: {
        done: number;
        total: number;
        pending: number;
        skipped?: number;
        mode?: string;
        queries_run?: number;
        queries_new_pins?: number;
        gap_progress?: number;
        gap_total?: number;
        sweep_r_km?: number;
        sweep_step_km?: number;
      };
      tile_manifest?: {
        version?: number;
        place_count?: number;
        bytes?: number;
        built_at?: string | null;
        bake_status?: string;
        bake_progress?: number;
        bake_total?: number;
        bake_error?: string | null;
      };
    };
    const dbMb = s.db_mb ?? 0;
    const limitMb = s.db_limit_mb ?? 4608;
    const dbClass = dbMb >= limitMb * 0.85 ? "stats-warn" : "";
    const passLine =
      s.pass?.mode === "world_gap" && (s.pass.gap_total ?? 0) > 0
        ? `<span title="${s.pass.queries_run ?? 0} queries, +${s.pass.queries_new_pins ?? 0} new, step ${Number(s.pass.sweep_step_km ?? 0).toFixed(1)} km, r ${Number(s.pass.sweep_r_km ?? 0).toFixed(0)} km">${s.pass.gap_progress ?? 0} probes · ${Number(s.pass.sweep_r_km ?? 0).toFixed(0)}km out · step ${Number(s.pass.sweep_step_km ?? 0).toFixed(0)}km · ${s.pass.queries_run ?? 0}q</span>`
        : s.pass?.total && s.pass.total > 0
          ? `<span>${s.pass.done}/${s.pass.total} cells${s.pass.skipped ? ` (${s.pass.skipped} skip)` : ""}</span>`
          : "";
    const tm = s.tile_manifest;
    const gridCells = (tm as { grid_cells?: number })?.grid_cells ?? 0;
    const bakedLine =
      tm?.version && tm.version > 0
        ? `<span class="stats-baked" title="PMTiles v${tm.version}">${tm.place_count ?? 0} pins · ${tm.bytes ? `${(tm.bytes / 1024 / 1024).toFixed(1)} MB MVT` : `${gridCells.toLocaleString()} grid cells`}</span>`
        : "";
    statsEl.innerHTML = `<span>${s.places ?? 0} pins</span><span class="${dbClass}">${dbMb.toFixed(1)} MB</span><span>${s.jobs?.pending ?? 0} queue</span>${passLine}${bakedLine}`;
    applyBakeUi(tm);
    if (baking) {
      /* bake UI owns status line */
    } else if (s.state?.storage_handbrake || s.scrape?.code === "handbrake") {
      statusEl.textContent = s.scrape?.label ?? "storage full";
      statusEl.classList.add("status-error");
    } else {
      statusEl.classList.remove("status-error");
      const label = s.scrape?.label;
      if (label) {
        statusEl.textContent = label;
        statusEl.title = [
          s.scrape?.lease_active ? `lease ${s.scrape.lease_remaining_s ?? 0}s` : "no lease",
          `delay ${s.scrape?.request_delay_ms ?? "?"}ms`,
          s.scrape?.outbound_wait_ms ? `gate ${s.scrape.outbound_wait_ms}ms` : null,
          s.scrape?.last_scrape_age_s != null ? `pin age ${s.scrape.last_scrape_age_s}s` : null,
        ]
          .filter(Boolean)
          .join(" · ");
      } else if (!p5n.hasBakedTiles()) {
        statusEl.textContent = "idle";
      }
    }
  }

  let wasBaking = false;

  function applyBakeUi(tm?: {
    bake_status?: string;
    bake_progress?: number;
    bake_total?: number;
    bake_error?: string | null;
    bake_phase?: string | null;
    version?: number;
    place_count?: number;
    bytes?: number;
    grid_cells?: number;
  }): void {
    const status = tm?.bake_status ?? "idle";
    baking = status === "running";
    btnBake.disabled = baking;

    if (status === "running") {
      wasBaking = true;
      const pct = tm?.bake_progress ?? 0;
      const phase = tm?.bake_phase ?? "working";
      const phaseLabel =
        phase === "grid"
          ? "indexing grid"
          : phase === "export"
            ? "exporting pins"
            : phase === "tile"
              ? "building MVT"
              : phase === "upload"
                ? "uploading"
                : "baking";
      bakeStatusEl.textContent = `${phaseLabel}… ${pct}%`;
      bakeStatusEl.className = "bake-status baking";
      statusEl.textContent = "baking PMTiles…";
      return;
    }

    if (status === "error") {
      bakeStatusEl.textContent = tm?.bake_error ? `bake failed: ${tm.bake_error}` : "bake failed";
      bakeStatusEl.className = "bake-status bake-error";
      stopBakePoll();
      wasBaking = false;
      btnBake.disabled = false;
      return;
    }

    if (wasBaking && status !== "running") {
      wasBaking = false;
      stopBakePoll();
      void onBakeComplete();
    }

    btnBake.disabled = false;
    bakeStatusEl.className = "bake-status";
    if (tm?.version && tm.version > 0) {
      const mb = tm.bytes ? `${(tm.bytes / 1024 / 1024).toFixed(1)} MB` : "";
      bakeStatusEl.textContent = `PMTiles v${tm.version} · ${(tm.place_count ?? 0).toLocaleString()} pins${mb ? ` · ${mb}` : ""}`;
    } else {
      bakeStatusEl.textContent = "";
    }
  }

  function stopBakePoll(): void {
    if (bakePollTimer) window.clearInterval(bakePollTimer);
    bakePollTimer = undefined;
  }

  function startBakePoll(): void {
    stopBakePoll();
    bakePollTimer = window.setInterval(() => void refreshStats(), 1500);
  }

  async function onBakeComplete(): Promise<void> {
    baking = false;
    stopBakePoll();
    const loaded = await p5n.reloadBakedTiles();
    statusEl.textContent = loaded ? "baked tiles loaded" : "bake done — reload page";
    await refreshStats();
  }

  btnBake.addEventListener("click", () => {
    btnBake.disabled = true;
    bakeStatusEl.textContent = "starting bake…";
    bakeStatusEl.className = "bake-status baking";
    void post("/api/tiles/bake")
      .then(async (res) => {
        if ((res as { error?: string }).error) {
          bakeStatusEl.textContent = String((res as { error?: string }).error);
          bakeStatusEl.className = "bake-status bake-error";
          btnBake.disabled = false;
          return;
        }
        baking = true;
        startBakePoll();
        await refreshStats();
      })
      .catch(() => {
        bakeStatusEl.textContent = "bake request failed";
        bakeStatusEl.className = "bake-status bake-error";
        btnBake.disabled = false;
      });
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
