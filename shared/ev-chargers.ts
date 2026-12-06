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
