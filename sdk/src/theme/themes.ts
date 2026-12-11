/** The three map looks. `dark` and `light` are vector styles, `topo` is raster contour/hillshade tiles. */
export const MAP_THEMES = ["dark", "light", "topo"] as const;
export type MapThemeId = (typeof MAP_THEMES)[number];

export const MAP_THEME_KEY = "p5n:map-theme";

export const MAP_THEME_LABELS: Record<MapThemeId, string> = {
  dark: "Dark",
  light: "Street",
  topo: "Topo",
};

export function isMapTheme(value: unknown): value is MapThemeId {
  return typeof value === "string" && (MAP_THEMES as readonly string[]).includes(value);
}

/** Dark UI chrome sits on the dark map; the light and topo maps get light chrome. */
export function chromeFor(theme: MapThemeId): "dark" | "light" {
  return theme === "dark" ? "dark" : "light";
}

/** First visit: follow the device's colour scheme. */
export function defaultTheme(prefersDark: boolean): MapThemeId {
  return prefersDark ? "dark" : "light";
}

type ReadableStorage = Pick<Storage, "getItem">;
type WritableStorage = Pick<Storage, "setItem">;

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function systemPrefersDark(): boolean {
  try {
    return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

/** The map the visitor picked last time, or null if they never picked one. */
export function savedMapTheme(storage: ReadableStorage | null = browserStorage()): MapThemeId | null {
  try {
    const saved = storage?.getItem(MAP_THEME_KEY);
    return isMapTheme(saved) ? saved : null;
  } catch {
    return null; // storage blocked
  }
}

/** The saved choice if there is one, otherwise the device's colour scheme. */
export function loadMapTheme(
  storage: ReadableStorage | null = browserStorage(),
  prefersDark: boolean = systemPrefersDark(),
): MapThemeId {
  return savedMapTheme(storage) ?? defaultTheme(prefersDark);
}

export function saveMapTheme(theme: MapThemeId, storage: WritableStorage | null = browserStorage()): void {
  try {
    storage?.setItem(MAP_THEME_KEY, theme);
  } catch {
    /* private mode or full storage: the choice just won't survive a reload */
  }
}
