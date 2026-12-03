import ClipperLib from "clipper-lib";

export const U = 1000; // Clipper-Einheiten pro Millimeter (0,001 mm)

const {
  Clipper,
  ClipperOffset,
  PolyType,
  ClipType,
  PolyFillType,
  JoinType,
  EndType,
} = ClipperLib;

const NONZERO = PolyFillType.pftNonZero;
const EVENODD = PolyFillType.pftEvenOdd;

export function mm(v) {
  return Math.round(v * U);
}

export function toMM(v) {
  return v / U;
}

export function pathFromPoints(points) {
  return points.map((p) => ({ X: Math.round(p.x * U), Y: Math.round(p.y * U) }));
}

export function pointsFromPath(path) {
  return path.map((p) => ({ x: p.X / U, y: p.Y / U }));
}

export function signedArea(path) {
  let a = 0;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    a += (path[j].X - path[i].X) * (path[j].Y + path[i].Y);
  }
  return a / 2;
}

export function orientation(path) {
  return Clipper.Orientation(path);
}

export function clean(paths, eps = 1) {
  if (!paths || !paths.length) return [];
  let out = Clipper.CleanPolygons(paths, eps);
  out = out.filter((p) => p.length >= 3 && Math.abs(signedArea(p)) > 1);
  return out;
}

export function simplify(paths, fillType = NONZERO) {
  if (!paths || !paths.length) return [];
  return clean(Clipper.SimplifyPolygons(paths, fillType));
}

function execute(subject, clip, clipType, subjectFill = NONZERO, clipFill = NONZERO) {
  const c = new Clipper();
  if (subject && subject.length) c.AddPaths(subject, PolyType.ptSubject, true);
  if (clip && clip.length) c.AddPaths(clip, PolyType.ptClip, true);
  const solution = [];
  c.Execute(clipType, solution, subjectFill, clipFill);
  return clean(solution);
}

export function union(paths, fillType = NONZERO) {
  if (!paths || !paths.length) return [];
  const ft = typeof fillType === "string"
    ? (fillType === "evenodd" ? EVENODD : NONZERO)
    : fillType;
  return execute(paths, null, ClipType.ctUnion, ft, ft);
}

export function difference(subject, clip) {
  if (!subject || !subject.length) return [];
  if (!clip || !clip.length) return clean(subject);
  return execute(subject, clip, ClipType.ctDifference);
}

export function intersect(subject, clip) {
  if (!subject || !subject.length || !clip || !clip.length) return [];
  return execute(subject, clip, ClipType.ctIntersection);
}

export function resolveRings(rings, fillRule = "nonzero", factor = U) {
  // rings: [[{x,y},...], ...] in Nutzer-Einheiten -> gefüllte Clipper-Pfade
  const paths = [];
  for (const ring of rings) {
    if (!ring || ring.length < 3) continue;
    const p = ring.map((pt) => ({
      X: Math.round(pt.x * factor),
      Y: Math.round(pt.y * factor),
    }));
    if (p.length >= 3) paths.push(p);
  }
  if (!paths.length) return [];
  return union(paths, fillRule === "evenodd" ? EVENODD : NONZERO);
}

export function offset(paths, deltaMM, opts = {}) {
  if (!paths || !paths.length) return [];
  const co = new ClipperOffset(opts.miterLimit ?? 8);
  co.ArcTolerance = (opts.arcTolerance ?? 0.02) * U;
  co.AddPaths(paths, opts.join ?? JoinType.jtMiter, EndType.etClosedPolygon);
  const solution = [];
  co.Execute(solution, deltaMM * U);
  return clean(solution);
}

export function bbox(paths) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths || []) {
    for (const p of path) {
      if (p.X < minX) minX = p.X;
      if (p.Y < minY) minY = p.Y;
      if (p.X > maxX) maxX = p.X;
      if (p.Y > maxY) maxY = p.Y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return {
    minX: minX / U,
    minY: minY / U,
    maxX: maxX / U,
    maxY: maxY / U,
    width: (maxX - minX) / U,
    height: (maxY - minY) / U,
  };
}

export function pathsArea(paths) {
  let a = 0;
  for (const p of paths || []) a += signedArea(p);
  return Math.abs(a) / (U * U);
}

export function ensureOrientation(path, ccw) {
  const isCCW = orientation(path);
  if (isCCW === ccw) return path;
  return path.slice().reverse();
}

/**
 * Zerlegt Clipper-Pfade inAußenkonturen mit zugehörigen Löchern.
 * Clipper liefert Außenkonturen CCW und Löcher CW.
 */
export function shapesFromPaths(paths) {
  const cleanPaths = clean(paths || []);
  if (!cleanPaths.length) return [];
  const outers = [];
  const holes = [];
  for (const path of cleanPaths) {
    if (orientation(path)) outers.push(path);
    else holes.push(path);
  }
  // Fallback, falls die Orientierung unerwartet ist
  if (!outers.length) {
    for (const path of holes.splice(0)) outers.push(path.slice().reverse());
  }
  const shapes = outers.map((outer) => ({
    outer: ensureOrientation(outer, true),
    holes: [],
  }));
  for (const hole of holes) {
    // Loch der kleinsten passenden Außenkontur zuordnen
    let best = null;
    let bestArea = Infinity;
    for (const shape of shapes) {
      if (Clipper.PointInPolygon(hole[0], shape.outer) === 0) continue;
      const area = Math.abs(signedArea(shape.outer));
      if (area < bestArea) {
        bestArea = area;
        best = shape;
      }
    }
    if (best) best.holes.push(ensureOrientation(hole, false));
  }
  return shapes.filter((s) => s.outer.length >= 3);
}

export function shapePaths(shape) {
  return [shape.outer, ...shape.holes];
}

export function pathsFromShapes(shapes) {
  const out = [];
  for (const s of shapes) {
    out.push(s.outer);
    out.push(...s.holes);
  }
  return out;
}

export function pointInShape(shape, x, y, unit = U) {
  const p = { X: Math.round(x * unit), Y: Math.round(y * unit) };
  if (Clipper.PointInPolygon(p, shape.outer) !== 1) return false;
  for (const hole of shape.holes) {
    if (Clipper.PointInPolygon(p, hole) === 1) return false;
  }
  return true;
}

export function pointInPaths(paths, x, y) {
  return shapesFromPaths(paths).some((s) => pointInShape(s, x, y));
}

export function pathBounds(path) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of path) {
    minX = Math.min(minX, p.X);
    minY = Math.min(minY, p.Y);
    maxX = Math.max(maxX, p.X);
    maxY = Math.max(maxY, p.Y);
  }
  return { minX: minX / U, minY: minY / U, maxX: maxX / U, maxY: maxY / U };
}

export function circlePath(cx, cy, r, segments = 32) {
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ X: Math.round((cx + Math.cos(a) * r) * U), Y: Math.round((cy + Math.sin(a) * r) * U) });
  }
  return pts;
}

export function rectPath(x0, y0, x1, y1) {
  return pathFromPoints([
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ]);
}

export function stripPath(p0, p1, widthMM) {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * (widthMM / 2);
  const ny = (dx / len) * (widthMM / 2);
  return pathFromPoints([
    { x: p0.x + nx, y: p0.y + ny },
    { x: p1.x + nx, y: p1.y + ny },
    { x: p1.x - nx, y: p1.y - ny },
    { x: p0.x - nx, y: p0.y - ny },
  ]);
}

export function resamplePath(path, stepMM = 2, closed = true) {
  const pts = path.map((p) => ({ x: p.X / U, y: p.Y / U }));
  if (pts.length < 2) return [];
  const segs = [];
  let total = 0;
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segs.push({ a, b, len, start: total });
    total += len;
  }
  if (total <= 1e-9) return [];
  const n = Math.max(8, Math.ceil(total / stepMM));
  const out = [];
  for (let k = 0; k < n; k++) {
    const d = (k / n) * total;
    let seg = segs[0];
    for (const s of segs) {
      if (d >= s.start && d <= s.start + s.len) {
        seg = s;
        break;
      }
    }
    const t = seg.len > 1e-12 ? (d - seg.start) / seg.len : 0;
    out.push({
      x: seg.a.x + (seg.b.x - seg.a.x) * t,
      y: seg.a.y + (seg.b.y - seg.a.y) * t,
    });
  }
  return out;
}

export function normalAt(points, index) {
  const n = points.length;
  const a = points[(index - 1 + n) % n];
  const b = points[(index + 1) % n];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: -dy / len, y: dx / len };
}

/** Horizontale Schnittlinien (x-Bereiche) einer Polygonmenge bei y. */
export function horizontalSpans(paths, y) {
  const ys = Math.round(y * U);
  const xs = [];
  for (const path of paths) {
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
      const a = path[j];
      const b = path[i];
      if ((a.Y <= ys && b.Y > ys) || (b.Y <= ys && a.Y > ys)) {
        const t = (ys - a.Y) / (b.Y - a.Y);
        xs.push(a.X + (b.X - a.X) * t);
      }
    }
  }
  xs.sort((a, b) => a - b);
  const spans = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const lo = xs[i];
    const hi = xs[i + 1];
    if (hi - lo > 1) spans.push({ lo: lo / U, hi: hi / U, width: (hi - lo) / U });
  }
  return spans;
}

/** Span einer Linie (beliebiger Richtung) durch die Geometrie. */
export function lineSpans(paths, p0, p1) {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return [];
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const hits = [];
  for (const path of paths) {
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
      const a = path[j];
      const b = path[i];
      const ax = a.X / U;
      const ay = a.Y / U;
      const bx = b.X / U;
      const by = b.Y / U;
      const da = (ax - p0.x) * nx + (ay - p0.y) * ny;
      const db = (bx - p0.x) * nx + (by - p0.y) * ny;
      if ((da <= 0 && db > 0) || (db <= 0 && da > 0)) {
        const t = da / (da - db);
        const ix = ax + (bx - ax) * t;
        const iy = ay + (by - ay) * t;
        hits.push((ix - p0.x) * ux + (iy - p0.y) * uy);
      }
    }
  }
  hits.sort((a, b) => a - b);
  const spans = [];
  for (let i = 0; i + 1 < hits.length; i += 2) {
    const lo = Math.max(0, hits[i]);
    const hi = Math.min(len, hits[i + 1]);
    if (hi - lo > 1) {
      spans.push({
        a: { x: p0.x + ux * lo, y: p0.y + uy * lo },
        b: { x: p0.x + ux * hi, y: p0.y + uy * hi },
        mid: { x: p0.x + ux * ((lo + hi) / 2), y: p0.y + uy * ((lo + hi) / 2) },
        width: hi - lo,
      });
    }
  }
  return spans;
}

export function distanceToPaths(paths, x, y) {
  let best = Infinity;
  for (const path of paths) {
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
      const a = path[j];
      const b = path[i];
      const ax = a.X / U;
      const ay = a.Y / U;
      const bx = b.X / U;
      const by = b.Y / U;
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 > 1e-12 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const px = ax + dx * t;
      const py = ay + dy * t;
      best = Math.min(best, Math.hypot(x - px, y - py));
    }
  }
  return best;
}

export function unionShapes(shapes) {
  return union(pathsFromShapes(shapes));
}

export const FILL = { NONZERO, EVENODD };
