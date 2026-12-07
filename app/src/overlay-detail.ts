/**
 * Detail card for map-overlay features (EV chargers today). Uses the same markup
 * and classes as the spot card, so it looks and swipes the same. Each layer only
 * supplies a presenter that says what to show.
 */
import type { OverlayFeature } from "../../shared/overlays";
import { ICON_EXTERNAL, ICON_GMAPS, ICON_WAZE, actionLink, escapeHtml, fact, googleMapsUrl, wazeUrl } from "./detail-parts";

/** Phones, portrait or sideways. Keep in step with the matching rules in styles.css. */
export const COMPACT_CARD_QUERY = "(max-width: 640px), (orientation: landscape) and (max-height: 500px)";

export type OverlayNote = { tone: "warn" | "ok"; text: string };
export type OverlayLink = { id: string; label: string; href: string };

export interface OverlayPresenter {
  icon(f: OverlayFeature): string;
  meta(f: OverlayFeature): string;
  notes(f: OverlayFeature): OverlayNote[];
  facts(f: OverlayFeature): Array<[icon: string, label: string, value: string]>;
  /** Labels of facts that matter less; phones fold them under "More details". */
  secondaryFacts?: readonly string[];
  /** Links to the exact record/pin at its sources. */
  links(f: OverlayFeature): OverlayLink[];
  attribution(f: OverlayFeature): string;
}

/**
 * Main facts in a grid; the secondary ones in a <details> that is open by default.
 * Phones close it (see App) so the card stays short; elsewhere it looks like one grid.
 */
export function factsHtml(
  facts: Array<[icon: string, label: string, value: string]>,
  secondary: readonly string[],
): string {
  const grid = (list: typeof facts) => `<div class="fact-grid">${list.map(([i, l, v]) => fact(i, l, v)).join("")}</div>`;
  const shown = facts.filter(([, , v]) => v);
  const main = shown.filter(([, l]) => !secondary.includes(l));
  const more = shown.filter(([, l]) => secondary.includes(l));
  if (!more.length) return grid(main);
  return `${main.length ? grid(main) : ""}<details class="fact-more" open><summary>More details</summary>${grid(more)}</details>`;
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
    ${factsHtml(p.facts(f), p.secondaryFacts ?? [])}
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
