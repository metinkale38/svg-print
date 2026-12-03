import * as THREE from "three";
import earcut from "earcut";
import { Brush, Evaluator, SUBTRACTION } from "three-bvh-csg";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { shapesFromPaths, pointsFromPath } from "./clipper.js";

let evaluator = null;

function getEvaluator() {
  if (!evaluator) {
    evaluator = new Evaluator();
    evaluator.attributes = ["position", "normal"];
    evaluator.useGroups = false;
    evaluator.consolidateGroups = false;
  }
  return evaluator;
}

/**
 * Trianguliert eine Fläche (Außenkontur + Löcher) und extrudiert sie.
 * Eingabe sind Clipper-Pfade in 0,001-mm-Einheiten.
 */
export function extrudePaths(paths, height, z0 = 0) {
  const shapes = shapesFromPaths(paths);
  if (!shapes.length || height <= 0) return null;
  const positions = [];
  const indices = [];

  for (const shape of shapes) {
    const rings = [shape.outer, ...shape.holes].filter((r) => r.length >= 3);
    if (!rings.length) continue;
    const outer = pointsFromPath(rings[0]);
    if (signed2DArea(outer) < 0) outer.reverse();
    const holeRings = rings.slice(1).map((r) => {
      const pts = pointsFromPath(r);
      if (signed2DArea(pts) > 0) pts.reverse();
      return pts;
    });

    const flat = [];
    const holeIndices = [];
    for (const p of outer) flat.push(p.x, p.y);
    for (const hole of holeRings) {
      holeIndices.push(flat.length / 2);
      for (const p of hole) flat.push(p.x, p.y);
    }
    let tris;
    try {
      tris = earcut(flat, holeIndices, 2);
    } catch {
      continue;
    }
    if (!tris.length) continue;

    const baseIndex = positions.length / 3;
    // Deckfläche
    for (const p of outer) positions.push(p.x, p.y, z0 + height);
    let offset = outer.length;
    for (const hole of holeRings) {
      for (const p of hole) positions.push(p.x, p.y, z0 + height);
      offset += hole.length;
    }
    for (let i = 0; i < tris.length; i += 3) {
      let a = tris[i];
      let b = tris[i + 1];
      let c = tris[i + 2];
      const pa = ringPoint(outer, holeRings, a);
      const pb = ringPoint(outer, holeRings, b);
      const pc = ringPoint(outer, holeRings, c);
      if ((pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x) < 0) {
        const t = b;
        b = c;
        c = t;
      }
      indices.push(baseIndex + a, baseIndex + b, baseIndex + c);
    }

    // Bodenfläche
    const bottomBase = positions.length / 3;
    for (const p of outer) positions.push(p.x, p.y, z0);
    for (const hole of holeRings) {
      for (const p of hole) positions.push(p.x, p.y, z0);
    }
    for (let i = 0; i < tris.length; i += 3) {
      indices.push(bottomBase + tris[i], bottomBase + tris[i + 2], bottomBase + tris[i + 1]);
    }

    // Seitenwände (Außenkonturen CCW, Löcher CW -> gleiche Formel)
    for (const ring of rings) {
      const pts = pointsFromPath(ring);
      const n = pts.length;
      if (n < 3) continue;
      const sideBase = positions.length / 3;
      for (const p of pts) {
        positions.push(p.x, p.y, z0);
        positions.push(p.x, p.y, z0 + height);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const bi = sideBase + i * 2;
        const ti = bi + 1;
        const bj = sideBase + j * 2;
        const tj = bj + 1;
        indices.push(bi, bj, ti);
        indices.push(bj, tj, ti);
      }
    }
  }

  if (!positions.length || !indices.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function ringPoint(outer, holes, idx) {
  if (idx < outer.length) return outer[idx];
  let k = idx - outer.length;
  for (const hole of holes) {
    if (k < hole.length) return hole[k];
    k -= hole.length;
  }
  return outer[0];
}

function signed2DArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += (pts[j].x - pts[i].x) * (pts[j].y + pts[i].y);
  }
  return a / 2;
}

export function modelCylinder(center, axis, radius, length, segments = 24) {
  const geo = new THREE.CylinderGeometry(radius, radius, length, segments, 1, false);
  geo.deleteAttribute("uv");
  const dir = new THREE.Vector3(axis[0], axis[1], axis[2]);
  if (dir.lengthSq() < 1e-12) dir.set(0, 1, 0);
  dir.normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  geo.applyQuaternion(q);
  geo.translate(center[0], center[1], center[2]);
  return geo;
}

export function subtractCylinders(geometry, cylinders) {
  if (!geometry || !cylinders || !cylinders.length) return geometry;
  try {
    const tools = cylinders.map((c) =>
      modelCylinder(c.center, c.axis, c.radius, c.length, c.segments || 20)
    );
    const tool = tools.length === 1 ? tools[0] : mergeGeometries(tools, false);
    if (!tool) return geometry;
    if (!tool.getAttribute("normal")) tool.computeVertexNormals();
    const a = new Brush(geometry);
    a.updateMatrixWorld(true);
    const b = new Brush(tool);
    b.updateMatrixWorld(true);
    const result = getEvaluator().evaluate(a, b, SUBTRACTION);
    const out = result.geometry;
    out.computeBoundingBox();
    out.computeBoundingSphere();
    return out;
  } catch (err) {
    console.warn("CSG-Bohrung fehlgeschlagen:", err);
    return geometry;
  }
}

export function mergeGeometriesSafe(list) {
  const valid = (list || []).filter(Boolean);
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  return mergeGeometries(valid, false);
}

export function geometryBBox(geometry) {
  if (!geometry) return null;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const b = geometry.boundingBox;
  return {
    minX: b.min.x,
    minY: b.min.y,
    minZ: b.min.z,
    maxX: b.max.x,
    maxY: b.max.y,
    maxZ: b.max.z,
    width: b.max.x - b.min.x,
    height: b.max.y - b.min.y,
    depth: b.max.z - b.min.z,
  };
}

export function triangleCount(geometry) {
  if (!geometry) return 0;
  const idx = geometry.getIndex();
  if (idx) return idx.count / 3;
  return (geometry.getAttribute("position")?.count || 0) / 3;
}

export function geometryToOBJ(geometry, name = "mesh") {
  if (!geometry) return "";
  const pos = geometry.getAttribute("position");
  const nor = geometry.getAttribute("normal");
  const index = geometry.getIndex();
  const lines = [];
  lines.push("# SVG Sign Studio – Offline-Export");
  lines.push("# Einheiten: Millimeter, Z ist oben");
  lines.push(`o ${String(name).replace(/\s+/g, "_")}`);
  for (let i = 0; i < pos.count; i++) {
    lines.push(`v ${fmt(pos.getX(i))} ${fmt(pos.getY(i))} ${fmt(pos.getZ(i))}`);
  }
  if (nor) {
    for (let i = 0; i < nor.count; i++) {
      lines.push(`vn ${fmt(nor.getX(i))} ${fmt(nor.getY(i))} ${fmt(nor.getZ(i))}`);
    }
  }
  const faceCount = index ? index.count / 3 : pos.count / 3;
  for (let f = 0; f < faceCount; f++) {
    if (index) {
      const a = index.getX(f * 3) + 1;
      const b = index.getX(f * 3 + 1) + 1;
      const c = index.getX(f * 3 + 2) + 1;
      lines.push(nor ? `f ${a}//${a} ${b}//${b} ${c}//${c}` : `f ${a} ${b} ${c}`);
    } else {
      const a = f * 3 + 1;
      lines.push(nor ? `f ${a}//${a} ${a + 1}//${a + 1} ${a + 2}//${a + 2}` : `f ${a} ${a + 1} ${a + 2}`);
    }
  }
  return lines.join("\n") + "\n";
}

function fmt(v) {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? "0" : String(r);
}

/**
 * EPS-Export der Oberplatten-Silhouetten. 1 EPS-Einheit = 1 mm (wie im
 * Python-Skript). Löcher bleiben über die Pfadrichtung erhalten.
 */
export function pathsToEPS(paths, opts = {}) {
  const margin = opts.margin ?? 2;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (const p of path) {
      minX = Math.min(minX, p.X / 1000);
      minY = Math.min(minY, p.Y / 1000);
      maxX = Math.max(maxX, p.X / 1000);
      maxY = Math.max(maxY, p.Y / 1000);
    }
  }
  if (!Number.isFinite(minX)) throw new Error("EPS: keine Geometrie");
  const x0 = minX - margin;
  const y0 = minY - margin;
  const x1 = maxX + margin;
  const y1 = maxY + margin;
  const lines = [
    "%!PS-Adobe-3.0 EPSF-3.0",
    "%%Creator: SVG Sign Studio (offline)",
    `%%BoundingBox: ${Math.floor(x0)} ${Math.floor(y0)} ${Math.ceil(x1)} ${Math.ceil(y1)}`,
    `%%HiResBoundingBox: ${x0.toFixed(3)} ${y0.toFixed(3)} ${x1.toFixed(3)} ${y1.toFixed(3)}`,
    "%%DocumentData: Clean7Bit",
    "%%EndComments",
    "%% 1 EPS-Einheit = 1 mm",
    "1 setlinewidth",
    "0 setgray",
    "newpath",
  ];
  for (const path of paths) {
    if (path.length < 3) continue;
    const p0 = path[0];
    lines.push(`${fmt(p0.X / 1000)} ${fmt(p0.Y / 1000)} moveto`);
    for (let i = 1; i < path.length; i++) {
      const p = path[i];
      lines.push(`${fmt(p.X / 1000)} ${fmt(p.Y / 1000)} lineto`);
    }
    lines.push("closepath");
  }
  lines.push("fill");
  lines.push("showpage");
  lines.push("%%EOF");
  return lines.join("\n") + "\n";
}

export function transformGeometry(geometry, matrix) {
  const g = geometry.clone();
  g.applyMatrix4(matrix);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}
