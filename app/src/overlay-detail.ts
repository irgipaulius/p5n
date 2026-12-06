/**
 * Detail card for map-overlay features (EV chargers today). Uses the same markup
 * and classes as the spot card, so it looks and swipes the same. Each layer only
 * supplies a presenter that says what to show.
 */
import type { OverlayFeature } from "../../shared/overlays";
import { ICON_EXTERNAL, ICON_GMAPS, ICON_WAZE, actionLink, escapeHtml, fact, googleMapsUrl, wazeUrl } from "./detail-parts";

export type OverlayNote = { tone: "warn" | "ok"; text: string };
export type OverlayLink = { id: string; label: string; href: string };

export interface OverlayPresenter {
  icon(f: OverlayFeature): string;
  meta(f: OverlayFeature): string;
  notes(f: OverlayFeature): OverlayNote[];
  facts(f: OverlayFeature): Array<[icon: string, label: string, value: string]>;
  /** Links to the exact record/pin at its sources. */
  links(f: OverlayFeature): OverlayLink[];
  attribution(f: OverlayFeature): string;
}

export function renderOverlayDetail(f: OverlayFeature, p: OverlayPresenter): string {
  const notes = p
    .notes(f)
    .map((n) => `<p class="overlay-note overlay-note-${n.tone}">${escapeHtml(n.text)}</p>`)
    .join("");
  const links = p.links(f).map((l) => actionLink(l.id, l.href, l.label, ICON_EXTERNAL)).join("");
  return `<div class="detail-grab" aria-hidden="true"></div>
  <header class="detail-head">
    <div class="detail-title-row">
      <span class="detail-type-icon">${p.icon(f)}</span>
      <div>
        <h2>${escapeHtml(f.title)}</h2>
        <p class="detail-meta">${escapeHtml(p.meta(f))}</p>
      </div>
    </div>
    <button class="btn-icon" id="btn-close-detail" type="button">✕</button>
  </header>
  <div class="detail-actions">
    ${actionLink("btn-gmaps", googleMapsUrl(f.lat, f.lng), "Google Maps", ICON_GMAPS)}
    ${actionLink("btn-waze", wazeUrl(f.lat, f.lng), "Waze", ICON_WAZE)}
    ${links}
  </div>
  <div class="detail-body">
    ${notes}
    <div class="fact-grid">${p.facts(f).map(([icon, label, value]) => fact(icon, label, value)).join("")}</div>
    <p class="overlay-attribution muted">${escapeHtml(p.attribution(f))}</p>
  </div>`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2025-04-07" -> "7 Apr 2025". */
export function shortDate(iso: string | null | undefined): string {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "";
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}
