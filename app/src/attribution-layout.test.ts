import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

describe("map credits on phones", () => {
  it("stay clear of the scraper button", () => {
    const button = css.match(/\.float-admin-toggle\s*\{[^}]*?left:\s*(\d+)px/);
    assert.ok(button, "mobile .float-admin-toggle left offset not found");
    const rule = css.match(/\.maplibregl-ctrl-attrib\.maplibregl-compact\s*\{\s*box-sizing:\s*border-box;\s*max-width:\s*calc\(100vw - (\d+)px\)/);
    assert.ok(rule, "credits have no border-box phone max-width (padding would push them back over the button)");
    // Credits are anchored right with a 10px margin; the button is 44px wide.
    assert.ok(Number(rule[1]) >= Number(button[1]) + 44 + 10 + 10, "credits can still reach the button");
  });
});

describe("spot card on a phone held sideways", () => {
  const rule = css.match(/@media \(orientation: landscape\) and \(max-height: (\d+)px\)\s*\{([\s\S]*?)\n\}\n/);
  it("has its own layout for short landscape screens", () => {
    assert.ok(rule, "no landscape media rule");
    assert.ok(Number(rule[1]) >= 430, "must cover landscape phones (up to ~430 px tall)");
  });
  it("is a side panel, not a full-width sheet", () => {
    const body = rule![2];
    assert.match(body, /\.float-detail\s*\{[^}]*top:\s*\d+px/);
    assert.match(body, /width:\s*min\(\d+px,\s*\d+vw\)/);
    assert.match(body, /\.float-detail\.open\s*\{[^}]*max-height:\s*none/, "must beat the 72vh cap");
  });
  it("shrinks the photo so the title stays on screen", () => {
    assert.match(rule![2], /\.photo-carousel\s*\{[^}]*height:\s*\d+vh/);
  });
});
