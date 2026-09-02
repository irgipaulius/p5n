#!/usr/bin/env node
/**
 * Bake pins.geojsonseq → pins.pmtiles via tippecanoe.
 * Requires tippecanoe installed: brew install tippecanoe
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const inFile = join(__dir, "out", "pins.geojsonseq");
const outDir = join(__dir, "out");

if (!existsSync(inFile)) {
  console.error("Missing pins.geojsonseq — run: npm run export");
  process.exit(1);
}

const version = Date.now();
const outFile = join(outDir, `pins-v${version}.pmtiles`);

console.log("Running tippecanoe (cluster-preserving heatmap LOD)…");
execSync(
  [
    "tippecanoe",
    "-o", outFile,
    "--minimum-zoom=0",
    "--maximum-zoom=14",
    "-l", "pins",
    "-r1",
    "--cluster-densest-as-needed",
    "--cluster-distance=10",
    "--cluster-maxzoom=8",
    "--no-feature-limit",
    "--no-tile-size-limit",
    "--extend-zooms-if-still-dropping",
    "--drop-densest-as-needed",
    "--include=id",
    "--include=t",
    "--force",
    inFile,
  ].join(" "),
  { stdio: "inherit" },
);

const bytes = statSync(outFile).size;
const featureCount = readFileSync(inFile, "utf8").trim().split("\n").filter(Boolean).length;
const pmtilesHeader = readFileSync(outFile);
const headerMaxZoom = pmtilesHeader[101] ?? 14;
const maxZoom = detectNativeMaxZoom(outFile, headerMaxZoom);

const file = `pins-v${version}.pmtiles`;
const manifest = {
  version,
  built_at: new Date().toISOString(),
  place_count: featureCount,
  bytes,
  file,
  r2_key: file,
  max_zoom: maxZoom,
  grid_cells: 0,
  tile_count: 0,
};

writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`Baked ${featureCount} pins → ${outFile} (${(bytes / 1024 / 1024).toFixed(2)} MB, native z0–z${maxZoom})`);
console.log("Upload to R2:");
console.log(`  wrangler r2 object put p5n-tiles/pins-v${version}.pmtiles --file=${outFile}`);
console.log(`  wrangler r2 object put p5n-tiles/manifest.json --file=${join(outDir, "manifest.json")}`);

/** Highest zoom with native tiles at a dense probe point (header max can exceed pyramid). */
function detectNativeMaxZoom(pmtilesPath, headerMax) {
  const lng = 10.5;
  const lat = 47.5;
  for (let z = headerMax; z >= 0; z--) {
    const n = 2 ** z;
    const x = Math.floor((n * (lng + 180)) / 360);
    const y = Math.floor((n * (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI)) / 2);
    try {
      const out = execSync(`tippecanoe-decode -c "${pmtilesPath}" ${z} ${x} ${y} 2>&1`, {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });
      if (!out.includes("using tile")) return z;
    } catch {
      /* try lower */
    }
  }
  return 9;
}
