import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { OverlayFeature } from "../../shared/overlays.ts";
import { evChargerPresenter } from "./ev-charger-detail.ts";
import { readFileSync } from "node:fs";
import { COMPACT_CARD_QUERY, factsHtml, renderOverlayDetail, shortDate } from "./overlay-detail.ts";

const zacatin: OverlayFeature = {
  id: "ocm:213037",
  source: "ocm",
  lat: 37.35225702253645,
  lng: -5.846770584155763,
  title: "E.S. Zacatín",
  url: "https://map.openchargemap.io/?id=213037",
  updated: "2022-09-14",
  country: "ES",
  props: { kw: 22, connectors: 2, operator: null, access: "Public — pay at location", verified: "2022-09-14", plugs: [{ id: "type2-socket", n: 2, kw: 22 }] },
  flags: ["not-in-register"],
};

const mercadona: OverlayFeature = {
  id: "es-official-chargers:2024001845",
  source: "es-official-chargers",
  lat: 37.33838,
  lng: -5.8509,
  title: "Mercadona <Alcalá>",
  url: null,
  updated: "2025-04-07",
  country: "ES",
  props: { kw: 22, connectors: 2, operator: "Iberdrola", hours: "Mon–Fri 09:00–21:30 · closed Sat–Sun", pay: ["App", "RFID card"], plugs: [{ id: "type2-socket", n: 2, kw: 22 }, { id: "ccs2", n: 2, kw: 150 }], address: "Duquesa De Talavera, 56, Alcalá de Guadaíra" },
  also: [{ source: "ocm", id: "ocm:205154", url: "https://map.openchargemap.io/?id=205154", title: "Mercadona Alcalá de Guadaíra" }],
};

const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));

describe("EV charger detail card", () => {
  it("flags an Open Charge Map-only charger in Spain with its last verified date and exact pins", () => {
    const html = renderOverlayDetail(zacatin, evChargerPresenter);
    assert.match(html, /class="detail-head"/);
    assert.match(html, /overlay-note-warn">Not in Spain&#39;s official charger register|overlay-note-warn">Not in Spain's official charger register/);
    assert.match(html, /Last verified on Open Charge Map: 14 Sep 2022/);
    assert.deepEqual(hrefs(html), [
      "https://www.google.com/maps/search/?api=1&query=37.35225702253645,-5.846770584155763",
      "https://waze.com/ul?ll=37.35225702253645,-5.846770584155763&navigate=yes",
      "https://map.openchargemap.io/?id=213037",
    ]);
  });

  it("shows an official charger with register note, hours, pay and the merged OCM pin, and escapes text", () => {
    const html = renderOverlayDetail(mercadona, evChargerPresenter);
    assert.match(html, /<h2>Mercadona &lt;Alcalá&gt;<\/h2>/);
    assert.match(html, /Iberdrola · 22 kW/);
    assert.match(html, /overlay-note-ok">In Spain's official charger register · updated 7 Apr 2025/);
    assert.match(html, /Mon–Fri 09:00–21:30 · closed Sat–Sun/);
    assert.match(html, /App, RFID card/);
    assert.match(html, /2 × Type 2 socket 22 kW · 2 × CCS2 150 kW/);
    assert.match(html, /Data: DGT\/MITECO \(CC BY\) · Open Charge Map \(CC BY 4.0\)/);
    assert.deepEqual(hrefs(html).slice(2), ["https://map.openchargemap.io/?id=205154"], "no official record link exists, so only the merged OCM pin");
  });

  it("says updated, not verified, when Open Charge Map has no verification date", () => {
    const html = renderOverlayDetail({ ...zacatin, updated: "2024-02-01", props: { ...zacatin.props, verified: null } }, evChargerPresenter);
    assert.match(html, /Never verified on Open Charge Map; last updated 1 Feb 2024\./);
  });

  it("formats dates without locale surprises", () => {
    assert.equal(shortDate("2025-04-07"), "7 Apr 2025");
    assert.equal(shortDate(null), "");
  });
});

describe("charger card on a phone: secondary facts fold away", () => {
  const split = (html: string) => {
    const m = html.match(/<details class="fact-more" open>([\s\S]*?)<\/details>/);
    return { more: m?.[1] ?? "", main: html.replace(m?.[0] ?? "", "") };
  };

  it("keeps connectors, hours, pay, access and address visible and folds power, source and last verified", () => {
    const { more, main } = split(renderOverlayDetail(mercadona, evChargerPresenter));
    for (const label of ["Connectors", "Hours", "Pay with", "Address"]) assert.match(main, new RegExp(`>${label}<`), label);
    for (const label of ["Power", "Source"]) {
      assert.match(more, new RegExp(`>${label}<`), label);
      assert.doesNotMatch(main, new RegExp(`fact-label">${label}<`), `${label} should not stay in the main grid`);
    }
    assert.match(more, /summary>More details</);
  });

  it("is open by default, so large screens show everything with no click", () => {
    assert.match(renderOverlayDetail(zacatin, evChargerPresenter), /<details class="fact-more" open>/);
  });

  it("adds no fold when there is nothing secondary to hide", () => {
    assert.doesNotMatch(factsHtml([["⚡", "Power", "22 kW"]], []), /details/);
    assert.doesNotMatch(factsHtml([["⚡", "Power", ""]], ["Power"]), /details/, "an empty fact is dropped, not folded");
  });

  it("uses the same phone definition in the stylesheet as in the code", () => {
    const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    assert.ok(css.includes(`@media ${COMPACT_CARD_QUERY} {\n  .fact-more > summary {`), "styles.css fold-out rule must use COMPACT_CARD_QUERY");
  });
});
