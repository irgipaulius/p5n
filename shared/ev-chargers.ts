/** EV charger overlay: the public Type 2 filter shared by sources, map and MCP. */

export const EV_LAYER_ID = "ev-chargers";

/** Chargers below this power are drawn dimmed (street-light and wallbox sockets). */
export const EV_LOW_POWER_KW = 7;

/** Source ids used in OverlayFeature.source. */
export const EV_SOURCE_ES_OFFICIAL = "es-official-chargers";
export const EV_SOURCE_OCM = "ocm";

export const EV_SOURCE_LABELS: Record<string, string> = {
  [EV_SOURCE_ES_OFFICIAL]: "Spain's official register (DGT/MITECO)",
  [EV_SOURCE_OCM]: "Open Charge Map",
};

export const EV_FLAG_NOT_IN_REGISTER = "not-in-register";

/** Exact pin on the Open Charge Map map. */
export function ocmPinUrl(id: number | string): string {
  return `https://map.openchargemap.io/?id=${encodeURIComponent(String(id))}`;
}

/** Normalized plug ids used by every source, the map filter and MCP. */
export const EV_PLUGS = [
  { id: "type2-socket", label: "Type 2 socket" },
  { id: "type2-tethered", label: "Type 2 cable" },
  { id: "ccs2", label: "CCS2" },
  { id: "chademo", label: "CHAdeMO" },
  { id: "schuko", label: "Schuko" },
] as const;

export type EvPlugId = (typeof EV_PLUGS)[number]["id"];

export const EV_PLUG_IDS: readonly EvPlugId[] = EV_PLUGS.map((p) => p.id);

/** Today's default view: any public Type 2 (socket or tethered cable). */
export const EV_DEFAULT_PLUGS: readonly EvPlugId[] = ["type2-socket", "type2-tethered"];

export const EV_PLUG_LABEL: Record<EvPlugId, string> = Object.fromEntries(EV_PLUGS.map((p) => [p.id, p.label])) as Record<EvPlugId, string>;

export type EvPlug = { id: EvPlugId; n: number; kw: number | null };

/** Open Charge Map ConnectionTypeID → plug. 25 socket, 1036 tethered, 33 CCS2, 2 CHAdeMO, 16/17 Schuko (Type F/E). */
export const OCM_PLUG_BY_ID: Record<number, EvPlugId> = {
  25: "type2-socket",
  1036: "type2-tethered",
  33: "ccs2",
  2: "chademo",
  16: "schuko",
  17: "schuko",
};

const LEGACY_PLUG: Record<string, EvPlugId> = {
  "type 2": "type2-socket",
  type2: "type2-socket",
  "type 2 socket": "type2-socket",
  "type 2 cable": "type2-tethered",
  "type 2 tethered": "type2-tethered",
  ccs: "ccs2",
  ccs2: "ccs2",
  chademo: "chademo",
  schuko: "schuko",
};

export function isEvPlugId(value: string): value is EvPlugId {
  return (EV_PLUG_IDS as readonly string[]).includes(value);
}

export function parsePlugs(value: unknown): EvPlug[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<EvPlugId, EvPlug>();
  const add = (id: EvPlugId, n: number, kw: number | null) => {
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, { id, n, kw });
      return;
    }
    prev.n += n;
    if (kw != null && (prev.kw == null || kw > prev.kw)) prev.kw = kw;
  };
  for (const item of value) {
    if (typeof item === "string") {
      const id = LEGACY_PLUG[item.trim().toLowerCase()];
      if (id) add(id, 1, null);
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const raw = (item as { id?: unknown }).id;
    if (typeof raw !== "string" || !isEvPlugId(raw)) continue;
    const n0 = Number((item as { n?: unknown }).n);
    const kw0 = Number((item as { kw?: unknown }).kw);
    add(raw, Number.isFinite(n0) && n0 > 0 ? n0 : 1, Number.isFinite(kw0) && kw0 > 0 ? kw0 : null);
  }
  return EV_PLUG_IDS.map((id) => byId.get(id)).filter((p): p is EvPlug => !!p);
}

export function featureHasPlugs(plugs: unknown, ids: readonly string[]): boolean {
  if (!ids.length) return false;
  const want = new Set(ids);
  const parsed = parsePlugs(plugs);
  if (!parsed.length) return ids.some((id) => id === "type2-socket" || id === "type2-tethered");
  return parsed.some((p) => want.has(p.id));
}

export function isDefaultPlugs(ids: readonly string[]): boolean {
  if (ids.length !== EV_DEFAULT_PLUGS.length) return false;
  const set = new Set(ids);
  return EV_DEFAULT_PLUGS.every((id) => set.has(id));
}

export function defaultType2Kw(plugs: EvPlug[], fallback: number | null = null): number | null {
  let type2: number | null = null;
  let any: number | null = fallback;
  for (const p of plugs) {
    if (p.kw == null) continue;
    if (any == null || p.kw > any) any = p.kw;
    if ((p.id === "type2-socket" || p.id === "type2-tethered") && (type2 == null || p.kw > type2)) type2 = p.kw;
  }
  return type2 ?? any;
}

export function plugsLabel(plugs: EvPlug[]): string {
  return plugs
    .map((p) => {
      const name = EV_PLUG_LABEL[p.id];
      const count = `${p.n} × ${name}`;
      return p.kw ? `${count} ${Math.round(p.kw * 10) / 10} kW` : count;
    })
    .join(" · ");
}

export function type2Count(plugs: EvPlug[]): number {
  return plugs.filter((p) => p.id === "type2-socket" || p.id === "type2-tethered").reduce((n, p) => n + p.n, 0);
}
