import { DOMParser } from "linkedom";
globalThis.DOMParser = DOMParser;

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeSvg } from "../src/svg.js";
import { buildAll } from "../src/builder.js";
import { buildExportFiles } from "../src/exporters.js";
import { DEFAULTS } from "../src/defaults.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const svg = fs.readFileSync(path.join(__dirname, "../examples/logo.svg"), "utf8");
const cfg = { ...DEFAULTS, splitEnabled: process.argv.includes("--split") };
console.log("parse+analyze...");
const t0 = performance.now();
const a = analyzeSvg(svg, cfg);
console.log("parts:", a.parts.length, "scale:", a.scale.toFixed(6), "ref:", a.referenceHeight.toFixed(3), a.referenceSource);
console.log("bounds:", a.bounds.width.toFixed(1), "x", a.bounds.height.toFixed(1), "mm");
for (const p of a.parts) console.log(" ", p.label.padEnd(16), p.bbox.width.toFixed(1), "x", p.bbox.height.toFixed(1), "holes paths:", p.paths.length);
console.log("analyze ms:", (performance.now() - t0).toFixed(0));
console.log("build...", "split=", cfg.splitEnabled);
const t1 = performance.now();
const m = await buildAll(a.parts, cfg, (p) => { if (p.index % 10 === 0) console.log("  ", p.message); });
console.log("build ms:", (performance.now() - t1).toFixed(0));
console.log("stats:", m.stats, "warnings:", m.warnings.length);
for (const p of m.parts) {
  console.log(" ", p.label.padEnd(16), "pieces", p.pieces.length, "tri", p.stats.triangles, "size", p.geometryBounds.width.toFixed(0), p.geometryBounds.height.toFixed(0), p.geometryBounds.depth.toFixed(0), "warn", p.warnings.length);
  for (const w of p.warnings) console.log("     !", w);
}
const files = buildExportFiles(m, cfg, { sourceName: "logo.svg", scale: a.scale, referenceHeight: a.referenceHeight });
console.log("export files:", Object.keys(files).length);
for (const [name, data] of Object.entries(files)) {
  if (name.endsWith(".obj")) {
    const txt = new TextDecoder().decode(data);
    const vs = (txt.match(/^v /gm) || []).length;
    const fs2 = (txt.match(/^f /gm) || []).length;
    console.log(" ", name, (data.length/1024).toFixed(0)+" KB", "v="+vs, "f="+fs2);
  } else {
    console.log(" ", name, (data.length/1024).toFixed(1)+" KB");
  }
}
