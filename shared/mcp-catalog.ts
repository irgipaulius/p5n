/** Spot types, amenities, limits and link builders shared by the MCP tools. */

export type SpotType = { key: string; code: string; label: string; hint?: string };

/** Agent-facing type keys → park4night type codes. */
export const SPOT_TYPES: SpotType[] = [
  { key: "nature", code: "PN", label: "Nature", hint: "wild spot in nature — what most people call wild camping" },
  { key: "parking", code: "P", label: "Parking", hint: "day and night parking" },
  { key: "parking_day", code: "PJ", label: "Parking day", hint: "daytime only, no overnight" },
  { key: "camping", code: "C", label: "Camping", hint: "campsite" },
  { key: "farm", code: "F", label: "Farm", hint: "farm or winery stay" },
  { key: "free_aire", code: "ACC_G", label: "Free aire", hint: "free motorhome area" },
  { key: "paid_aire", code: "ACC_P", label: "Paid aire", hint: "paid motorhome area" },
  { key: "private_aire", code: "ACC_PR", label: "Private aire", hint: "private motorhome area" },
  { key: "aire", code: "AR", label: "Aire", hint: "rest area" },
  { key: "aire_cc", code: "AC", label: "Aire CC", hint: "motorhome rest area" },
  { key: "picnic", code: "APN", label: "Picnic area" },
  { key: "offroad", code: "OR", label: "4x4 / off-road", hint: "needs a 4x4" },
  { key: "service_area", code: "PSS", label: "Service area", hint: "motorway service area" },
  { key: "service_only", code: "ASS", label: "Service only", hint: "services, no parking" },
  { key: "dump_station", code: "DS", label: "Dump station" },
  { key: "establishment", code: "E", label: "Establishment" },
  { key: "sports", code: "SF", label: "Sports" },
];

const TYPE_BY_KEY = new Map(SPOT_TYPES.map((t) => [t.key, t]));
const TYPE_BY_CODE = new Map(SPOT_TYPES.map((t) => [t.code, t]));
export const SPOT_TYPE_KEYS = SPOT_TYPES.map((t) => t.key);

export function typeKeyForCode(code: string): string {
  return TYPE_BY_CODE.get(code)?.key ?? "other";
}

export function typeLabelForCode(code: string): string {
  return TYPE_BY_CODE.get(code)?.label ?? "Other";
}

/** Type keys → codes. Unknown keys throw so the agent sees what is valid. */
export function typeCodesForKeys(keys: string[]): Set<string> {
  const out = new Set<string>();
  for (const k of keys) {
    const t = TYPE_BY_KEY.get(k);
    if (!t) throw new ToolInputError(`unknown type "${k}". Valid: ${SPOT_TYPE_KEYS.join(", ")}`);
    out.add(t.code);
  }
  return out;
}

export type Amenity = { key: string; label: string; bit: number };

/** Same keys and bits as the backend's store.Amenities (/api/attributes). All bits are in attrs0. */
export const AMENITIES: Amenity[] = [
  { key: "wifi", label: "WiFi", bit: 0 },
  { key: "shower", label: "Shower", bit: 1 },
  { key: "electricity", label: "Electricity", bit: 2 },
  { key: "pets", label: "Pets allowed", bit: 3 },
  { key: "water", label: "Drinking water", bit: 4 },
  { key: "toilet", label: "Public toilet", bit: 5 },
  { key: "rubbish_bin", label: "Rubbish bin", bit: 6 },
  { key: "black_water", label: "Black water dump", bit: 7 },
  { key: "grey_water", label: "Grey water dump", bit: 8 },
  { key: "swimming", label: "Swimming", bit: 9 },
  { key: "pool", label: "Pool", bit: 10 },
  { key: "laundry", label: "Laundry", bit: 11 },
  { key: "gas", label: "Gas bottles", bit: 12 },
  { key: "lpg", label: "LPG", bit: 13 },
  { key: "mobile_data", label: "Mobile data", bit: 14 },
  { key: "vehicle_wash", label: "Vehicle wash", bit: 15 },
  { key: "bakery", label: "Bakery", bit: 16 },
  { key: "playground", label: "Playground", bit: 17 },
  { key: "winter_parking", label: "Winter caravan parking", bit: 18 },
  { key: "viewpoint", label: "Viewpoint", bit: 19 },
  { key: "hiking", label: "Hiking", bit: 20 },
  { key: "mountain_bike", label: "Mountain biking", bit: 21 },
  { key: "climbing", label: "Climbing", bit: 22 },
  { key: "whitewater", label: "Whitewater", bit: 23 },
  { key: "windsurf", label: "Windsurf / kitesurf", bit: 24 },
  { key: "fishing", label: "Fishing", bit: 25 },
  { key: "shore_fishing", label: "Shore fishing", bit: 26 },
  { key: "motorbike", label: "Motorbike", bit: 27 },
  { key: "sightseeing", label: "Sightseeing", bit: 28 },
];

const AMENITY_BY_KEY = new Map(AMENITIES.map((a) => [a.key, a]));
export const AMENITY_KEYS = AMENITIES.map((a) => a.key);

/** Amenity keys → the attrs0 mask the backend's /api/search expects (all bits required). */
export function amenityMask(keys: string[]): number {
  let mask = 0;
  for (const k of keys) {
    const a = AMENITY_BY_KEY.get(k);
    if (!a) throw new ToolInputError(`unknown amenity "${k}". Valid: ${AMENITY_KEYS.join(", ")}`);
    mask |= 1 << a.bit;
  }
  return mask;
}

/** attrs0 → amenity keys. */
export function amenityKeys(attrs0: number): string[] {
  return AMENITIES.filter((a) => (attrs0 >>> a.bit) & 1).map((a) => a.key);
}

export const LIMITS = {
  searchRadiusKmDefault: 15,
  searchRadiusKmMax: 50,
  searchBboxSpanMaxDeg: 2,
  searchLimitDefault: 15,
  searchLimitMax: 50,
  keywordMaxLen: 80,
  evRadiusKmDefault: 5,
  evRadiusKmMax: 20,
  evLimitDefault: 15,
  evLimitMax: 50,
  spotIdsMax: 10,
  reviewsDefault: 3,
  reviewsMax: 20,
  photosDefault: 3,
  photosMax: 10,
  geocodeLimitDefault: 5,
  geocodeLimitMax: 10,
} as const;

/** A tool argument the agent got wrong. Becomes an isError tool result with this message. */
export class ToolInputError extends Error {}

export function spotUrl(origin: string, id: string): string {
  return `${origin}/${encodeURIComponent(id)}`;
}

export function googleMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${round(lat, 6)},${round(lng, 6)}`;
}

export function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLng = (lng2 - lng1) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type Bbox = { west: number; south: number; east: number; north: number };

/** Box around a circle, clamped to valid latitudes. */
export function bboxAround(lat: number, lng: number, radiusKm: number): Bbox {
  const dLat = radiusKm / 111.32;
  const cos = Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const dLng = Math.min(180, radiusKm / (111.32 * cos));
  return {
    west: Math.max(-180, lng - dLng),
    south: Math.max(-90, lat - dLat),
    east: Math.min(180, lng + dLng),
    north: Math.min(90, lat + dLat),
  };
}

/** Grow a bbox outward to a grid so nearby queries share one cached upstream response. */
export function snapBbox(b: Bbox, step = 0.05): Bbox {
  const fl = (v: number) => round(Math.floor(v / step) * step, 4);
  const ce = (v: number) => round(Math.ceil(v / step) * step, 4);
  return {
    west: Math.max(-180, fl(b.west)),
    south: Math.max(-90, fl(b.south)),
    east: Math.min(180, ce(b.east)),
    north: Math.min(90, ce(b.north)),
  };
}

export function inBbox(lat: number, lng: number, b: Bbox): boolean {
  return lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;
}
