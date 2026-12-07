import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const appDir = new URL(".", import.meta.url);
const worker = readFileSync(new URL("../../src/index.ts", import.meta.url), "utf8");

describe("app requests", () => {
  it("only call /api paths the Worker serves", () => {
    const paths = new Set<string>();
    for (const file of readdirSync(appDir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const src = readFileSync(new URL(file, appDir), "utf8");
      for (const m of src.matchAll(/\/api\/[a-z][a-z0-9/-]*/g)) paths.add(m[0].replace(/\/$/, ""));
    }
    assert.ok(paths.size > 0, "found no /api paths to check");
    for (const path of paths) {
      assert.ok(worker.includes(`"${path}"`) || worker.includes(`\`${path}`) || worker.includes(`^\\${path}`) || worker.includes(path.replace(/\//g, "\\/")), `${path} is not routed by the Worker`);
    }
  });
});
