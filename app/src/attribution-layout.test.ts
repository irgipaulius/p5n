import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

describe("map credits on phones", () => {
  it("stay clear of the scraper button", () => {
    const button = css.match(/\.float-admin-toggle\s*\{[^}]*?left:\s*(\d+)px/);
    assert.ok(button, "mobile .float-admin-toggle left offset not found");
    const rule = css.match(/\.maplibregl-ctrl-attrib\.maplibregl-compact\s*\{\s*max-width:\s*calc\(100vw - (\d+)px\)/);
    assert.ok(rule, "credits have no phone max-width");
    // Credits are anchored right with a 10px margin; the button is 44px wide.
    assert.ok(Number(rule[1]) >= Number(button[1]) + 44 + 10 + 10, "credits can still reach the button");
  });
});
