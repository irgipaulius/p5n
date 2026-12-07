import { EV_DEFAULT_PLUGS, isEvPlugId, type EvPlugId } from "../../../shared/ev-chargers";
import type { OverlayFeature } from "../../../shared/overlays";

export const EV_PLUGS_KEY = "p5n:ev-chargers:plugs";

export const HIDDEN_EV_OPERATORS_KEY = "p5n:ev-chargers:hide-networks";
export const EV_NETWORK_MODE_KEY = "p5n:ev-chargers:network-mode";

export type NetworkMode = "hide" | "only";

export type OperatorChip = { key: string; label: string };

export function operatorText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** First word of an operator name, lowercased — "ACCIONA Recarga" and "Acciona" share "acciona". */
export function operatorNetworkKey(name: string): string {
  const word = name.trim().split(/[\s/,]+/)[0] ?? "";
  return word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** True when this charger's operator matches a hidden network (substring or the same first word). */
export function operatorIsHidden(operator: unknown, hidden: readonly string[]): boolean {
  const op = operatorText(operator);
  if (!op || !hidden.length) return false;
  const opLc = op.toLowerCase();
  const opKey = operatorNetworkKey(op);
  return hidden.some((h) => {
    const needle = h.trim().toLowerCase();
    if (!needle) return false;
    if (opLc.includes(needle) || needle.includes(opLc)) return true;
    const key = operatorNetworkKey(h);
    return opKey !== "" && key !== "" && opKey === key;
  });
}

/** One chip per network, keeping hidden ones even if they are not in the current tiles. */
export function operatorChips(features: OverlayFeature[], hidden: readonly string[] = []): OperatorChip[] {
  const byKey = new Map<string, Map<string, number>>();
  const add = (name: string) => {
    const key = operatorNetworkKey(name);
    if (!key) return;
    let counts = byKey.get(key);
    if (!counts) {
      counts = new Map();
      byKey.set(key, counts);
    }
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  for (const f of features) {
    const name = operatorText(f.props.operator);
    if (name) add(name);
  }
  for (const h of hidden) {
    const name = h.trim();
    if (name) add(name);
  }
  const chips: OperatorChip[] = [];
  for (const [key, counts] of byKey) {
    const names = [...counts.entries()].sort((a, b) => {
      const aKey = a[0] === key ? 1 : 0;
      const bKey = b[0] === key ? 1 : 0;
      return aKey - bKey || b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]);
    });
    const raw = names[0][0];
    const label = raw.toLowerCase() === key ? key.charAt(0).toUpperCase() + key.slice(1) : raw;
    chips.push({ key, label });
  }
  return chips.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
}

type SimpleStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): SimpleStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadHiddenOperators(storage: Pick<Storage, "getItem"> | null = defaultStorage()): string[] {
  try {
    const raw = storage?.getItem(HIDDEN_EV_OPERATORS_KEY);
    if (!raw) return [];
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value) || !value.every((x) => typeof x === "string")) return [];
    return [...new Set(value.map((s) => operatorNetworkKey(s) || s.trim().toLowerCase()).filter(Boolean))];
  } catch {
    return [];
  }
}

export function saveHiddenOperators(hidden: readonly string[], storage: Pick<Storage, "setItem"> | null = defaultStorage()): void {
  try {
    const keys = [...new Set(hidden.map((s) => operatorNetworkKey(s) || s.trim().toLowerCase()).filter(Boolean))];
    storage?.setItem(HIDDEN_EV_OPERATORS_KEY, JSON.stringify(keys));
  } catch {
    /* private mode or missing storage */
  }
}

/** True when this charger should be dropped by the network filter. An empty selection means no filter. */
export function operatorIsFiltered(operator: unknown, selected: readonly string[], mode: NetworkMode = "hide"): boolean {
  if (!selected.length) return false;
  const matches = operatorIsHidden(operator, selected);
  return mode === "hide" ? matches : !matches;
}

export function visibleOverlayFeatures(
  features: OverlayFeature[],
  selected: readonly string[],
  mode: NetworkMode = "hide",
): OverlayFeature[] {
  if (!selected.length) return features;
  return features.filter((f) => !operatorIsFiltered(f.props.operator, selected, mode));
}

export function loadNetworkMode(storage: Pick<Storage, "getItem"> | null = defaultStorage()): NetworkMode {
  try {
    return storage?.getItem(EV_NETWORK_MODE_KEY) === "only" ? "only" : "hide";
  } catch {
    return "hide";
  }
}

export function saveNetworkMode(mode: NetworkMode, storage: Pick<Storage, "setItem"> | null = defaultStorage()): void {
  try {
    storage?.setItem(EV_NETWORK_MODE_KEY, mode === "only" ? "only" : "hide");
  } catch {
    /* private mode or missing storage */
  }
}

export function loadSelectedPlugs(storage: Pick<Storage, "getItem"> | null = defaultStorage()): EvPlugId[] {
  try {
    const raw = storage?.getItem(EV_PLUGS_KEY);
    if (!raw) return [...EV_DEFAULT_PLUGS];
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value) || !value.every((x) => typeof x === "string" && isEvPlugId(x))) return [...EV_DEFAULT_PLUGS];
    return [...new Set(value)];
  } catch {
    return [...EV_DEFAULT_PLUGS];
  }
}

export function saveSelectedPlugs(ids: readonly string[], storage: Pick<Storage, "setItem"> | null = defaultStorage()): void {
  try {
    storage?.setItem(EV_PLUGS_KEY, JSON.stringify(ids.filter((id) => isEvPlugId(id))));
  } catch {
    /* private mode or missing storage */
  }
}
