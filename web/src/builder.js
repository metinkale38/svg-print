import {
  bbox,
  offset,
  difference,
  intersect,
  union,
  clean,
  shapesFromPaths,
  shapePaths,
  circlePath,
  horizontalSpans,
  lineSpans,
  resamplePath,
  normalAt,
  stripPath,
  pointInShape,
  pathsArea,
  ensureOrientation,
  U,
} from "./clipper.js";
import { extrudePaths, subtractCylinders, mergeGeometriesSafe, triangleCount, modelCylinder } from "./geom.js";
import { computeCenterlines } from "./centerline.js";

export async function buildAll(parts, cfg, onProgress = () => {}) {
  const result = [];
  const globalWarnings = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    await onProgress({
      phase: "build",
      index: i,
      total: parts.length,
      label: part.label,
      message: `Bauteil ${i + 1} von ${parts.length}: ${part.label}`,
    });
    await yieldFrame();
    try {
      const built = await buildPart(part, cfg, i, onProgress);
      if (built) result.push(built);
    } catch (err) {
      console.error("Bauteil fehlgeschlagen:", part.label, err);
      globalWarnings.push(`${part.label}: ${err.message || err}`);
    }
  }
  const stats = {
    parts: result.length,
    pieces: result.reduce((s, p) => s + p.pieces.length, 0),
    triangles: result.reduce((s, p) => s + p.stats.triangles, 0),
    frames: result.reduce((s, p) => s + p.stats.frames, 0),
    bases: result.reduce((s, p) => s + p.stats.bases, 0),
    ribs: result.reduce((s, p) => s + p.stats.ribs, 0),
    pins: result.reduce((s, p) => s + p.stats.pins, 0),
    rails: result.reduce((s, p) => s + p.stats.rails, 0),
    splitParts: result.filter((p) => p.stats.split).length,
  };
  return { parts: result, stats, warnings: globalWarnings };
}

function yieldFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function buildPart(part, cfg, index, onProgress) {
  const warnings = [];
  const pieces = [];
  const poly = clean(part.paths);
  if (!poly.length) return null;
  const partBounds = bbox(poly);
  if (!partBounds) return null;
  const center = { x: (partBounds.minX + partBounds.maxX) / 2, y: (partBounds.minY + partBounds.maxY) / 2 };
  const frameH = cfg.frameEnabled ? Math.max(0, cfg.frameHeight) : Math.max(0, cfg.plateThickness);

  // --- Baseplatte: Grundriss + vertikale Bohrungen ------------------------
  let plate = [];
  if (cfg.baseEnabled) {
    plate = offset(poly, -Math.max(0, cfg.plateOffset));
    if (!plate.length) {
      plate = clean(poly);
      warnings.push("Baseplatte: Einzug zu groß – Grundriss unverkleinert verwendet.");
    }
  }
  const plateShapes = shapesFromPaths(plate);
  const plateBounds = plate.length ? bbox(plate) : null;
  const railWidth = Math.max(0, cfg.ledRailWidth ?? 6);
  const railHeight = Math.max(0, cfg.ledRailHeight ?? 7);
  const railWall = Math.max(0.2, Math.min(cfg.ledRailWallThickness ?? 1.2, railWidth / 3));
  const railFloor = Math.max(0.2, Math.min(cfg.ledRailFloorThickness ?? 1, Math.max(0.2, railHeight - 0.2)));
  const railEmbedded = !!(cfg.baseEnabled && cfg.ledRailEnabled && railWidth > 0 && railHeight > 0 && plate.length);
  const railSeparate = !!(cfg.baseEnabled && cfg.ledRailSeparateEnabled && railWidth > 0 && railHeight > 0 && plate.length);
  const railBand = railEmbedded ? makeRailBand(plate, railWidth) : [];
  let separateRailFootprints = null;
  if (railSeparate) {
    separateRailFootprints = makeSeparateRailFootprints(plate, railWidth, railWall);
    if (!separateRailFootprints) {
      warnings.push("Führungsschiene: keine passende Mittellinie für die separate Schiene gefunden.");
    }
  }
  if (cfg.ledRailEnabled && cfg.ledRailSeparateEnabled) {
    warnings.push("Führungsschiene ist sowohl eingebettet als auch separat aktiv – es entstehen doppelte Schienen.");
  }

  const cable = cfg.baseEnabled && cfg.cableEnabled ? findCable(plate, cfg) : null;
  const screwCountBase = cfg.wallScrewCount > 0
    ? cfg.wallScrewCount
    : (plateBounds ? screwHoleCount(plateBounds.width) : 4);
  const wallScrews = cfg.baseEnabled && cfg.wallScrews
    ? findWallScrews(plate, plateShapes, cable, screwCountBase, cfg)
    : [];

  const existingHoles = [];
  if (cable) existingHoles.push({ x: cable.x, y: cable.y, r: cfg.cableDiameter / 2 });
  for (const s of wallScrews) existingHoles.push({ x: s.x, y: s.y, r: cfg.wallScrewDiameter / 2 });

  // --- Rahmen vorbereiten -------------------------------------------------
  let framePieces2d = [];
  let seams = [];
  let frameSplitWarning = null;
  if (cfg.frameEnabled) {
    const band = difference(poly, offset(poly, -Math.max(0.2, cfg.wallThickness)));
    if (band.length && pathsArea(band) > 0.01) {
      const b = bbox(band);
      const shouldSplit = cfg.splitEnabled && Math.max(b.width, b.height) > cfg.maxPrintSize + 0.01;
      if (shouldSplit) {
        const splitResult = splitFrameBand(poly, band, cable, wallScrews, cfg);
        framePieces2d = splitResult.pieces;
        seams = splitResult.seams;
        if (splitResult.warning) frameSplitWarning = splitResult.warning;
      } else {
        framePieces2d = [band];
      }
    } else {
      warnings.push("Rahmen: Wandstärke zu groß für dieses Bauteil – Rahmen übersprungen.");
    }
  }

  // --- Baseplatte teilen --------------------------------------------------
  let basePieces2d = [];
  let baseCuts = [];
  if (cfg.baseEnabled && plate.length) {
    const b = bbox(plate);
    const shouldSplit = cfg.splitEnabled && Math.max(b.width, b.height) > cfg.maxPrintSize + 0.01;
    if (shouldSplit) {
      const splitResult = splitPlate(plate, existingHoles, cfg);
      basePieces2d = splitResult.pieces;
      baseCuts = splitResult.cuts;
      if (splitResult.warning) warnings.push(splitResult.warning);
    } else {
      basePieces2d = [plate];
    }
  }

  // --- Rahmenschrauben bestimmen -----------------------------------------
  let frameScrews = [];
  if (cfg.frameEnabled && cfg.frameScrews) {
    if (basePieces2d.length > 1) {
      for (const bp of basePieces2d) {
        const pb = bbox(bp);
        const count = Math.min(4, Math.max(2, screwHoleCount(pb.width)));
        frameScrews.push(...findFrameScrews(bp, existingHoles, frameScrews, count, cfg, baseCuts));
      }
    } else if (plate.length) {
      frameScrews = findFrameScrews(plate, existingHoles, [], screwCountBase, cfg, []);
    }
  }

  // --- Laschen an Rahmennähten -------------------------------------------
  const ribSpecs = [];
  if (cfg.frameEnabled && cfg.ribsEnabled && seams.length) {
    for (const seam of seams) {
      const spec = makeRibSpec(poly, seam, cfg);
      if (spec) ribSpecs.push(spec);
    }
  }

  // --- Rahmen-Meshes ------------------------------------------------------
  let frameCount = 0;
  if (cfg.frameEnabled && framePieces2d.length) {
    for (let i = 0; i < framePieces2d.length; i++) {
      const paths = framePieces2d[i];
      let geo = extrudePaths(paths, frameH, 0);
      if (!geo) continue;
      if (cfg.csgHoles) {
        const tools = [];
        if (cfg.drainEnabled) {
          for (const d of findDrains(poly)) {
            if (!nearBox(paths, d.x, d.y, 8)) continue;
            tools.push({
              center: [d.x, d.y, cfg.drainZ > 0 ? Math.min(cfg.drainZ, Math.max(0.5, frameH - 0.5)) : frameH / 2],
              axis: [d.nx, d.ny, 0],
              radius: cfg.drainDiameter / 2,
              length: 5,
              segments: 20,
            });
          }
        }
        if (cfg.frameScrews) {
          for (const s of frameScrews) {
            if (!nearBox(paths, s.x, s.y, 8)) continue;
            tools.push({
              center: [s.x + s.nx * 0.8, s.y + s.ny * 0.8, cfg.frameScrewZ],
              axis: [s.nx, s.ny, 0],
              radius: cfg.frameScrewClearance / 2,
              length: 5,
              segments: 16,
            });
          }
        }
        for (const rib of ribSpecs) {
          for (const sc of rib.screws) {
            if (!nearBox(paths, sc.x, sc.y, 8)) continue;
            tools.push({
              center: [sc.x, sc.y, cfg.ribScrewZ],
              axis: [rib.dir.x, rib.dir.y, 0],
              radius: cfg.frameScrewClearance / 2,
              length: 6,
              segments: 16,
            });
          }
        }
        geo = subtractCylinders(geo, tools);
      }
      const suffix = framePieces2d.length > 1 ? `_${alphaLabel(i)}` : "";
      pieces.push(makePiece(`Rahmen${suffix}`, "frame", geo, part, cfg));
      frameCount++;
    }
  }

  // --- Baseplatten-Meshes -------------------------------------------------
  let baseCount = 0;
  let railCount = 0;
  if (cfg.baseEnabled && basePieces2d.length) {
    const holePaths = [];
    if (cable) holePaths.push(circlePath(cable.x, cable.y, cfg.cableDiameter / 2, 32));
    for (const s of wallScrews) holePaths.push(circlePath(s.x, s.y, cfg.wallScrewDiameter / 2, 24));
    const holeUnion = holePaths.length ? union(holePaths) : [];

    const pinSpecs = [];
    if (cfg.splitEnabled && cfg.pinsEnabled && baseCuts.length) {
      for (const cut of baseCuts) {
        if (!cut.pin) continue;
        pinSpecs.push(cut.pin);
      }
    }

    for (let i = 0; i < basePieces2d.length; i++) {
      const paths = basePieces2d[i];
      const withHoles = holeUnion.length ? difference(paths, holeUnion) : paths;
      let geo = extrudePaths(withHoles, cfg.plateThickness, 0);
      if (!geo) continue;
      if (cfg.csgHoles) {
        const tools = [];
        for (const s of frameScrews) {
          tools.push({
            center: [s.x - s.nx * ((cfg.frameScrewEngage - 1) / 2), s.y - s.ny * ((cfg.frameScrewEngage - 1) / 2), cfg.frameScrewZ],
            axis: [s.nx, s.ny, 0],
            radius: cfg.frameScrewPilot / 2,
            length: cfg.frameScrewEngage + 1,
            segments: 16,
          });
        }
        for (const pin of pinSpecs) {
          tools.push({
            center: [pin.x, pin.y, cfg.plateThickness / 2],
            axis: [pin.nx, pin.ny, 0],
            radius: cfg.pinHoleDiameter / 2,
            length: Math.max(14, cfg.pinLength + 5),
            segments: 20,
          });
        }
        geo = subtractCylinders(geo, tools);
      }
      // Führungsschiene: nur auf dem jeweiligen Base-Stück, damit sie bei
      // geteilten Platten nicht über die Schnittfugen hinwegläuft.
      if (railEmbedded && railBand.length) {
        let rail = intersect(railBand, paths);
        if (rail.length && holeUnion.length) rail = difference(rail, holeUnion);
        if (rail.length) {
          const railGeo = extrudePaths(rail, railHeight, cfg.plateThickness);
          const merged = mergeGeometriesSafe([geo, railGeo].filter(Boolean));
          if (merged) geo = merged;
        }
      }
      const suffix = basePieces2d.length > 1 ? `_${i + 1}` : "";
      pieces.push(makePiece(`Baseplatte${suffix}`, "base", geo, part, cfg));
      baseCount++;
    }

    // Separate Führungsschiene zum Einkleben: U-Profil entlang der
    // Mittellinie des Buchstabens/Logos (dünner Boden, zwei Seitenwände).
    if (railSeparate && separateRailFootprints) {
      const { floor: railFloorPaths, walls: railWallPaths } = separateRailFootprints;
      const wallZ = cfg.plateThickness + railFloor;
      const wallHeight = Math.max(0.2, railHeight - railFloor);
      for (let i = 0; i < basePieces2d.length; i++) {
        const clip = basePieces2d[i];
        const floorPaths = intersect(railFloorPaths, clip);
        if (!floorPaths.length) continue;
        const geos = [];
        const floorGeo = extrudePaths(floorPaths, railFloor, cfg.plateThickness);
        if (floorGeo) geos.push(floorGeo);
        if (railWallPaths.length) {
          const wallPaths = intersect(railWallPaths, clip);
          if (wallPaths.length) {
            const wallGeo = extrudePaths(wallPaths, wallHeight, wallZ);
            if (wallGeo) geos.push(wallGeo);
          }
        }
        const railGeo = mergeGeometriesSafe(geos);
        if (!railGeo) continue;
        railCount++;
        const suffix = basePieces2d.length > 1 ? `_${i + 1}` : "";
        pieces.push(makePiece(`Fuehrungsschiene${suffix}`, "rail", railGeo, part, cfg));
      }
    }

    // Stifte
    if (cfg.splitEnabled && cfg.pinsEnabled) {
      const seen = new Set();
      let pinIndex = 0;
      for (const pin of pinSpecs) {
        const key = `${pin.x.toFixed(2)}:${pin.y.toFixed(2)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const geo = extrudeCylinderGeometry(
          [pin.x, pin.y, cfg.plateThickness / 2],
          [pin.nx, pin.ny, 0],
          cfg.pinDiameter / 2,
          cfg.pinLength,
          24
        );
        if (geo) {
          pinIndex++;
          pieces.push(makePiece(`Stift_${pinIndex}`, "pin", geo, part, cfg));
        }
      }
    }
  }

  // --- Laschen-Meshes -----------------------------------------------------
  let ribCount = 0;
  if (cfg.frameEnabled && cfg.ribsEnabled && ribSpecs.length) {
    for (let i = 0; i < ribSpecs.length; i++) {
      const rib = ribSpecs[i];
      let geo = extrudePaths(rib.paths, Math.max(0.5, cfg.ribZ1 - cfg.ribZ0), cfg.ribZ0);
      if (!geo) continue;
      if (cfg.csgHoles) {
        const tools = rib.screws.map((sc) => ({
          center: [sc.x, sc.y, cfg.ribScrewZ],
          axis: [rib.dir.x, rib.dir.y, 0],
          radius: cfg.frameScrewPilot / 2,
          length: 6,
          segments: 16,
        }));
        geo = subtractCylinders(geo, tools);
      }
      ribCount++;
      pieces.push(makePiece(`Rahmenlasche_${ribCount}`, "rib", geo, part, cfg));
    }
  }

  // --- Oberplatte ---------------------------------------------------------
  let topPoly = null;
  if (cfg.topEnabled) {
    const topOuter = cfg.topOversize > 0 ? offset(poly, cfg.topOversize) : poly;
    const topBase = topOuter.length ? topOuter : poly;
    const plateGeo = extrudePaths(topBase, Math.max(0.2, cfg.topThickness), frameH);
    let lipGeo = null;
    if (cfg.topLipHeight > 0.01 && cfg.topLipThickness > 0.01) {
      const lipOuter = offset(topBase, -Math.max(0, cfg.plateOffset));
      const lipInner = offset(lipOuter, -Math.max(0.2, cfg.topLipThickness));
      const lipBand = lipOuter.length && lipInner.length ? difference(lipOuter, lipInner) : [];
      if (lipBand.length) {
        lipGeo = extrudePaths(lipBand, cfg.topLipHeight, Math.max(0, frameH - cfg.topLipHeight));
      }
    }
    const geo = mergeGeometriesSafe([plateGeo, lipGeo].filter(Boolean));
    if (geo) {
      pieces.push(makePiece("Oberplatte", "top", geo, part, cfg));
      topPoly = topBase;
    }
  }

  if (!pieces.length) {
    warnings.push("Keine Bauteile erzeugt (alle Abmessungen zu klein?).");
    return null;
  }

  // Bounding-Box über alle Teile (Modellkoordinaten)
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let triangles = 0;
  for (const piece of pieces) {
    const b = piece.geometry.boundingBox || (piece.geometry.computeBoundingBox(), piece.geometry.boundingBox);
    minX = Math.min(minX, b.min.x);
    minY = Math.min(minY, b.min.y);
    minZ = Math.min(minZ, b.min.z);
    maxX = Math.max(maxX, b.max.x);
    maxY = Math.max(maxY, b.max.y);
    maxZ = Math.max(maxZ, b.max.z);
    triangles += triangleCount(piece.geometry);
  }

  if (frameSplitWarning) warnings.push(frameSplitWarning);
  if (cfg.topEnabled && topPoly && cfg.splitEnabled) {
    const tb = bbox(topPoly);
    if (tb && Math.max(tb.width, tb.height) > cfg.maxPrintSize + 0.01) {
      warnings.push(
        `Oberplatte ist ${tb.width.toFixed(0)}×${tb.height.toFixed(0)} mm und wird nicht geteilt (wie im Original-Skript).`
      );
    }
  }

  return {
    label: part.label,
    fill: part.fill,
    colorIndex: part.colorIndex,
    bbox: partBounds,
    geometryBounds: { minX, minY, minZ, maxX, maxY, maxZ, width: maxX - minX, height: maxY - minY, depth: maxZ - minZ },
    center,
    pieces,
    topPoly,
    stats: {
      frames: frameCount,
      bases: baseCount,
      ribs: ribCount,
      pins: pieces.filter((p) => p.kind === "pin").length,
      rails: railCount,
      triangles,
      split: basePieces2d.length > 1 || framePieces2d.length > 1,
      frameSeams: seams.length,
      baseCuts: baseCuts.length,
      cable: cable ? { x: cable.x, y: cable.y } : null,
      wallScrews,
      frameScrews: frameScrews.map((s) => ({ x: s.x, y: s.y })),
      drains: cfg.drainEnabled ? findDrains(poly) : [],
    },
    warnings,
  };
}

function alphaLabel(index) {
  let i = index + 1;
  let out = "";
  while (i > 0) {
    i--;
    out = String.fromCharCode(65 + (i % 26)) + out;
    i = Math.floor(i / 26);
  }
  return out;
}

// --- Führungsschiene Baseplatte -----------------------------------------

function makeRailBand(plate, width) {
  const inner = offset(plate, -width);
  if (!inner.length) return clean(plate);
  const band = difference(plate, inner);
  return band.length ? band : [];
}

function unitVector(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

function makeSeparateRailFootprints(plate, width, wall) {
  const lines = computeCenterlines(plate, { railWidth: width });
  if (!lines.length) return null;
  const floorParts = [];
  const endCuts = [];
  // Clipper-Union mit NonZero: gleich orientierte Teilflächen verhindern,
  // dass sich überlappende Streifen und Kreise gegenseitig ausstanzen.
  const addFloor = (path) => floorParts.push(ensureOrientation(path, true));
  const addCut = (path) => endCuts.push(ensureOrientation(path, true));
  for (const line of lines) {
    const pts = line.points;
    if (pts.length < 2) continue;
    if (line.closed) {
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        addFloor(stripPath(a, b, width));
        addFloor(circlePath(a.x, a.y, width / 2, 16));
      }
    } else {
      const n = pts.length;
      for (let i = 0; i < n - 1; i++) addFloor(stripPath(pts[i], pts[i + 1], width));
      for (let i = 1; i < n - 1; i++) addFloor(circlePath(pts[i].x, pts[i].y, width / 2, 16));
      const t0 = unitVector(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
      addCut(stripPath(
        { x: pts[0].x - 0.5 * t0.x, y: pts[0].y - 0.5 * t0.y },
        { x: pts[0].x + (wall + 0.2) * t0.x, y: pts[0].y + (wall + 0.2) * t0.y },
        width + 1
      ));
      const pn = pts[n - 1];
      const pp = pts[n - 2];
      const tn = unitVector(pn.x, pn.y, pp.x, pp.y);
      addCut(stripPath(
        { x: pn.x - 0.5 * tn.x, y: pn.y - 0.5 * tn.y },
        { x: pn.x + (wall + 0.2) * tn.x, y: pn.y + (wall + 0.2) * tn.y },
        width + 1
      ));
    }
  }
  if (!floorParts.length) return null;
  let floor = union(floorParts);
  floor = intersect(floor, plate);
  if (!floor.length || pathsArea(floor) < 1) return null;
  let walls = difference(floor, offset(floor, -wall));
  if (walls.length && endCuts.length) walls = difference(walls, union(endCuts));
  return { floor, walls: walls.length ? walls : [] };
}

function makePiece(name, kind, geometry, part, cfg) {
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return {
    name,
    kind,
    geometry,
    exportName: `${part.label}_${name}`,
    partLabel: part.label,
    colorIndex: part.colorIndex,
  };
}

function screwHoleCount(width) {
  if (width < 40) return 2;
  if (width < 200) return 4;
  return 6;
}

function nearBox(paths, x, y, margin = 6) {
  const b = bbox(paths);
  return b && x >= b.minX - margin && x <= b.maxX + margin && y >= b.minY - margin && y <= b.maxY + margin;
}

// --- Kabeldurchführung ---------------------------------------------------

function findCable(plate, cfg) {
  const b = bbox(plate);
  if (!b) return null;
  const r = cfg.cableDiameter / 2;
  let y = b.maxY - cfg.cableFromTop;
  y = Math.min(Math.max(y, b.minY + r + 1), b.maxY - r - 1);
  let spans = horizontalSpans(plate, y);
  if (!spans.length) return { x: (b.minX + b.maxX) / 2, y };
  const cx = (b.minX + b.maxX) / 2;
  for (const need of [cfg.cableDiameter + 2, cfg.cableDiameter + 0.5, cfg.cableDiameter]) {
    const good = spans.filter((s) => s.width >= need);
    if (good.length) {
      const best = good.reduce((a, s) => {
        const da = Math.abs((s.lo + s.hi) / 2 - cx);
        const db = Math.abs((a.lo + a.hi) / 2 - cx);
        return da < db ? s : a;
      }, good[0]);
      let x = (best.lo + best.hi) / 2;
      if (best.hi - best.lo >= 2 * r + 0.6) {
        x = Math.min(Math.max(x, best.lo + r + 0.3), best.hi - r - 0.3);
      }
      return { x, y };
    }
  }
  const widest = spans.reduce((a, s) => (s.width > a.width ? s : a), spans[0]);
  return { x: (widest.lo + widest.hi) / 2, y };
}

// --- Wandbefestigungslöcher ---------------------------------------------

function findWallScrews(plate, shapes, cable, count, cfg) {
  if (!plate.length || count <= 0) return [];
  const b = bbox(plate);
  if (!b) return [];
  const r = cfg.wallScrewDiameter / 2;
  const centered = centeredTallHoles(plate, b, cable, count, cfg);
  if (centered.length) return centered;

  const center = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  for (const margin of [1.5, 1.0, 0.5, 0.2]) {
    const safe = offset(plate, -(r + margin));
    if (!safe.length) continue;
    const safeShapes = shapesFromPaths(safe);
    const area = Math.max(1, Math.abs(pathsArea(safe)));
    let spacing = Math.max(1.2, Math.min(3.0, Math.sqrt(area / Math.max(80, count * 40))));
    const needed = Math.ceil(b.width / spacing) * Math.ceil(b.height / spacing);
    if (needed > 120000) spacing *= Math.sqrt(needed / 120000);
    const candidates = [];
    const nx = Math.max(1, Math.ceil(b.width / spacing));
    const ny = Math.max(1, Math.ceil(b.height / spacing));
    const gx = b.width / nx;
    const gy = b.height / ny;
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const x = b.minX + (ix + 0.5) * gx;
        const y = b.minY + (iy + 0.5) * gy;
        if (!safeShapes.some((s) => pointInShape(s, x, y))) continue;
        if (cable && Math.hypot(x - cable.x, y - cable.y) < cfg.cableDiameter / 2 + r + 1) continue;
        candidates.push({ x, y });
      }
    }
    if (candidates.length < count) continue;
    const chosen = farthestPoints(candidates, count, center, 2 * r + 0.5);
    if (chosen.length >= Math.min(count, 2)) return chosen.slice(0, count);
    if (chosen.length) return chosen;
  }
  return [];
}

function centeredTallHoles(plate, b, cable, count, cfg) {
  if (count !== 2) return [];
  const width = b.width;
  const height = b.height;
  if (width >= 40 || height <= 2.5 * width) return [];
  const cx = (b.minX + b.maxX) / 2;
  const r = cfg.wallScrewDiameter / 2;
  const topMargin = Math.min(height / 2, Math.max(cfg.cableFromTop + 10, 0.17 * height));
  const ys = [b.maxY - topMargin, b.minY + topMargin];
  const pts = [];
  for (let y of ys) {
    for (let k = 0; k < 30; k++) {
      if (!cable || Math.hypot(cx - cable.x, y - cable.y) >= cfg.cableDiameter / 2 + r + 1) break;
      y += y > cable.y ? 1 : -1;
    }
    const spans = horizontalSpans(plate, y);
    let good = spans.filter((s) => s.width >= 2 * r + 2);
    if (!good.length) good = spans.filter((s) => s.lo + r <= cx && cx <= s.hi - r);
    if (!good.length) return [];
    const best = good.reduce((a, s) => {
      const da = Math.abs((s.lo + s.hi) / 2 - cx);
      const db = Math.abs((a.lo + a.hi) / 2 - cx);
      return da < db ? s : a;
    }, good[0]);
    let x = Math.min(Math.max(cx, best.lo + r + 0.5), best.hi - r - 0.5);
    if (best.hi - best.lo < 2 * r + 1) x = (best.lo + best.hi) / 2;
    pts.push({ x, y });
  }
  if (pts.length === 2 && Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) >= 2 * r + 1) return pts;
  return [];
}

function farthestPoints(candidates, count, ref, minSpacing) {
  if (!candidates.length || count <= 0) return [];
  const chosen = [];
  const dist = candidates.map((p) => Math.hypot(p.x - ref.x, p.y - ref.y));
  for (let iter = 0; iter < candidates.length && chosen.length < count; iter++) {
    let idx = -1;
    let best = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      if (dist[i] > best) {
        best = dist[i];
        idx = i;
      }
    }
    if (idx < 0 || best < 0) break;
    const p = candidates[idx];
    dist[idx] = -1;
    if (chosen.every((q) => Math.hypot(p.x - q.x, p.y - q.y) >= minSpacing)) {
      chosen.push(p);
      for (let i = 0; i < candidates.length; i++) {
        dist[i] = Math.min(dist[i], Math.hypot(candidates[i].x - p.x, candidates[i].y - p.y));
      }
    }
  }
  return chosen;
}

// --- Rahmenschrauben -----------------------------------------------------

function findFrameScrews(plate, existingHoles, already, count, cfg, cutLines) {
  if (!plate.length || count <= 0) return [];
  const shapes = shapesFromPaths(plate);
  if (!shapes.length) return [];
  const outer = shapes[0].outer;
  const pts = resamplePath(outer, 1.8);
  if (!pts.length) return [];
  const rPilot = cfg.frameScrewPilot / 2;
  const engage = Math.max(2, cfg.frameScrewEngage);
  const candidates = [];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const n = normalAt(pts, i);
    // Normale nach außen: resample folgt CCW -> n zeigt nach innen? korrigieren
    const inward = shapes.some((s) => pointInShape(s, p.x + n.x * 1.0, p.y + n.y * 1.0));
    const nx = inward ? -n.x : n.x;
    const ny = inward ? -n.y : n.y;
    let ok = true;
    for (let d = 0.5; d <= engage + 1.5; d += 0.5) {
      if (!shapes.some((s) => pointInShape(s, p.x - nx * d, p.y - ny * d))) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    let collision = false;
    for (const h of existingHoles) {
      for (let d = 0; d <= engage + 0.5; d += 0.5) {
        if (Math.hypot(p.x - nx * d - h.x, p.y - ny * d - h.y) <= h.r + rPilot + 1) {
          collision = true;
          break;
        }
      }
      if (collision) break;
    }
    if (collision) continue;
    if (cutLines && cutLines.some((c) => distancePointToLine(p.x, p.y, c.p0, c.p1) < 5)) continue;
    if (already && already.some((s) => Math.hypot(p.x - s.x, p.y - s.y) < cfg.frameScrewPilot + 2.5)) continue;
    candidates.push({ x: p.x, y: p.y, nx, ny });
    total++;
  }
  const wanted = Math.min(count, Math.max(1, candidates.length));
  return farthestPoints(candidates, wanted, { x: (bbox(plate).minX + bbox(plate).maxX) / 2, y: (bbox(plate).minY + bbox(plate).maxY) / 2 }, cfg.frameScrewPilot + 2.5);
}

function distancePointToLine(px, py, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return Math.hypot(px - a.x, py - a.y);
  let t = ((px - a.x) * dx + (py - a.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t));
}

// --- Entwässerungsbohrungen ---------------------------------------------

const drainCache = new WeakMap();
function findDrains(poly) {
  if (poly && typeof poly === "object" && drainCache.has(poly)) return drainCache.get(poly);
  const shapes = shapesFromPaths(poly);
  if (!shapes.length) return [];
  const result = [];
  const b = bbox(poly);
  const bottomTol = Math.max(2, Math.min(6, 0.02 * b.height));
  for (const shape of shapes) {
    const coords = shape.outer.map((p) => ({ x: p.X / U, y: p.Y / U }));
    let run = [];
    const n = coords.length;
    // Kanten mit nach unten zeigender Außennormale finden (Außenkontur CCW ->
    // Außennormale = (dy, -dx)).
    const edges = [];
    for (let i = 0; i < n; i++) {
      const a = coords[i];
      const c = coords[(i + 1) % n];
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-9) continue;
      const nx = dy / len;
      const ny = -dx / len;
      edges.push({ a, b: c, len, nx, ny, down: ny < -0.6 });
    }
    const m = edges.length;
    if (!m) continue;
    let start = edges.findIndex((e) => !e.down);
    if (start < 0) start = 0;
    const ordered = [];
    for (let k = 0; k < m; k++) ordered.push(edges[(start + k) % m]);
    for (const e of ordered) {
      if (e.down) run.push(e);
      else if (run.length) {
        const d = finishDrainRun(run, b, bottomTol);
        if (d) result.push(d);
        run = [];
      }
    }
    if (run.length) {
      const d = finishDrainRun(run, b, bottomTol);
      if (d) result.push(d);
    }
  }
  if (!result.length && shapes.length) {
    const coords = shapes[0].outer.map((p) => ({ x: p.X / U, y: p.Y / U }));
    const minY = Math.min(...coords.map((p) => p.y));
    const low = coords.filter((p) => Math.abs(p.y - minY) < 1e-6);
    if (low.length) {
      result.push({
        x: (Math.min(...low.map((p) => p.x)) + Math.max(...low.map((p) => p.x))) / 2,
        y: minY,
        nx: 0,
        ny: -1,
      });
    }
  }
  if (poly && typeof poly === "object") drainCache.set(poly, result);
  return result;
}

function finishDrainRun(run, b, bottomTol) {
  if (!run.length) return null;
  if (run.reduce((sum, e) => sum + e.len, 0) < 3) return null;
  let minY = Infinity;
  for (const e of run) minY = Math.min(minY, e.a.y, e.b.y);
  if (minY > b.minY + bottomTol) return null;

  // Immer am tiefsten Punkt des unteren Randsegments sitzen. Bei einer
  // flachen Unterkante werden die Endpunkte gemittelt (= Mitte), bei einer
  // Kurve liegt der tiefste Punkt ohnehin mittig. Bei schrägen Unterkanten
  // wandert die Bohrung bis in die tiefste Ecke.
  const band = 0.35;
  const points = [];
  let fallback = null;
  for (const e of run) {
    const lower = e.a.y <= e.b.y ? e.a : e.b;
    if (!fallback || lower.y < fallback.y) fallback = { x: lower.x, y: lower.y, nx: e.nx, ny: e.ny };
    if (Math.abs(e.a.y - minY) <= band) points.push({ x: e.a.x, nx: e.nx, ny: e.ny });
    if (Math.abs(e.b.y - minY) <= band) points.push({ x: e.b.x, nx: e.nx, ny: e.ny });
  }
  if (!points.length) {
    if (!fallback) return null;
    return { x: fallback.x, y: minY, nx: fallback.nx, ny: fallback.ny };
  }
  let x = 0;
  let nx = 0;
  let ny = 0;
  for (const p of points) {
    x += p.x;
    nx += p.nx;
    ny += p.ny;
  }
  x /= points.length;
  const len = Math.hypot(nx, ny);
  if (len > 1e-6) {
    nx /= len;
    ny /= len;
  } else if (fallback) {
    nx = fallback.nx;
    ny = fallback.ny;
  } else {
    nx = 0;
    ny = -1;
  }
  return { x, y: minY, nx, ny };
}

// --- Teilung Baseplatte --------------------------------------------------

function splitPlate(plate, holes, cfg) {
  const target = Math.min(cfg.maxPrintSize, cfg.splitTarget > 0 ? cfg.splitTarget : cfg.maxPrintSize);
  const gap = Math.max(0.05, cfg.splitGap);
  const cuts = [];
  const warnings = [];
  let count = 0;

  function rec(paths, depth) {
    const b = bbox(paths);
    if (!b) return [];
    if (Math.max(b.width, b.height) <= target + 0.01 || depth > 10 || count > 160) {
      return [paths];
    }
    const horizontal = b.width >= b.height;
    const cut = choosePlateCut(paths, b, horizontal, holes, cuts, cfg);
    if (!cut) {
      warnings.push(`Baseplatte: keine geeignete Schnittlinie gefunden (${b.width.toFixed(0)}×${b.height.toFixed(0)} mm).`);
      return [paths];
    }
    const strip = stripPath(cut.p0, cut.p1, gap);
    const rest = difference(paths, [strip]);
    const pieces = shapesFromPaths(rest).map(shapePaths);
    if (pieces.length < 2) {
      warnings.push("Baseplatte: Schnitt hat das Teil nicht getrennt.");
      return [paths];
    }
    count += pieces.length;
    cuts.push(cut);
    const out = [];
    for (const piece of pieces) out.push(...rec(piece, depth + 1));
    return out;
  }

  const pieces = rec(plate, 0);
  // Teile in Lesereihenfolge
  pieces.sort((a, b) => {
    const ba = bbox(a);
    const bb = bbox(b);
    return ba.minX - bb.minX || ba.minY - bb.minY;
  });
  return { pieces, cuts, warning: warnings.length ? warnings[0] : null };
}

function choosePlateCut(paths, b, horizontal, holes, existingCuts, cfg) {
  const gap = Math.max(0.05, cfg.splitGap);
  const center = horizontal ? (b.minX + b.maxX) / 2 : (b.minY + b.maxY) / 2;
  const span = horizontal ? b.width : b.height;
  const candidates = [center];
  for (let d = 4; d < span * 0.42; d += 4) {
    candidates.push(center + d, center - d);
  }
  let best = null;
  for (const c of candidates) {
    const p0 = horizontal ? { x: c, y: b.minY - 10 } : { x: b.minX - 10, y: c };
    const p1 = horizontal ? { x: c, y: b.maxY + 10 } : { x: b.maxX + 10, y: c };
    // Keine Bohrung darf angeschnitten werden
    let collision = false;
    for (const h of holes) {
      const dist = horizontal ? Math.abs(h.x - c) : Math.abs(h.y - c);
      if (dist < h.r + 2.5) {
        collision = true;
        break;
      }
    }
    if (collision) continue;
    if (existingCuts.some((e) => distancePointToLine(c, center, e.p0, e.p1) < gap + 2)) continue;
    const spans = lineSpans(paths, p0, p1);
    if (!spans.length) continue;
    const widest = spans.reduce((a, s) => (s.width > a.width ? s : a), spans[0]);
    if (widest.width < Math.max(10, cfg.pinDiameter + 4)) continue;
    const strip = stripPath(p0, p1, gap);
    const rest = difference(paths, [strip]);
    const pieces = shapesFromPaths(rest);
    if (pieces.length < 2) continue;
    const sizes = pieces.map((p) => {
      const bb = bbox(shapePaths(p));
      return Math.max(bb.width, bb.height);
    });
    const score = Math.max(...sizes);
    if (score >= Math.max(b.width, b.height) - 1) continue;
    const cut = {
      p0,
      p1,
      horizontal,
      c,
      span: widest,
      pin: {
        x: widest.mid.x,
        y: widest.mid.y,
        nx: horizontal ? 1 : 0,
        ny: horizontal ? 0 : 1,
      },
    };
    if (!best || score < best.score) best = { score, cut };
  }
  return best ? best.cut : null;
}

// --- Teilung Rahmen ------------------------------------------------------

function splitFrameBand(poly, band, cable, frameScrews, cfg) {
  const targetBase = Math.min(cfg.maxPrintSize - 2, cfg.splitTarget > 0 ? cfg.splitTarget : cfg.maxPrintSize - 10);
  const gap = Math.max(0.05, cfg.splitGap);
  const loops = shapesFromPaths(band);
  if (!loops.length) return { pieces: [band], seams: [], warning: null };
  const forbidden = [];
  if (cable) forbidden.push({ x: cable.x, y: cable.y });
  for (const s of frameScrews) forbidden.push({ x: s.x, y: s.y });

  const pieces = [];
  const seams = [];
  let warning = null;

  for (const loop of loops) {
    const loopPaths = shapePaths(loop);
    const lb = bbox(loopPaths);
    if (!lb) continue;
    if (Math.max(lb.width, lb.height) <= cfg.maxPrintSize + 0.01) {
      pieces.push(loopPaths);
      continue;
    }
    const result = splitFrameLoop(loop, targetBase, gap, forbidden, cfg);
    if (result) {
      pieces.push(...result.pieces);
      seams.push(...result.seams);
    } else {
      pieces.push(loopPaths);
      warning = warning || `Rahmen konnte nicht auf ${cfg.maxPrintSize} mm geteilt werden – bitte Druckmaß oder Zielmaß erhöhen.`;
    }
  }

  pieces.sort((a, b) => {
    const ba = bbox(a);
    const bb = bbox(b);
    return ba.minX - bb.minX || ba.minY - bb.minY;
  });
  return { pieces, seams, warning };
}

function splitFrameLoop(loop, targetBase, gap, forbidden, cfg) {
  const loopPaths = shapePaths(loop);
  const points = resamplePath(loop.outer, 2);
  if (points.length < 8) return null;

  const tryCutSet = (cuts) => {
    if (!cuts || !cuts.length) return null;
    for (const halfLen of [1.8, 2.2, 2.8, 3.5, 5, 7]) {
      for (const gw of [gap, gap + 0.1, gap + 0.2]) {
        const strips = [];
        const seams = [];
        for (const idx of cuts) {
          const p = points[idx];
          const n = normalAt(points, idx);
          const a = { x: p.x - n.x * halfLen, y: p.y - n.y * halfLen };
          const c = { x: p.x + n.x * halfLen, y: p.y + n.y * halfLen };
          strips.push(stripPath(a, c, gw));
          seams.push({ p0: a, p1: c, mid: p, dir: { x: n.x, y: n.y } });
        }
        const rest = difference(loopPaths, strips);
        const parts = shapesFromPaths(rest);
        if (parts.length !== cuts.length) continue;
        const piecePaths = parts.map(shapePaths);
        const maxSize = Math.max(...piecePaths.map((p) => {
          const bb = bbox(p);
          return Math.max(bb.width, bb.height);
        }));
        if (maxSize > cfg.maxPrintSize + 0.5) continue;
        return { pieces: piecePaths, seams };
      }
    }
    return null;
  };

  // 1. Formangepasste Schnitte (wie Python-Skript)
  for (let attempt = 0; attempt < 3; attempt++) {
    const target = targetBase * (1 - attempt * 0.18);
    const cuts = chooseRingCuts(points, target, forbidden);
    const result = tryCutSet(cuts);
    if (result) return result;
  }

  // 2. Fallback: gleichmäßige Schnitte mit schrittweise mehr Teilen.
  const total = perimeter(points);
  const target = Math.max(12, Math.min(targetBase, cfg.maxPrintSize - 4));
  const startCount = Math.max(3, Math.ceil(total / target));
  for (let count = startCount; count <= startCount + 16; count++) {
    const cuts = uniformRingCuts(points, count, forbidden, total);
    const result = tryCutSet(cuts);
    if (result) return result;
  }
  return null;
}

function perimeter(points) {
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

function uniformRingCuts(points, count, forbidden, total = null) {
  const n = points.length;
  const len = total ?? perimeter(points);
  if (!len || count < 2) return [];
  const cum = [0];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    cum.push(cum[i] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const cuts = [];
  for (let k = 0; k < count; k++) {
    const targetLen = ((k + 0.5) / count) * len;
    let idx = 0;
    while (idx < n && cum[idx + 1] < targetLen) idx++;
    // Falls der Schnitt auf eine Bohrung fällt, lokal verschieben.
    let chosen = idx % n;
    if (forbidden && forbidden.length) {
      let best = chosen;
      let bestPenalty = Infinity;
      for (let d = -18; d <= 18; d++) {
        const cand = (idx + d + n) % n;
        const p = points[cand];
        let penalty = Math.abs(d) * 0.05;
        for (const f of forbidden) {
          const dist = Math.hypot(p.x - f.x, p.y - f.y);
          if (dist < 14) penalty += (14 - dist) * 10;
        }
        if (penalty < bestPenalty) {
          bestPenalty = penalty;
          best = cand;
        }
      }
      chosen = best;
    }
    if (!cuts.includes(chosen)) cuts.push(chosen);
  }
  return cuts;
}

function chooseRingCuts(points, target, forbidden) {
  const n = points.length;
  const step = Math.max(1, Math.floor(n / 90));
  let best = null;
  for (let start = 0; start < n; start += step) {
    const cuts = greedyRingCuts(points, start, target);
    if (!cuts || !cuts.length) continue;
    let collisions = 0;
    for (const idx of cuts) {
      const p = points[idx];
      if (forbidden.some((f) => Math.hypot(p.x - f.x, p.y - f.y) < 14)) collisions++;
    }
    const score = [collisions, cuts.length];
    if (!best || score[0] < best.score[0] || (score[0] === best.score[0] && score[1] < best.score[1])) {
      best = { score, cuts };
    }
    if (best.score[0] === 0 && best.score[1] <= 2) break;
  }
  return best ? best.cuts : [];
}

function greedyRingCuts(points, start, target) {
  const n = points.length;
  const cuts = [];
  let segStart = start;
  let minX = points[segStart].x, maxX = minX, minY = points[segStart].y, maxY = minY;
  for (let k = 1; k < n; k++) {
    const idx = (start + k) % n;
    const p = points[idx];
    const nMinX = Math.min(minX, p.x), nMaxX = Math.max(maxX, p.x);
    const nMinY = Math.min(minY, p.y), nMaxY = Math.max(maxY, p.y);
    if (Math.max(nMaxX - nMinX, nMaxY - nMinY) > target && k > 2) {
      const prev = (idx - 1 + n) % n;
      if (prev !== segStart) cuts.push(prev);
      segStart = idx;
      minX = maxX = p.x;
      minY = maxY = p.y;
    } else {
      minX = nMinX; maxX = nMaxX; minY = nMinY; maxY = nMaxY;
    }
  }
  if (!cuts.length) return null;
  // Letztes Stück zwischen letztem Schnitt und Start prüfen
  let lMinX = Infinity, lMaxX = -Infinity, lMinY = Infinity, lMaxY = -Infinity;
  const last = cuts[cuts.length - 1];
  let i = last;
  while (true) {
    const p = points[i];
    lMinX = Math.min(lMinX, p.x); lMaxX = Math.max(lMaxX, p.x);
    lMinY = Math.min(lMinY, p.y); lMaxY = Math.max(lMaxY, p.y);
    if (i === start) break;
    i = (i + 1) % n;
  }
  if (Math.max(lMaxX - lMinX, lMaxY - lMinY) > target) return null;
  return cuts;
}

// --- Rahmenlaschen -------------------------------------------------------

function makeRibSpec(poly, seam, cfg) {
  try {
    const ribInner = Math.max(cfg.ribInnerOffset, cfg.wallThickness + 0.1);
    const inner = offset(poly, -ribInner);
    const outer = offset(poly, -(ribInner + cfg.ribThickness));
    if (!inner.length || !outer.length) return null;
    const band = difference(inner, outer);
    if (!band.length) return null;
    const circle = circlePath(seam.mid.x, seam.mid.y, cfg.ribRadius, 40);
    const cut = intersect(band, [circle]);
    if (!cut.length || pathsArea(cut) < 1) return null;
    const dir = seam.dir;
    const len = Math.hypot(dir.x, dir.y) || 1;
    const ux = dir.x / len;
    const uy = dir.y / len;
    const tx = -uy;
    const ty = ux;
    const screws = [
      { x: seam.mid.x + tx * cfg.ribScrewOffset, y: seam.mid.y + ty * cfg.ribScrewOffset },
      { x: seam.mid.x - tx * cfg.ribScrewOffset, y: seam.mid.y - ty * cfg.ribScrewOffset },
    ];
    return { paths: cut, screws, dir: { x: ux, y: uy }, mid: seam.mid };
  } catch {
    return null;
  }
}

// --- Hilfsgeometrie ------------------------------------------------------

function extrudeCylinderGeometry(center, axis, radius, length, segments) {
  try {
    return modelCylinder(center, axis, radius, length, segments);
  } catch {
    return null;
  }
}
