import type maplibregl from "maplibre-gl";

export interface InitialView {
  lat: number;
  lng: number;
  zoom: number;
  source: "ip" | "default" | "place";
}

export interface InitialViewOptions {
  /** Skip browser geolocation prompt (e.g. shared place link). */
  skipGeolocation?: boolean;
  /** Jump straight to these coords instead of IP/GPS. */
  center?: { lat: number; lng: number; zoom?: number };
}

const DEFAULT: InitialView = { lat: 40, lng: -3, zoom: 5, source: "default" };

async function fetchIpView(apiBase: string): Promise<InitialView | null> {
  try {
    const resp = await fetch(`${apiBase}/api/geo/ip`);
    if (!resp.ok) return null;
    const data = (await resp.json()) as { lat: number; lng: number; source?: string };
    if (!Number.isFinite(data.lat) || !Number.isFinite(data.lng)) return null;
    return {
      lat: data.lat,
      lng: data.lng,
      zoom: 8,
      source: data.source === "ip" ? "ip" : "default",
    };
  } catch {
    return null;
  }
}

function requestGps(): Promise<{ lat: number; lng: number } | null> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 12_000, maximumAge: 600_000 },
    );
  });
}

/**
 * Rough IP center first. The browser location prompt then runs in the background: the map flies
 * to the fix when it arrives (unless the person has already moved it), but nothing waits for it.
 */
export async function resolveInitialView(
  map: maplibregl.Map,
  apiBase: string,
  opts: InitialViewOptions = {},
): Promise<InitialView> {
  if (opts.center) {
    const zoom = opts.center.zoom ?? 14;
    const view: InitialView = {
      lat: opts.center.lat,
      lng: opts.center.lng,
      zoom,
      source: "place",
    };
    map.jumpTo({ center: [view.lng, view.lat], zoom: view.zoom });
    return view;
  }

  const ipView = (await fetchIpView(apiBase)) ?? DEFAULT;
  map.jumpTo({ center: [ipView.lng, ipView.lat], zoom: ipView.zoom });

  if (opts.skipGeolocation) return ipView;

  let moved = false;
  const onMoveStart = (e: { originalEvent?: unknown }) => {
    if (e.originalEvent) moved = true;
  };
  map.on("movestart", onMoveStart);
  void requestGps().then((gps) => {
    map.off("movestart", onMoveStart);
    if (gps && !moved) map.flyTo({ center: [gps.lng, gps.lat], zoom: 11, duration: 600 });
  });
  return ipView;
}
