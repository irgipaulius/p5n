import { EV_FLAG_NOT_IN_REGISTER, EV_SOURCE_ES_OFFICIAL, EV_SOURCE_LABELS, EV_SOURCE_OCM } from "../../shared/ev-chargers";
import type { OverlayFeature } from "../../shared/overlays";
import { shortDate, type OverlayLink, type OverlayNote, type OverlayPresenter } from "./overlay-detail";

function boltIcon(fill: string, ring: string, bolt = "#f8fafc", size = 28): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="10.4" fill="${fill}" stroke="${ring}" stroke-width="1.8"/>
    <path fill="${bolt}" d="M13.2 4.5 6.8 13.2h4.1l-1.2 6.3 7.2-9.6h-4.2z"/>
  </svg>`;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const unverified = (f: OverlayFeature) => f.flags?.includes(EV_FLAG_NOT_IN_REGISTER) ?? false;

function kwText(kw: unknown): string {
  return typeof kw === "number" && kw > 0 ? `${Math.round(kw * 10) / 10} kW` : "";
}

export const evChargerPresenter: OverlayPresenter = {
  icon: (f) => (unverified(f) ? boltIcon("#1e293b", "#fbbf24", "#fbbf24") : boltIcon("#14b8a6", "#0f172a")),

  meta(f) {
    const parts = [str(f.props.operator), kwText(f.props.kw)].filter(Boolean);
    return parts.length ? parts.join(" · ") : "EV charger";
  },

  notes(f): OverlayNote[] {
    if (unverified(f)) {
      const verified = shortDate(str(f.props.verified));
      const updated = shortDate(f.updated);
      const when = verified
        ? `Last verified on Open Charge Map: ${verified}.`
        : updated
          ? `Never verified on Open Charge Map; last updated ${updated}.`
          : "Never verified on Open Charge Map.";
      return [{ tone: "warn", text: `Not in Spain's official charger register. ${when}` }];
    }
    if (f.source === EV_SOURCE_ES_OFFICIAL) {
      const when = shortDate(f.updated);
      return [{ tone: "ok", text: `In Spain's official charger register${when ? ` · updated ${when}` : ""}.` }];
    }
    return [];
  },

  facts(f) {
    const p = f.props;
    const connectors = typeof p.connectors === "number" ? `${p.connectors} × Type 2` : "";
    const others = list(p.plugs).filter((x) => x !== "Type 2");
    const lastChecked = f.source === EV_SOURCE_OCM ? shortDate(str(p.verified) || f.updated) : "";
    return [
      ["⚡", "Power", kwText(p.kw)],
      ["🔌", "Connectors", connectors + (others.length ? ` · also ${others.join(", ")}` : "")],
      ["🕑", "Hours", str(p.hours)],
      ["💳", "Pay with", list(p.pay).join(", ")],
      ["🔓", "Access", str(p.access)],
      ["📍", "Address", str(p.address)],
      ["🗂", "Source", EV_SOURCE_LABELS[f.source] ?? f.source],
      ["✔", "Last verified", f.source === EV_SOURCE_OCM && !unverified(f) ? lastChecked : ""],
    ];
  },

  links(f): OverlayLink[] {
    const out: OverlayLink[] = [];
    const seen = new Set<string>();
    for (const [source, url] of [[f.source, f.url] as const, ...(f.also ?? []).map((a) => [a.source, a.url] as const)]) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({ id: `btn-src-${source}`, label: source === EV_SOURCE_OCM ? "Open Charge Map" : (EV_SOURCE_LABELS[source] ?? source), href: url });
    }
    return out;
  },

  attribution(f) {
    const sources = new Set([f.source, ...(f.also ?? []).map((a) => a.source)]);
    const parts: string[] = [];
    if (sources.has(EV_SOURCE_ES_OFFICIAL)) parts.push("DGT/MITECO (CC BY)");
    if (sources.has(EV_SOURCE_OCM)) parts.push("Open Charge Map (CC BY 4.0)");
    return parts.length ? `Data: ${parts.join(" · ")}` : "";
  },
};
