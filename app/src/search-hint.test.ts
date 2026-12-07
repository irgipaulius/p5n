import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { SEARCH_PLACEHOLDER } from "./search-hint.ts";

describe("search placeholder", () => {
  it("says what you can search for and that it is limited to the map in view", () => {
    assert.match(SEARCH_PLACEHOLDER, /name/i);
    assert.match(SEARCH_PLACEHOLDER, /city/i);
    assert.match(SEARCH_PLACEHOLDER, /this area/i);
  });
  it("is short enough not to be cut off on a 360 px phone", () => {
    assert.ok(SEARCH_PLACEHOLDER.length <= 30, `${SEARCH_PLACEHOLDER.length} characters`);
  });
  it("is what the search box actually uses", () => {
    const app = readFileSync(new URL("./App.ts", import.meta.url), "utf8");
    assert.match(app, /placeholder="\$\{SEARCH_PLACEHOLDER\}"/);
    assert.doesNotMatch(app, /placeholder="Search in this area/);
  });
});
