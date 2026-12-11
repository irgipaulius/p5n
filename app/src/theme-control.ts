import type { IControl } from "maplibre-gl";
import { MAP_THEMES, MAP_THEME_LABELS, type MapThemeId } from "@p5n/sdk";

const LAYERS_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 18.54-7.37-5.73L3 14.07l9 7 9-7-1.63-1.27L12 18.54zM12 16l7.36-5.73L21 9l-9-7-9 7 1.63 1.27L12 16z"/></svg>';

/** One map-control button that opens a short menu of basemaps. */
export class ThemeControl implements IControl {
  private root = document.createElement("div");
  private button = document.createElement("button");
  private menu = document.createElement("div");
  private items = new Map<MapThemeId, HTMLButtonElement>();

  constructor(
    private current: MapThemeId,
    private onSelect: (theme: MapThemeId) => void,
  ) {
    this.root.className = "maplibregl-ctrl maplibregl-ctrl-group p5n-theme-ctrl";

    this.button.type = "button";
    this.button.title = "Map style";
    this.button.setAttribute("aria-label", "Map style");
    this.button.setAttribute("aria-haspopup", "true");
    this.button.setAttribute("aria-expanded", "false");
    this.button.innerHTML = LAYERS_ICON;
    this.button.addEventListener("click", () => this.toggle(this.menu.hidden));

    this.menu.className = "p5n-theme-menu glass";
    this.menu.hidden = true;
    this.menu.setAttribute("role", "radiogroup");
    this.menu.setAttribute("aria-label", "Map style");
    for (const theme of MAP_THEMES) {
      const item = document.createElement("button");
      item.type = "button";
      item.dataset.theme = theme;
      item.setAttribute("role", "radio");
      item.innerHTML = `<span class="swatch"></span><span>${MAP_THEME_LABELS[theme]}</span>`;
      item.addEventListener("click", () => {
        this.toggle(false);
        if (theme !== this.current) this.onSelect(theme);
      });
      this.items.set(theme, item);
      this.menu.append(item);
    }
    this.root.append(this.button, this.menu);
    this.select(current);
  }

  /** Show which map is active (also used when the choice changes outside this control). */
  select(theme: MapThemeId): void {
    this.current = theme;
    for (const [id, item] of this.items) item.setAttribute("aria-checked", String(id === theme));
  }

  private toggle(open: boolean): void {
    this.menu.hidden = !open;
    this.button.setAttribute("aria-expanded", String(open));
  }

  private onDocumentPointer = (e: Event): void => {
    if (!this.root.contains(e.target as Node)) this.toggle(false);
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") this.toggle(false);
  };

  onAdd(): HTMLElement {
    document.addEventListener("pointerdown", this.onDocumentPointer);
    document.addEventListener("keydown", this.onKey);
    return this.root;
  }

  onRemove(): void {
    document.removeEventListener("pointerdown", this.onDocumentPointer);
    document.removeEventListener("keydown", this.onKey);
    this.root.remove();
  }
}
