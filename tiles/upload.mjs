#!/usr/bin/env node
/** Upload baked tiles + manifest to R2. */
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dir, "out");
const manifest = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf8"));
const pmtiles = join(outDir, manifest.file);

console.log(`Uploading ${manifest.file} (${manifest.bytes} bytes)…`);
execSync(`npx wrangler r2 object put p5n-tiles/${manifest.file} --file=${pmtiles} --remote`, {
  cwd: join(__dir, ".."),
  stdio: "inherit",
});
execSync(`npx wrangler r2 object put p5n-tiles/manifest.json --file=${join(outDir, "manifest.json")} --remote`, {
  cwd: join(__dir, ".."),
  stdio: "inherit",
});

console.log(`\nPublished ${manifest.file} (${manifest.place_count} places) to p5n-tiles`);
