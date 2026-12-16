import { DOMParser } from "linkedom";
globalThis.DOMParser = DOMParser;
import { analyzeSvg } from "../src/svg.js";
import { buildAll } from "../src/builder.js";
import { buildExportFiles, preparedGeometry } from "../src/exporters.js";
import { DEFAULTS } from "../src/defaults.js";

let failures = 0;
function check(name, cond, extra = "") {
  console.log((cond ? "ok  " : "FAIL") + " " + name + (extra ? "  [" + extra + "]" : ""));
  if (!cond) failures++;
}
function cfg(extra = {}) {
  return { ...JSON.parse(JSON.stringify(DEFAULTS)), splitEnabled: false, ...extra };
}

// 1. Einfaches Rechteck mit Kreisloch (evenodd path)
const holeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
  <path d="M10 10 H190 V90 H10 Z M60 30 H140 V70 H60 Z" fill="#222" fill-rule="evenodd"/>
</svg>`;
let a = analyzeSvg(holeSvg, cfg({ scaleMode: "height", targetHeight: 100 }));
check("Loch-SVG: 1 Bauteil", a.parts.length === 1, "parts=" + a.parts.length);
check("Loch-SVG: 2 Pfade (Außen + Loch)", a.parts[0].paths.length === 2, "paths=" + a.parts[0].paths.length);
check("Loch-SVG: 225x100 mm (Gesamthöhe 100)", Math.abs(a.bounds.width - 225) < 0.1 && Math.abs(a.bounds.height - 100) < 0.1, `${a.bounds.width}x${a.bounds.height}`);
let m = await buildAll(a.parts, cfg({ scaleMode: "height", targetHeight: 100 }));
check("Loch-SVG: 3 Teile", m.parts[0].pieces.length === 3);
check("Loch-SVG: Oberplatte vorhanden", m.parts[0].pieces.some(p => p.kind === "top"));
check("Führungsschiene: Default 6x7 mm, eingebettet aus, separat aus", DEFAULTS.ledRailWidth === 6 && DEFAULTS.ledRailHeight === 7 && DEFAULTS.ledRailEnabled === false && DEFAULTS.ledRailSeparateEnabled === false && DEFAULTS.ledRailFloorThickness === 1 && DEFAULTS.ledRailWallThickness === 1.2);
const baseDefault = m.parts[0].pieces.find(p => p.kind === "base");
check("Führungsschiene: Standard-Base Z 0..10 ohne Schiene", Math.abs(baseDefault.geometry.boundingBox.min.z) < 0.01 && Math.abs(baseDefault.geometry.boundingBox.max.z - 10) < 0.01, `${baseDefault.geometry.boundingBox.min.z}..${baseDefault.geometry.boundingBox.max.z}`);
check("Führungsschiene: standardmäßig kein Schienenteil", !m.parts[0].pieces.some(p => p.kind === "rail"));
let mEmbedded = await buildAll(a.parts, cfg({ scaleMode: "height", targetHeight: 100, ledRailEnabled: true }));
const baseEmbedded = mEmbedded.parts[0].pieces.find(p => p.kind === "base");
check("Führungsschiene eingebettet: Base wächst um 7 mm (Z 0..17)", Math.abs(baseEmbedded.geometry.boundingBox.min.z) < 0.01 && Math.abs(baseEmbedded.geometry.boundingBox.max.z - 17) < 0.01, `${baseEmbedded.geometry.boundingBox.min.z}..${baseEmbedded.geometry.boundingBox.max.z}`);
const bbA = baseEmbedded.geometry.boundingBox, bbB = baseDefault.geometry.boundingBox;
check("Führungsschiene: Grundriss kompatibel zum Rahmen", Math.abs(bbA.min.x - bbB.min.x) < 0.01 && Math.abs(bbA.max.x - bbB.max.x) < 0.01 && Math.abs(bbA.min.y - bbB.min.y) < 0.01 && Math.abs(bbA.max.y - bbB.max.y) < 0.01);
let mCustomRail = await buildAll(a.parts, cfg({ scaleMode: "height", targetHeight: 100, ledRailEnabled: true, ledRailWidth: 4, ledRailHeight: 3 }));
const baseCustom = mCustomRail.parts[0].pieces.find(p => p.kind === "base");
check("Führungsschiene: konfigurierbare Höhe (Z 0..13)", Math.abs(baseCustom.geometry.boundingBox.max.z - 13) < 0.01, String(baseCustom.geometry.boundingBox.max.z));
// Separate Führungsschiene: Mittellinie statt Kontur
// I: nur eine gerade Schiene in der Mitte, kein Rechteck-Ring
const iSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <rect x="90" y="50" width="20" height="100" fill="#000"/>
</svg>`;
a = analyzeSvg(iSvg, cfg({ scaleMode: "factor", scaleFactor: 1 }));
let mI = await buildAll(a.parts, cfg({ scaleMode: "factor", scaleFactor: 1, ledRailSeparateEnabled: true }));
const baseI = mI.parts[0].pieces.find(p => p.kind === "base");
const railI = mI.parts[0].pieces.find(p => p.kind === "rail");
check("Separate Führungsschiene: Base bleibt Z 0..10", Math.abs(baseI.geometry.boundingBox.max.z - 10) < 0.01, String(baseI.geometry.boundingBox.max.z));
check("Separate Führungsschiene: Schienenteil vorhanden", !!railI && mI.parts[0].stats.rails === 1);
check("Separate Führungsschiene: montiert Z 10..17", !!railI && Math.abs(railI.geometry.boundingBox.min.z - 10) < 0.01 && Math.abs(railI.geometry.boundingBox.max.z - 17) < 0.01, railI ? `${railI.geometry.boundingBox.min.z}..${railI.geometry.boundingBox.max.z}` : "fehlt");
const railLocal = preparedGeometry(railI, mI.parts[0], { exportLayout: "local" });
check("Separate Führungsschiene: lokaler Export Z 0..7 (druckfertig)", Math.abs(railLocal.boundingBox.min.z) < 0.01 && Math.abs(railLocal.boundingBox.max.z - 7) < 0.01, `${railLocal.boundingBox.min.z}..${railLocal.boundingBox.max.z}`);
const iRailW = railI.geometry.boundingBox.max.x - railI.geometry.boundingBox.min.x;
const iRailH = railI.geometry.boundingBox.max.y - railI.geometry.boundingBox.min.y;
check("I: Führungsschiene ist eine gerade Schiene (Breite ~6 mm, nicht 20 mm)", Math.abs(iRailW - 6) < 0.3 && iRailH > 40 && iRailH < 95, `${iRailW.toFixed(2)} × ${iRailH.toFixed(2)} mm`);
const railPos = railI.geometry.getAttribute("position");
const railZs = new Set();
for (let i = 0; i < railPos.count; i++) railZs.add(Math.round(railPos.getZ(i) * 100) / 100);
check("Separate Führungsschiene: U-Profil (Boden Z 10..11, Wände bis Z 17)", railZs.has(10) && railZs.has(11) && railZs.has(17), [...railZs].sort((a, b) => a - b).join(","));

// O: ein mittiger Kreis-Ring statt zwei Kreise an Außen-/Innenkontur
const oSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <path fill="#000" fill-rule="evenodd" d="M50 0 A50 50 0 1 1 50 100 A50 50 0 1 1 50 0 Z M50 20 A30 30 0 1 0 50 80 A30 30 0 1 0 50 20 Z"/>
</svg>`;
a = analyzeSvg(oSvg, cfg({ scaleMode: "factor", scaleFactor: 1 }));
let mO = await buildAll(a.parts, cfg({ scaleMode: "factor", scaleFactor: 1, ledRailSeparateEnabled: true }));
const railO = mO.parts[0].pieces.find(p => p.kind === "rail");
const oRailW = railO.geometry.boundingBox.max.x - railO.geometry.boundingBox.min.x;
const oRailH = railO.geometry.boundingBox.max.y - railO.geometry.boundingBox.min.y;
check("O: Führungsschiene ist ein mittiger Kreis (Außen-Ø ~86 mm, nicht 100 mm)", Math.abs(oRailW - 86) < 1.5 && Math.abs(oRailH - 86) < 1.5, `${oRailW.toFixed(2)} × ${oRailH.toFixed(2)} mm`);
const oRailTris = railO.geometry.index.count / 3;
check("O: sauberer Ring ohne ausgestanzte Löcher", oRailTris < 5000, `tri=${oRailTris}`);

// 2. Transformationen + use + Kreis + arc
const transformSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 300 200">
  <defs><g id="dot"><circle cx="0" cy="0" r="10"/></g></defs>
  <g transform="translate(50,50) scale(2)">
    <rect x="0" y="0" width="40" height="20" fill="red"/>
    <use xlink:href="#dot" x="60" y="10" fill="blue"/>
  </g>
  <path d="M20 150 A30 30 0 0 1 80 150 L50 180 Z" fill="green"/>
</svg>`;
a = analyzeSvg(transformSvg, cfg({ scaleMode: "factor", scaleFactor: 1 }));
check("Transform-SVG: 3 Bauteile", a.parts.length === 3, "parts=" + a.parts.length);
const dims = a.parts.map(p => `${p.bbox.width.toFixed(1)}x${p.bbox.height.toFixed(1)}`);
check("Transform-SVG: Rechteck 80x40", dims.some(d => d === "80.0x40.0"), dims.join(" | "));
check("Transform-SVG: Kreis 40x40 (scale 2)", dims.some(d => d === "40.0x40.0"), dims.join(" | "));

// 2b. Kompakte Arc-Flags und <symbol>/<use>
const arcSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
  <path d="M10 50 A30 30 0 01100 50 L100 80 L10 80 Z" fill="#000"/>
</svg>`;
a = analyzeSvg(arcSvg, cfg({ scaleMode: "factor", scaleFactor: 1 }));
check("Kompakte Arc-Flags: 1 Bauteil", a.parts.length === 1, "parts=" + a.parts.length);
check("Kompakte Arc-Flags: Breite 90", Math.abs(a.parts[0].bbox.width - 90) < 0.2, a.parts[0].bbox.width.toFixed(2));
const symbolSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <symbol id="sym"><rect x="0" y="0" width="20" height="20"/></symbol>
  <use href="#sym" x="10" y="10"/>
  <use href="#sym" x="50" y="50"/>
</svg>`;
a = analyzeSvg(symbolSvg, cfg({ scaleMode: "factor", scaleFactor: 1 }));
check("Symbol/Use: 2 Bauteile", a.parts.length === 2, "parts=" + a.parts.length);

// 2c. Mehrere Relative Kubiksegmente in einem Kommando
const cubicSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <path d="m10 10 c0 0 10 0 10 10 10 0 20 0 20 10 l0 20 -30 0 z" fill="#000"/>
</svg>`;
a = analyzeSvg(cubicSvg, cfg({ scaleMode: "factor", scaleFactor: 1 }));
check("Mehrfach-Kubik: Breite 30", Math.abs(a.parts[0].bbox.width - 30) < 0.2, a.parts[0].bbox.width.toFixed(2));
check("Mehrfach-Kubik: Höhe 40", Math.abs(a.parts[0].bbox.height - 40) < 0.2, a.parts[0].bbox.height.toFixed(2));

// 3. Farbgruppen
const colorSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect x="0" y="0" width="50" height="50" fill="#f00"/>
  <rect x="60" y="0" width="40" height="50" fill="#00f"/>
  <rect x="0" y="60" width="100" height="40" fill="#f00"/>
</svg>`;
a = analyzeSvg(colorSvg, cfg({ groupMode: "color", scaleMode: "height", targetHeight: 100 }));
check("Farbgruppen: 3 Bauteile (2x rot, 1x blau)", a.parts.length === 3, "parts=" + a.parts.length);

// 4. Split mit kleinen Druckmaß
const bigSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect width="400" height="200"/></svg>`;
a = analyzeSvg(bigSvg, cfg({ scaleMode: "height", targetHeight: 200 }));
m = await buildAll(a.parts, cfg({ scaleMode: "height", targetHeight: 200, splitEnabled: true, maxPrintSize: 120, splitTarget: 110, pinsEnabled: true }), () => {});
check("Split: Rahmen geteilt", m.parts[0].stats.frames > 1, "frames=" + m.parts[0].stats.frames);
check("Split: Base geteilt", m.parts[0].stats.bases > 1, "bases=" + m.parts[0].stats.bases);
check("Split: Stifte vorhanden", m.parts[0].stats.pins > 0, "pins=" + m.parts[0].stats.pins);
let mSplitRail = await buildAll(a.parts, cfg({ scaleMode: "height", targetHeight: 200, splitEnabled: true, maxPrintSize: 120, splitTarget: 110, ledRailSeparateEnabled: true }), () => {});
check("Split: separate Führungsschiene auf geteilte Base-Stücke", mSplitRail.parts[0].stats.rails > 1 && mSplitRail.parts[0].stats.rails <= mSplitRail.parts[0].stats.bases, `rails=${mSplitRail.parts[0].stats.rails} bases=${mSplitRail.parts[0].stats.bases}`);

// 4b. Entwässerungsloch am tiefsten Punkt (auch bei schräger Unterkante)
const slantedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <path d="M10 10 H110 V110 L10 70 Z" fill="#000"/>
</svg>`;
a = analyzeSvg(slantedSvg, cfg({ scaleMode: "factor", scaleFactor: 1 }));
const ms = await buildAll(a.parts, cfg({ scaleMode: "factor", scaleFactor: 1 }), () => {});
const drains = ms.parts[0].stats.drains;
check("Schräge Unterkante: Entwässerung vorhanden", drains.length > 0, "drains=" + drains.length);
check("Schräge Unterkante: Loch ganz unten", drains.length > 0 && Math.abs(drains[0].y - ms.parts[0].bbox.minY) < 0.2, drains.length ? `${drains[0].y.toFixed(2)} vs ${ms.parts[0].bbox.minY.toFixed(2)}` : "");

// 5. Top-Platte: installiert bei Z=80..81, Export gedreht bei Z=0..5
const top = m.parts[0].pieces.find(p => p.kind === "top");
const gb = top.geometry.boundingBox;
check("Top installiert Z 76..81", Math.abs(gb.min.z - 76) < 0.01 && Math.abs(gb.max.z - 81) < 0.01, `${gb.min.z}..${gb.max.z}`);
const eg = preparedGeometry(top, m.parts[0], { exportLayout: "local" });
eg.computeBoundingBox();
check("Top Export Z 0..5", Math.abs(eg.boundingBox.min.z) < 0.01 && Math.abs(eg.boundingBox.max.z - 5) < 0.01, `${eg.boundingBox.min.z}..${eg.boundingBox.max.z}`);
const files = buildExportFiles(m, { ...DEFAULTS, exportLayout: "local" }, { sourceName: "test.svg" });
check("Export enthält OBJ", Object.keys(files).some(f => f.endsWith(".obj")));
check("Export enthält EPS", Object.keys(files).some(f => f.endsWith(".eps")));
check("Export enthält JSON", !!files["konfiguration.json"]);
const combinedText = new TextDecoder().decode(files["Alle_Teile.obj"]);
const vs = combinedText.split("\n").filter((l) => l.startsWith("v ")).map((l) => l.split(/\s+/).slice(1).map(Number));
const xs = vs.map((v) => v[0]), ys = vs.map((v) => v[1]), zs = vs.map((v) => v[2]);
const cw = Math.max(...xs) - Math.min(...xs), ch = Math.max(...ys) - Math.min(...ys), cd = Math.max(...zs) - Math.min(...zs);
check("Gesamt-OBJ im globalen Layout (Breite 400 mm)", Math.abs(cw - 400) < 1, cw.toFixed(1));
check("Gesamt-OBJ Tiefe 81 mm", Math.abs(cd - 81) < 1, cd.toFixed(1));

// 6. Fehlerfall: keine Flächen
let threw = false;
try { analyzeSvg(`<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 0" stroke="black" fill="none"/></svg>`, cfg()); } catch { threw = true; }
check("Leeres SVG wirft Fehler", threw);

console.log(failures ? `\n${failures} Test(s) fehlgeschlagen` : "\nAlle Tests bestanden");
process.exit(failures ? 1 : 0);
