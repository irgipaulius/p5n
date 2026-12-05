import {
  EV_MAX_RESULTS,
  EV_USAGE_LABELS,
  evPoiUrl,
  tileCacheKey,
  type EvCharger,
  type EvTileCoord,
  type EvTileResponse,
} from "../../shared/ev-chargers";

const MAX_SESSION_TILES = 128;

export function evPopupHtml(charger: EvCharger): string {
  const usage = EV_USAGE_LABELS[charger.usage] ?? "Public";
  const power = charger.kw != null ? `${charger.kw} kW` : "Power unknown";
  const plugs = charger.connectors === 1 ? "1 Type 2 connector" : `${charger.connectors} Type 2 connectors`;
  const operator = charger.operator ? `<div class="ev-pop-row">${esc(charger.operator)}</div>` : "";
  return `<div class="ev-pop">
    <strong class="ev-pop-title">${esc(charger.title)}</strong>
    <div class="ev-pop-row">${esc(power)} · ${esc(plugs)}</div>
    ${operator}
    <div class="ev-pop-row">${esc(usage)}</div>
    <a class="ev-pop-link" href="${esc(evPoiUrl(charger.id))}" target="_blank" rel="noopener">Open Charge Map</a>
  </div>`;
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

export class EvTileSessionCache {
  private tiles = new Map<string, EvTileResponse>();
  private order: string[] = [];

  get size(): number {
    return this.tiles.size;
  }

  get(tile: EvTileCoord): EvTileResponse | undefined {
    return this.tiles.get(tileCacheKey(tile));
  }

  set(tile: EvTileCoord, data: EvTileResponse): void {
    const key = tileCacheKey(tile);
    if (this.tiles.has(key)) {
      this.order = this.order.filter((k) => k !== key);
    }
    this.tiles.set(key, data);
    this.order.push(key);
    while (this.order.length > MAX_SESSION_TILES) {
      const oldest = this.order.shift();
      if (oldest) this.tiles.delete(oldest);
    }
  }
}

function chargersToFeatures(chargers: EvCharger[]): GeoJSON.Feature[] {
  return chargers.map((c) => ({
    type: "Feature",
    id: c.id,
    geometry: { type: "Point", coordinates: [c.lng, c.lat] },
    properties: {
      id: c.id,
      title: c.title,
      kw: c.kw,
      operator: c.operator,
      usage: c.usage,
      connectors: c.connectors,
    },
  }));
}

export function mergeEvTiles(tiles: EvTileResponse[]): { features: GeoJSON.Feature[]; capped: boolean } {
  const seen = new Set<number>();
  const chargers: EvCharger[] = [];
  let capped = false;
  for (const tile of tiles) {
    if (tile.capped || tile.n >= EV_MAX_RESULTS) capped = true;
    for (const c of tile.chargers) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      chargers.push(c);
    }
  }
  return { features: chargersToFeatures(chargers), capped };
}
