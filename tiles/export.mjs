#!/usr/bin/env node
/**
 * Export slim places from local SQLite → GeoJSONSeq for tippecanoe.
 * Usage: node export.mjs [--db ../exports/p5n.sqlite]
 */
import { execSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dir, "out");
mkdirSync(outDir, { recursive: true });

const dbArg = process.argv.find((a) => a.startsWith("--db="));
const dbPath = dbArg ? dbArg.slice("--db=".length) : join(__dir, "..", "exports", "p5n.sqlite");
const outFile = join(outDir, "pins.geojsonseq");

if (!existsSync(dbPath)) {
  console.error(`SQLite database not found: ${dbPath}`);
  console.error("Import first: sqlite3 exports/p5n.sqlite < exports/p5n-full.sql");
  process.exit(1);
}

console.log(`Exporting places from ${dbPath}…`);

let rows;
try {
  const raw = execSync(
    `sqlite3 "${dbPath}" -json "SELECT place_id, lat, lng, type FROM places WHERE lat IS NOT NULL"`,
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  rows = JSON.parse(raw || "[]");
} catch (err) {
  console.error("SQLite export failed.");
  console.error(err.message);
  process.exit(1);
}

const TYPE_MAP = {
  C: 1, F: 2, P: 3, PN: 4, PJ: 5, OR: 6, AR: 7, AC: 8, ACC_PR: 9, PSS: 10, SF: 11, E: 12,
  APN: 13, ACC_G: 14, ACC_P: 15, ASS: 16, DS: 17,
};

const ws = createWriteStream(outFile);
let count = 0;
for (const row of rows) {
  const t = TYPE_MAP[row.type] ?? 3;
  const feature = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [row.lng, row.lat] },
    properties: {
      id: String(row.place_id),
      t,
    },
  };
  ws.write(JSON.stringify(feature) + "\n");
  count += 1;
}
ws.end();

console.log(`Wrote ${count} features → ${outFile}`);
