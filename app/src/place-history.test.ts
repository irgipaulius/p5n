import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { closePlaceEntry, openPlaceEntry } from "./place-history.ts";

/** A tiny model of the browser's session history. */
function fakeHistory(start = "/") {
  const entries: Array<{ state: unknown; url: string }> = [{ state: null, url: start }];
  let i = 0;
  return {
    entries,
    get state() { return entries[i].state; },
    get url() { return entries[i].url; },
    get index() { return i; },
    pushState(state: unknown, _t: string, url: string) { entries.splice(i + 1); entries.push({ state, url }); i++; },
    replaceState(state: unknown, _t: string, url: string) { entries[i] = { state, url }; },
    back() { if (i > 0) i--; },
  };
}
const idOf = (url: string) => url.match(/^\/(\d+)$/)?.[1] ?? null;

describe("spot card history", () => {
  it("closing a card replaces the entry, so Back does not reopen it", () => {
    const h = fakeHistory();
    openPlaceEntry(h, idOf(h.url), "62513");
    assert.equal(h.url, "/62513");
    assert.equal(h.entries.length, 2);
    closePlaceEntry(h, idOf(h.url));
    assert.equal(h.url, "/");
    assert.equal(h.entries.length, 2, "close must not push");
    h.back();
    assert.equal(h.url, "/", "Back lands on the map, not on the closed card");
  });

  it("opening Back-then-forward still works for an open card", () => {
    const h = fakeHistory();
    openPlaceEntry(h, null, "1");
    h.back();
    assert.equal(h.url, "/");
  });

  it("does not stack entries when opening and closing cards repeatedly", () => {
    const h = fakeHistory();
    for (const id of ["1", "2", "3", "4"]) {
      openPlaceEntry(h, idOf(h.url), id);
      closePlaceEntry(h, idOf(h.url));
    }
    assert.equal(h.entries.length, 2);
  });

  it("opening a different card while one is open adds an entry so Back returns to the first", () => {
    const h = fakeHistory();
    openPlaceEntry(h, null, "1");
    openPlaceEntry(h, "1", "2");
    assert.equal(h.entries.length, 3);
    h.back();
    assert.equal(h.url, "/1");
  });

  it("does nothing when closing with no place in the URL or reopening the same place", () => {
    const h = fakeHistory();
    closePlaceEntry(h, null);
    assert.equal(h.entries.length, 1);
    openPlaceEntry(h, "5", "5");
    assert.equal(h.entries.length, 1);
  });
});
