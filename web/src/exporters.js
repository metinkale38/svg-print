import { zipSync, strToU8 } from "fflate";
import { geometryToOBJ, pathsToEPS } from "./geom.js";
import { cleanLabel } from "./svg.js";

const APP_VERSION = "1.0.0";

export function buildExportFiles(model, cfg, meta = {}) {
  const files = {};
  const usedFiles = new Set();
  const manifest = {
    app: "SVG Sign Studio",
    version: APP_VERSION,
    createdAt: new Date().toISOString(),
    unit: "mm",
    source: meta.sourceName || "",
    scaleMmPerUnit: meta.scale || null,
    referenceHeightMm: meta.referenceHeight || null,
    settings: cfg,
    parts: [],
    warnings: [...(model.warnings || [])],
  };
  const topPolysGlobal = [];
  const statsRows = [["Teil", "Bauteil", "Stueck", "Breite_mm", "Hoehe_mm", "Tiefe_mm", "Dreiecke"]];

  for (const part of model.parts) {
    const partFiles = [];
    for (const piece of part.pieces) {
      const geometry = preparedGeometry(piece, part, cfg);
      const objName = uniqueFile(
        usedFiles,
        `${cleanLabel(part.label)}_${cleanLabel(piece.name)}`,
        "obj"
      );
      files[objName] = strToU8(geometryToOBJ(geometry, objName.replace(/\.obj$/, "")));
      partFiles.push(objName);
    }

    if (part.topPoly && part.topPoly.length) {
      const topPaths = transformPathsForExport(part.topPoly, part, cfg);
      const epsName = uniqueFile(usedFiles, `${cleanLabel(part.label)}_Oberplatte`, "eps");
      files[epsName] = strToU8(pathsToEPS(topPaths, { margin: 2 }));
      partFiles.push(epsName);
      // Sammel-EPS immer im globalen SVG-Layout
      for (const path of part.topPoly) {
        topPolysGlobal.push(path.map((p) => ({ X: p.X, Y: p.Y })));
      }
    }

    const gb = part.geometryBounds;
    manifest.parts.push({
      label: part.label,
      pieces: part.pieces.length,
      frames: part.stats.frames,
      bases: part.stats.bases,
      ribs: part.stats.ribs,
      pins: part.stats.pins,
      rails: part.stats.rails || 0,
      sizeMm: { width: round(gb.width), height: round(gb.height), depth: round(gb.depth) },
      split: part.stats.split,
      warnings: part.warnings,
      files: partFiles,
    });
    statsRows.push([
      part.label,
      part.stats.split ? "geteilt" : "einteilig",
      part.pieces.length,
      round(gb.width),
      round(gb.height),
      round(gb.depth),
      part.stats.triangles,
    ]);
  }

  if (topPolysGlobal.length) {
    files["Oberplatten_alle.eps"] = strToU8(pathsToEPS(topPolysGlobal, { margin: 5 }));
  }

  // Gesamt-OBJ immer im globalen SVG-Layout (Montage)
  const combined = combinedOBJ(model, { ...cfg, exportLayout: "global" });
  if (combined) files["Alle_Teile.obj"] = strToU8(combined);

  files["konfiguration.json"] = strToU8(JSON.stringify(manifest, null, 2));
  files["README.txt"] = strToU8(readmeText(cfg, meta, model));
  files["teile_uebersicht.csv"] = strToU8(
    statsRows.map((row) => row.map(csvCell).join(";")).join("\r\n") + "\r\n"
  );
  return files;
}

export function downloadZip(model, cfg, meta = {}) {
  const files = buildExportFiles(model, cfg, meta);
  const zip = zipSync(files, { level: 6 });
  const name = `SVG_3D_${stamp()}.zip`;
  downloadBlob(new Blob([zip], { type: "application/zip" }), name);
  return name;
}

export function downloadOBJ(model, cfg, meta = {}) {
  const files = buildExportFiles(model, cfg, meta);
  const obj = files["Alle_Teile.obj"];
  if (!obj) return null;
  const name = `SVG_3D_${stamp()}.obj`;
  downloadBlob(new Blob([obj], { type: "text/plain" }), name);
  return name;
}

export function downloadEPS(model) {
  const paths = [];
  for (const part of model.parts) {
    for (const path of part.topPoly || []) paths.push(path);
  }
  if (!paths.length) return null;
  const eps = pathsToEPS(paths, { margin: 5 });
  const name = `Oberplatten_${stamp()}.eps`;
  downloadBlob(new Blob([eps], { type: "application/postscript" }), name);
  return name;
}

export function downloadJSON(name, data) {
  downloadBlob(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    name || "konfiguration.json"
  );
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function preparedGeometry(piece, part, cfg) {
  const g = piece.geometry.clone();
  if (cfg.exportLayout === "local") {
    g.translate(-part.center.x, -part.center.y, 0);
    if (piece.kind === "top") {
      g.applyMatrix4(rotationX(Math.PI));
      g.computeBoundingBox();
      g.translate(0, 0, -g.boundingBox.min.z);
    } else if (piece.kind === "rail") {
      g.computeBoundingBox();
      g.translate(0, 0, -g.boundingBox.min.z);
    }
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

function rotationX(a) {
  // Matrix4 ohne Three-Import (reine 4x4-Multiplikation)
  const c = Math.cos(a);
  const s = Math.sin(a);
  return {
    elements: [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1],
    // BufferGeometry.applyMatrix4 erwartet ein Matrix4-artiges Objekt mit
    // elements; die Methoden werden nicht benötigt.
  };
}

function transformPathsForExport(paths, part, cfg) {
  const dx = cfg.exportLayout === "local" ? -part.center.x : 0;
  const dy = cfg.exportLayout === "local" ? -part.center.y : 0;
  return paths.map((path) =>
    path.map((p) => ({
      X: Math.round(p.X + dx * 1000),
      Y: Math.round(p.Y + dy * 1000),
    }))
  );
}

function combinedOBJ(model, cfg) {
  const entries = [];
  for (const part of model.parts) {
    for (const piece of part.pieces) {
      const name = `${cleanLabel(part.label)}_${cleanLabel(piece.name)}`;
      const geometry = preparedGeometry(piece, part, cfg);
      entries.push({ name, geometry });
    }
  }
  if (!entries.length) return null;
  const lines = ["# SVG Sign Studio – Gesamtmodell", "# Einheiten: Millimeter, Z oben"];
  let vOffset = 0;
  for (const { name, geometry } of entries) {
    lines.push(`o ${name}`);
    const pos = geometry.getAttribute("position");
    const nor = geometry.getAttribute("normal");
    const index = geometry.getIndex();
    for (let i = 0; i < pos.count; i++) {
      lines.push(`v ${fmt(pos.getX(i))} ${fmt(pos.getY(i))} ${fmt(pos.getZ(i))}`);
    }
    if (nor) {
      for (let i = 0; i < nor.count; i++) {
        lines.push(`vn ${fmt(nor.getX(i))} ${fmt(nor.getY(i))} ${fmt(nor.getZ(i))}`);
      }
    }
    const faces = index ? index.count / 3 : pos.count / 3;
    for (let f = 0; f < faces; f++) {
      const a = (index ? index.getX(f * 3) : f * 3) + 1 + vOffset;
      const b = (index ? index.getX(f * 3 + 1) : f * 3 + 1) + 1 + vOffset;
      const c = (index ? index.getX(f * 3 + 2) : f * 3 + 2) + 1 + vOffset;
      lines.push(nor ? `f ${a}//${a} ${b}//${b} ${c}//${c}` : `f ${a} ${b} ${c}`);
    }
    vOffset += pos.count;
  }
  return lines.join("\n") + "\n";
}

function fmt(v) {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? "0" : String(r);
}

function round(v) {
  return Math.round(v * 10) / 10;
}

function uniqueFile(set, base, ext) {
  const clean = cleanLabel(base).replace(/\s+/g, "_");
  let name = `${clean}.${ext}`;
  let i = 2;
  while (set.has(name)) {
    name = `${clean}_${i++}.${ext}`;
  }
  set.add(name);
  return name;
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
}

function readmeText(cfg, meta, model) {
  return `SVG Sign Studio – Offline-Export
================================

Quelle: ${meta.sourceName || "SVG"}
Erzeugt: ${new Date().toLocaleString("de-DE")}
Einheiten: Millimeter, Z-Achse zeigt nach oben.

Inhalt
------
* <Teil>_Rahmen*.obj      Rahmen / Seitenwand (Höhe ${cfg.frameHeight} mm)
* <Teil>_Baseplatte*.obj  Bodenplatte (${cfg.plateThickness} mm)
* <Teil>_Oberplatte.obj   Deckplatte (druckfertig gedreht)
* <Teil>_Oberplatte.eps   2D-Silhouette der Deckplatte (1 Einheit = 1 mm)
* <Teil>_Rahmenlasche*.obj Verbindungslaschen an geteilten Rahmen
* <Teil>_Stift*.obj        Verbindungsstifte
* <Teil>_Fuehrungsschiene*.obj Separate Führungsschiene entlang der Mittellinie (druckfertig bei Z=0)
* Oberplatten_alle.eps     Alle Deckplatten im SVG-Layout
* Alle_Teile.obj           Gesamtmodell im globalen SVG-Layout
* konfiguration.json       Alle Einstellungen und Maße
* teile_uebersicht.csv     Stückliste

Hinweise
--------
* OBJ-Dateien sind bereits in mm skaliert (kein zusätzlicher Faktor nötig).
* Die Oberplatte wird im "lokalen" Export druckfertig gedreht: Platte unten,
  Einsteckwand oben. Im montierten Zustand liegt die Platte oben.
* Wandstärke ${cfg.wallThickness} mm, Rahmenhöhe ${cfg.frameHeight} mm.
* Automatische Teilung: ${cfg.splitEnabled ? "an" : "aus"}, max. ${cfg.maxPrintSize} mm.
* ${model.parts.length} Bauteil(e), ${model.stats.pieces} Einzelteil(e), ${model.stats.triangles} Dreiecke.

Dieses Paket wurde vollständig offline erzeugt.
`;
}
