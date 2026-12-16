import { bbox, horizontalSpans } from "./clipper.js";

// Mittellinie (morphologisches Skelett) eines Polygons auf einem Raster:
// Rasterisieren -> Distanztransformation -> Zhang-Suen-Ausdünnung ->
// Graphen in Polylinien zerlegen, kurze Verzweigungen abschneiden.
export function computeCenterlines(paths, opts = {}) {
  const b = bbox(paths);
  if (!b || b.width <= 0 || b.height <= 0) return [];
  const maxDim = Math.max(b.width, b.height);
  const res = opts.resolution || Math.max(0.25, Math.min(0.75, maxDim / 800));
  const pad = 2;
  const x0 = b.minX - pad * res;
  const y0 = b.minY - pad * res;
  const cols = Math.ceil(b.width / res) + pad * 2 + 1;
  const rows = Math.ceil(b.height / res) + pad * 2 + 1;
  const N = rows * cols;
  const mask = new Uint8Array(N);

  for (let r = 0; r < rows; r++) {
    const y = y0 + (r + 0.5) * res;
    if (y < b.minY || y > b.maxY) continue;
    const spans = horizontalSpans(paths, y);
    for (const s of spans) {
      const c0 = Math.max(0, Math.ceil((s.lo - x0) / res - 0.5 - 1e-9));
      const c1 = Math.min(cols - 1, Math.floor((s.hi - x0) / res - 0.5 + 1e-9));
      for (let c = c0; c <= c1; c++) mask[r * cols + c] = 1;
    }
  }

  // Chamfer-Distanztransformation (Abstand zum Rand in Rasterzellen)
  const INF = 1e9;
  const dist = new Float32Array(N);
  for (let i = 0; i < N; i++) dist[i] = mask[i] ? INF : 0;
  const a = 1;
  const dg = Math.SQRT2;
  for (let r = 1; r < rows - 1; r++) {
    const row = r * cols;
    for (let c = 1; c < cols - 1; c++) {
      const i = row + c;
      if (!mask[i]) continue;
      let d = dist[i];
      let v;
      v = dist[i - 1] + a; if (v < d) d = v;
      v = dist[i - cols] + a; if (v < d) d = v;
      v = dist[i - cols - 1] + dg; if (v < d) d = v;
      v = dist[i - cols + 1] + dg; if (v < d) d = v;
      dist[i] = d;
    }
  }
  for (let r = rows - 2; r >= 1; r--) {
    const row = r * cols;
    for (let c = cols - 2; c >= 1; c--) {
      const i = row + c;
      if (!mask[i]) continue;
      let d = dist[i];
      let v;
      v = dist[i + 1] + a; if (v < d) d = v;
      v = dist[i + cols] + a; if (v < d) d = v;
      v = dist[i + cols - 1] + dg; if (v < d) d = v;
      v = dist[i + cols + 1] + dg; if (v < d) d = v;
      dist[i] = d;
    }
  }

  // Zhang-Suen-Ausdünnung auf 1 Pixel Breite
  const sk = new Uint8Array(mask);
  const del = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      del.length = 0;
      for (let r = 1; r < rows - 1; r++) {
        const row = r * cols;
        for (let c = 1; c < cols - 1; c++) {
          const i = row + c;
          if (!sk[i]) continue;
          const p2 = sk[i - cols];
          const p3 = sk[i - cols + 1];
          const p4 = sk[i + 1];
          const p5 = sk[i + cols + 1];
          const p6 = sk[i + cols];
          const p7 = sk[i + cols - 1];
          const p8 = sk[i - 1];
          const p9 = sk[i - cols - 1];
          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;
          let A = 0;
          if (!p2 && p3) A++;
          if (!p3 && p4) A++;
          if (!p4 && p5) A++;
          if (!p5 && p6) A++;
          if (!p6 && p7) A++;
          if (!p7 && p8) A++;
          if (!p8 && p9) A++;
          if (!p9 && p2) A++;
          if (A !== 1) continue;
          if (step === 0) {
            if ((p2 && p4 && p6) || (p4 && p6 && p8)) continue;
          } else if ((p2 && p4 && p8) || (p2 && p6 && p8)) {
            continue;
          }
          del.push(i);
        }
      }
      if (del.length) {
        changed = true;
        for (let k = 0; k < del.length; k++) sk[del[k]] = 0;
      }
    }
  }

  const neighborList = (i) => {
    const out = [];
    if (sk[i - 1]) out.push(i - 1);
    if (sk[i + 1]) out.push(i + 1);
    if (sk[i - cols]) out.push(i - cols);
    if (sk[i + cols]) out.push(i + cols);
    // Diagonale nur, wenn nicht bereits ein orthogonaler Weg existiert
    // (verhindert Dreiecks-Kanten in 2x2-Blöcken des Skeletts).
    if (sk[i - cols - 1] && !sk[i - cols] && !sk[i - 1]) out.push(i - cols - 1);
    if (sk[i - cols + 1] && !sk[i - cols] && !sk[i + 1]) out.push(i - cols + 1);
    if (sk[i + cols - 1] && !sk[i + cols] && !sk[i - 1]) out.push(i + cols - 1);
    if (sk[i + cols + 1] && !sk[i + cols] && !sk[i + 1]) out.push(i + cols + 1);
    return out;
  };
  const deg = new Uint8Array(N);
  const pixels = [];
  for (let r = 1; r < rows - 1; r++) {
    const row = r * cols;
    for (let c = 1; c < cols - 1; c++) {
      const i = row + c;
      if (!sk[i]) continue;
      pixels.push(i);
      deg[i] = neighborList(i).length;
    }
  }
  if (!pixels.length) return [];
  const visited = new Set();
  const covered = new Uint8Array(N);
  const edgeKey = (p, q) => (p < q ? p * N + q : q * N + p);
  const edges = [];
  const nodeEdges = new Map();

  const addEdge = (chain, closed, endpointA, endpointB) => {
    const idx = edges.length;
    edges.push({ chain, closed, a: endpointA, b: endpointB, removed: false });
    if (endpointA != null) {
      if (!nodeEdges.has(endpointA)) nodeEdges.set(endpointA, []);
      nodeEdges.get(endpointA).push(idx);
    }
    if (endpointB != null && endpointB !== endpointA) {
      if (!nodeEdges.has(endpointB)) nodeEdges.set(endpointB, []);
      nodeEdges.get(endpointB).push(idx);
    }
    for (const p of chain) covered[p] = 1;
  };

  const traceFrom = (start, first) => {
    const chain = [start, first];
    visited.add(edgeKey(start, first));
    let prev = start;
    let cur = first;
    while (true) {
      if (deg[cur] !== 2) break;
      let next = null;
      for (const nb of neighborList(cur)) {
        if (nb === prev) continue;
        if (visited.has(edgeKey(cur, nb))) continue;
        next = nb;
        break;
      }
      if (next == null) break;
      visited.add(edgeKey(cur, next));
      chain.push(next);
      prev = cur;
      cur = next;
      if (cur === start) return { chain, closed: true };
    }
    return { chain, closed: false };
  };

  for (const p of pixels) {
    if (deg[p] === 0 || deg[p] === 2) continue;
    for (const nb of neighborList(p)) {
      if (visited.has(edgeKey(p, nb))) continue;
      const tr = traceFrom(p, nb);
      if (tr.closed) addEdge(tr.chain, true, null, null);
      else addEdge(tr.chain, false, p, tr.chain[tr.chain.length - 1]);
    }
  }
  for (const p of pixels) {
    if (covered[p] || deg[p] !== 2) continue;
    const nb = neighborList(p).find((q) => !visited.has(edgeKey(p, q)));
    if (nb == null) continue;
    const tr = traceFrom(p, nb);
    if (tr.closed) addEdge(tr.chain, true, null, null);
  }

  // Kurze tote Verzweigungen abschneiden
  const pruneLen = opts.pruneLength ?? Math.max((opts.railWidth ?? 6) * 1.6, res * 4);
  let pruning = true;
  while (pruning) {
    pruning = false;
    for (const [node, list] of nodeEdges) {
      const live = list.filter((ei) => !edges[ei].removed);
      if (live.length !== 1) continue;
      const ei = live[0];
      const e = edges[ei];
      if (e.closed || e.a == null || e.b == null) continue;
      const other = e.a === node ? e.b : e.a;
      if (other == null || other === node) continue;
      const otherList = nodeEdges.get(other) || [];
      const otherCount = otherList.filter((j) => !edges[j].removed).length;
      if (otherCount < 2) continue;
      if (e.chain.length * res < pruneLen) {
        e.removed = true;
        pruning = true;
      }
    }
  }

  const toPoint = (i) => {
    const r = Math.floor(i / cols);
    const c = i - r * cols;
    return { x: x0 + (c + 0.5) * res, y: y0 + (r + 0.5) * res };
  };

  const simplifyOpen = (pts, eps) => {
    if (pts.length <= 2) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = 1;
    keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [i0, i1] = stack.pop();
      const p0 = pts[i0];
      const p1 = pts[i1];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const l2 = dx * dx + dy * dy;
      let maxD2 = eps * eps;
      let idx = -1;
      for (let i = i0 + 1; i < i1; i++) {
        const p = pts[i];
        let t = l2 > 1e-12 ? ((p.x - p0.x) * dx + (p.y - p0.y) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = p0.x + dx * t;
        const py = p0.y + dy * t;
        const d2 = (p.x - px) ** 2 + (p.y - py) ** 2;
        if (d2 > maxD2) {
          maxD2 = d2;
          idx = i;
        }
      }
      if (idx >= 0) {
        keep[idx] = 1;
        stack.push([i0, idx], [idx, i1]);
      }
    }
    const out = [];
    for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
    return out;
  };

  const simplifyClosed = (pts, eps) => {
    const cleanPts = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const last = cleanPts[cleanPts.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-9) cleanPts.push(p);
    }
    if (cleanPts.length > 1) {
      const first = cleanPts[0];
      const last = cleanPts[cleanPts.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) cleanPts.pop();
    }
    if (cleanPts.length <= 3) return cleanPts;
    let far = 1;
    let best = -1;
    for (let i = 1; i < cleanPts.length; i++) {
      const d2 = (cleanPts[i].x - cleanPts[0].x) ** 2 + (cleanPts[i].y - cleanPts[0].y) ** 2;
      if (d2 > best) {
        best = d2;
        far = i;
      }
    }
    const aPart = cleanPts.slice(0, far + 1);
    const bPart = cleanPts.slice(far).concat([cleanPts[0]]);
    const sa = simplifyOpen(aPart, eps);
    const sb = simplifyOpen(bPart, eps);
    return sa.concat(sb.slice(1, -1));
  };

  const trimOpen = (pts, trim) => {
    if (pts.length < 2) return [];
    const lens = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      lens.push(l);
      total += l;
    }
    if (total <= trim * 2 + 1e-6) return [];
    const atDistance = (d) => {
      let acc = 0;
      for (let i = 0; i < lens.length; i++) {
        const l = lens[i];
        if (acc + l >= d || i === lens.length - 1) {
          const t = l > 1e-12 ? Math.max(0, Math.min(1, (d - acc) / l)) : 0;
          const p = {
            x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
            y: pts[i].y + (pts[i + 1].y - pts[i].y) * t,
          };
          return { p, seg: i, t };
        }
        acc += l;
      }
      return { p: pts[pts.length - 1], seg: lens.length - 1, t: 1 };
    };
    const startCut = atDistance(trim);
    const endCut = atDistance(total - trim);
    const out = [startCut.p];
    for (let i = startCut.seg + 1; i <= endCut.seg; i++) out.push(pts[i]);
    out.push(endCut.p);
    return out;
  };

  const smoothPoints = (pts, closed) => {
    if (pts.length < 3) return pts;
    let cur = pts;
    for (let pass = 0; pass < 3; pass++) {
      const next = cur.map((p, i) => {
        if (!closed && (i === 0 || i === cur.length - 1)) return p;
        const prev = cur[(i - 1 + cur.length) % cur.length];
        const after = cur[(i + 1) % cur.length];
        return {
          x: prev.x * 0.25 + p.x * 0.5 + after.x * 0.25,
          y: prev.y * 0.25 + p.y * 0.5 + after.y * 0.25,
        };
      });
      cur = next;
    }
    return cur;
  };

  const minDistCells = ((opts.railWidth ?? 6) / 2 + 1.5) / res;

  const extendEndpoint = (endPixel, refPixel) => {
    const er = Math.floor(endPixel / cols);
    const ec = endPixel - er * cols;
    const rr = Math.floor(refPixel / cols);
    const rc = refPixel - rr * cols;
    let dr = er - rr;
    let dc = ec - rc;
    const len = Math.hypot(dr, dc) || 1;
    dr /= len;
    dc /= len;
    const added = [];
    let lastR = er;
    let lastC = ec;
    const maxSteps = Math.ceil((cols + rows) / 0.5);
    for (let k = 1; k <= maxSteps; k++) {
      const nr = Math.round(er + dr * 0.5 * k);
      const nc = Math.round(ec + dc * 0.5 * k);
      if (nr <= 0 || nc <= 0 || nr >= rows - 1 || nc >= cols - 1) break;
      if (nr === lastR && nc === lastC) continue;
      const idx = nr * cols + nc;
      if (!mask[idx] || dist[idx] < minDistCells) break;
      added.push(idx);
      lastR = nr;
      lastC = nc;
    }
    return added;
  };

  const eps = Math.max(0.18, res * 0.6);
  const trim = opts.trim ?? Math.max((opts.railWidth ?? 6) * 0.5, 2);
  const result = [];
  for (const e of edges) {
    if (e.removed) continue;
    let chain = e.chain;
    if (e.closed && chain.length > 1 && chain[0] === chain[chain.length - 1]) {
      chain = chain.slice(0, -1);
    }
    if (!e.closed && e.a != null && e.b != null && chain.length >= 2) {
      const refA = chain[Math.min(5, chain.length - 1)];
      const refB = chain[Math.max(0, chain.length - 6)];
      if (deg[e.a] === 1) {
        const addA = extendEndpoint(chain[0], refA);
        if (addA.length) chain = addA.slice().reverse().concat(chain);
      }
      if (deg[e.b] === 1) {
        const addB = extendEndpoint(chain[chain.length - 1], refB);
        if (addB.length) chain = chain.concat(addB);
      }
    }
    let pts = smoothPoints(chain.map(toPoint), e.closed);
    if (pts.length < 2) continue;
    if (e.closed) {
      pts = simplifyClosed(pts, eps);
      if (pts.length >= 3 && polylineLength(pts, true) >= 2) result.push({ points: pts, closed: true });
    } else {
      pts = simplifyOpen(pts, eps);
      pts = trimOpen(pts, trim);
      if (pts.length >= 2 && polylineLength(pts, false) >= 1) result.push({ points: pts, closed: false });
    }
  }
  return result;
}

function polylineLength(points, closed) {
  let total = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}
