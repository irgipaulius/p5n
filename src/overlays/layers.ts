/**
 * Overlay layer registry. To add a source to a layer, write an adapter in sources/
 * (or publish a backend snapshot and use snapshotSource) and list it here.
 * To add a layer, add its client meta to OVERLAY_LAYERS in shared/overlays.ts and an entry here.
 */
import { EV_FLAG_NOT_IN_REGISTER, EV_LAYER_ID, EV_SOURCE_ES_OFFICIAL } from "../../shared/ev-chargers";
import { OVERLAY_LAYERS } from "../../shared/overlays";
import type { OverlayLayer } from "./engine";
import { ocmChargers } from "./sources/ocm-chargers";
import { snapshotSource } from "./sources/snapshot";

export const LAYERS: Record<string, OverlayLayer> = {
  [EV_LAYER_ID]: {
    ...OVERLAY_LAYERS[EV_LAYER_ID],
    sources: [snapshotSource(EV_SOURCE_ES_OFFICIAL, { authoritativeFor: ["ES"] }), ocmChargers],
    dedupe: { radiusM: 50, nameRadiusM: 200 },
    missingFlag: EV_FLAG_NOT_IN_REGISTER,
    cacheTtlSeconds: 6 * 60 * 60,
    version: 3,
  },
};
