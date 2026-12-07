import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyState } from "./empty-state.ts";

const base = { spotsFiltered: false, spotsShown: null, evOn: false, evTotal: 0, evShown: 0 };

describe("empty map state", () => {
  it("is silent when nothing is filtered", () => {
    assert.equal(emptyState(base), null);
    assert.equal(emptyState({ ...base, spotsShown: 0 }), null, "an empty area without filters is not a filter problem");
  });
  it("offers to clear spot filters when they match nothing", () => {
    const s = emptyState({ ...base, spotsFiltered: true, spotsShown: 0 });
    assert.equal(s?.kind, "spots");
    assert.equal(s?.action, "Clear filters");
  });
  it("waits while a search is running or has results", () => {
    assert.equal(emptyState({ ...base, spotsFiltered: true, spotsShown: null }), null);
    assert.equal(emptyState({ ...base, spotsFiltered: true, spotsShown: 3 }), null);
  });
  it("says chargers were filtered out when some loaded but none are shown", () => {
    const s = emptyState({ ...base, evOn: true, evTotal: 12, evShown: 0 });
    assert.equal(s?.kind, "ev");
    assert.match(s!.message, /No chargers match/);
  });
  it("does not blame filters when no chargers loaded at all or some are shown", () => {
    assert.equal(emptyState({ ...base, evOn: true, evTotal: 0, evShown: 0 }), null);
    assert.equal(emptyState({ ...base, evOn: true, evTotal: 12, evShown: 2 }), null);
    assert.equal(emptyState({ ...base, evOn: false, evTotal: 12, evShown: 0 }), null);
  });
  it("shows the spot message first when both are empty", () => {
    assert.equal(emptyState({ spotsFiltered: true, spotsShown: 0, evOn: true, evTotal: 4, evShown: 0 })?.kind, "spots");
  });
});
