import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

function vars(block: string): Set<string> {
  return new Set([...block.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]));
}

describe("page chrome follows the map", () => {
  const dark = css.match(/^:root\s*\{([^}]*)\}/m)?.[1];
  const light = css.match(/^:root\[data-chrome="light"\]\s*\{([^}]*)\}/m)?.[1];

  it("has a light variant that restyles every colour the dark one sets", () => {
    assert.ok(dark, "dark :root block not found");
    assert.ok(light, 'light :root[data-chrome="light"] block not found');
    const missing = [...vars(dark)].filter((v) => !vars(light).has(v));
    assert.deepEqual(missing, [], "dark-only variables would stay dark on the street and topo maps");
  });

  it("switches the browser's own controls to light too", () => {
    assert.match(light ?? "", /color-scheme:\s*light/);
  });
});
