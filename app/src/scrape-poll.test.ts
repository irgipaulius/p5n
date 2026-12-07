import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SCRAPE_POLL_MS, shouldPollScrape } from "./scrape-poll.ts";

describe("scraper panel polling", () => {
  it("does not poll on a phone while the panel is closed", () => {
    assert.equal(shouldPollScrape({ tabHidden: false, phone: true, panelOpen: false }), false);
  });
  it("polls on a phone once the panel is open", () => {
    assert.equal(shouldPollScrape({ tabHidden: false, phone: true, panelOpen: true }), true);
  });
  it("polls on desktop, where the panel is always shown", () => {
    assert.equal(shouldPollScrape({ tabHidden: false, phone: false, panelOpen: false }), true);
  });
  it("never polls a hidden tab", () => {
    assert.equal(shouldPollScrape({ tabHidden: true, phone: false, panelOpen: true }), false);
  });
  it("is not more often than every ten seconds", () => {
    assert.ok(SCRAPE_POLL_MS >= 10_000);
  });
});
