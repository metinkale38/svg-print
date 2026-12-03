import {
  resolveRings,
  union,
  shapesFromPaths,
  shapePaths,
  pathFromPoints,
  bbox as pathsBBox,
  U,
} from "./clipper.js";

const IDENT = [1, 0, 0, 1, 0, 0];
const NUMBER_RE = /[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g;
const TOKEN_RE = /[MmZzLlHhVvCcSsQqTtAa]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g;

export function parseSvg(svgText, options = {}) {
  const Parser = options.DOMParser || globalThis.DOMParser;
  if (!Parser) throw new Error("DOMParser ist nicht verfügbar.");
  const doc = new Parser().parseFromString(svgText, "image/svg+xml");
  const err = doc.getElementsByTagName("parsererror")[0];
  if (err) throw new Error("SVG konnte nicht gelesen werden: " + (err.textContent || "").slice(0, 200));
  const root = doc.documentElement;
  if (!root || root.localName !== "svg") throw new Error("Keine <svg>-Wurzel gefunden.");

  const css = collectCss(root);
  const elements = [];
  const warnings = [];
  const stats = { skippedFillNone: 0, skippedHidden: 0, unsupported: new Set() };
  const visited = new Set();

  function walk(elem, parentMatrix, inherited, depth = 0) {
    if (!elem || depth > 30) return;
    const tag = elem.localName;
    if (tag === "defs" || tag === "clipPath" || tag === "mask" || tag === "pattern" ||
        tag === "marker" || tag === "symbol" || tag === "metadata" || tag === "title" ||
        tag === "desc" || tag === "style" || tag === "script") {
      return;
    }
    const style = computedStyle(elem, inherited, css);
    if (style.hidden) {
      stats.skippedHidden++;
      return;
    }
    let m = mul(parentMatrix, parseTransform(elem.getAttribute("transform")));
    if (tag === "svg" && depth > 0) {
      m = mul(m, [1, 0, 0, 1, num(elem.getAttribute("x")), num(elem.getAttribute("y"))]);
    }

    if (tag === "use") {
      const href = elem.getAttribute("href") || elem.getAttribute("xlink:href") || elem.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      if (href && href.startsWith("#")) {
        const id = href.slice(1);
        const ref = findById(doc, id);
        if (ref && !visited.has(ref)) {
          visited.add(ref);
          const useM = mul(m, [1, 0, 0, 1, num(elem.getAttribute("x")), num(elem.getAttribute("y"))]);
          if (ref.localName === "symbol") {
            for (const child of Array.from(ref.children || [])) walk(child, useM, style, depth + 1);
          } else {
            walk(ref, useM, style, depth + 1);
          }
          visited.delete(ref);
        } else if (!ref) {
          warnings.push(`<use> verweist auf unbekannte ID „${id}“.`);
        }
      }
      return;
    }

    if (isDrawable(tag)) {
      if (style.fill === "none" || style.fill === "transparent" || style.opacity === 0 || style.fillOpacity === 0) {
        stats.skippedFillNone++;
        return;
      }
      let rings = elementRings(elem, options.curveQuality || 48);
      if (rings.length) {
        rings = rings.map((ring) => ring.map((p) => applyMatrix(m, p)));
        const bb = ringsBBox(rings);
        if (bb && bb.width > 1e-7 && bb.height > 1e-7) {
          elements.push({
            tag,
            id: elem.getAttribute("id") || "",
            label: elementLabel(elem),
            fill: normalizePaint(style.fill),
            fillRule: style.fillRule,
            rings,
            bbox: bb,
          });
          return;
        }
      }
    } else if (!["g", "svg", "a", "switch"].includes(tag)) {
      if (elem.children && elem.children.length === 0) stats.unsupported.add(tag);
    }

    for (const child of Array.from(elem.children || [])) {
      walk(child, m, style, depth + 1);
    }
  }

  walk(root, IDENT, { fill: "#000000", fillRule: "nonzero", opacity: 1, fillOpacity: 1 }, 0);

  if (!elements.length) {
    throw new Error(
      "Keine gefüllten SVG-Elemente gefunden. Das Tool benötigt Flächen (path, polygon, rect, circle, ellipse) mit einer Füllung – reine Linien/Strokes werden nicht unterstützt."
    );
  }
  if (stats.skippedFillNone > 0) {
    warnings.push(`${stats.skippedFillNone} Element(e) ohne Füllung (fill="none") wurden übersprungen.`);
  }
  if (stats.unsupported.size) {
    warnings.push(`Nicht unterstützte Elemente ignoriert: ${Array.from(stats.unsupported).join(", ")}.`);
  }
  if (stats.unsupported.has("text")) {
    warnings.push('Text-Elemente werden nicht extrudiert. Bitte Text im SVG in Pfade umwandeln (z. B. „Objekt → Pfad“).');
  }
  return { elements, warnings, doc };
}

function isDrawable(tag) {
  return ["path", "polygon", "polyline", "rect", "circle", "ellipse"].includes(tag);
}

function findById(doc, id) {
  if (doc.getElementById) {
    const el = doc.getElementById(id);
    if (el) return el;
  }
  try {
    return doc.querySelector('[id="' + id.replace(/"/g, '\\"') + '"]');
  } catch {
    return null;
  }
}

function elementLabel(elem) {
  return (
    elem.getAttribute("inkscape:label") ||
    elem.getAttribute("data-name") ||
    elem.getAttribute("aria-label") ||
    elem.getAttribute("id") ||
    (elem.getElementsByTagName("title")[0]?.textContent || "").trim()
  );
}

function normalizePaint(fill) {
  const f = String(fill || "#000000").trim().toLowerCase();
  if (!f || f === "none") return null;
  if (f.startsWith("url(")) return "url";
  return f;
}

function collectCss(root) {
  const rules = [];
  let index = 0;
  for (const styleEl of Array.from(root.getElementsByTagName("style"))) {
    const text = styleEl.textContent || "";
    const re = /([^{}]+)\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(text))) {
      const selectors = m[1].split(",").map((s) => s.trim()).filter(Boolean);
      const decls = parseDeclarations(m[2]);
      for (const selector of selectors) {
        const spec = selectorSpecificity(selector);
        if (spec >= 0) rules.push({ selector, spec, order: index++, decls });
      }
    }
  }
  rules.sort((a, b) => a.spec - b.spec || a.order - b.order);
  return rules;
}

function selectorSpecificity(selector) {
  let s = selector.trim();
  if (!s || /[\s>+~:\[\]]/.test(s)) return -1; // komplexe Selektoren nicht unterstützt
  let spec = 0;
  if (s.startsWith("#")) {
    spec = 100;
    s = s.slice(1);
  } else if (s.startsWith(".")) {
    spec = 10;
    s = s.slice(1);
  } else {
    const dot = s.indexOf(".");
    if (dot >= 0) {
      spec = 1 + 10;
    } else {
      spec = 1;
    }
  }
  return spec;
}

function matchesSelector(elem, selector) {
  const s = selector.trim();
  let rest = s;
  if (s.startsWith("#")) return elem.getAttribute("id") === s.slice(1);
  if (s.startsWith(".")) return classList(elem).includes(s.slice(1));
  const dot = s.indexOf(".");
  if (dot >= 0) {
    const tag = s.slice(0, dot);
    const cls = s.slice(dot + 1);
    return elem.localName === tag && classList(elem).includes(cls);
  }
  return elem.localName === rest;
}

function classList(elem) {
  return String(elem.getAttribute("class") || "").split(/\s+/).filter(Boolean);
}

function parseDeclarations(text) {
  const out = {};
  for (const part of String(text || "").split(";")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function computedStyle(elem, inherited, css) {
  const decls = {};
  for (const rule of css) {
    if (matchesSelector(elem, rule.selector)) Object.assign(decls, rule.decls);
  }
  Object.assign(decls, parseDeclarations(elem.getAttribute("style")));
  const get = (name, attr) => {
    if (decls[name] != null) return decls[name];
    if (elem.hasAttribute(attr || name)) return elem.getAttribute(attr || name);
    return undefined;
  };
  const fill = get("fill") ?? inherited.fill;
  const fillRule = get("fill-rule") ?? inherited.fillRule;
  const display = get("display");
  const visibility = get("visibility");
  const opacityRaw = get("opacity");
  const fillOpacityRaw = get("fill-opacity");
  const opacity = opacityRaw != null ? parseFloat(opacityRaw) : inherited.opacity ?? 1;
  const fillOpacity = fillOpacityRaw != null ? parseFloat(fillOpacityRaw) : inherited.fillOpacity ?? 1;
  return {
    fill,
    fillRule: fillRule || "nonzero",
    opacity: Number.isFinite(opacity) ? opacity : 1,
    fillOpacity: Number.isFinite(fillOpacity) ? fillOpacity : 1,
    hidden:
      String(display).toLowerCase() === "none" ||
      ["hidden", "collapse"].includes(String(visibility).toLowerCase()) ||
      opacity === 0 ||
      fillOpacity === 0,
  };
}

// --- Transformationen ----------------------------------------------------

export function parseTransform(str) {
  let m = IDENT;
  if (!str) return m;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match;
  while ((match = re.exec(str))) {
    const name = match[1].toLowerCase();
    const v = (match[2].match(NUMBER_RE) || []).map(Number);
    let t = IDENT;
    if (name === "matrix" && v.length >= 6) t = [v[0], v[1], v[2], v[3], v[4], v[5]];
    else if (name === "translate") t = [1, 0, 0, 1, v[0] || 0, v[1] || 0];
    else if (name === "scale") t = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    else if (name === "rotate") {
      const a = ((v[0] || 0) * Math.PI) / 180;
      const cx = v[1] || 0;
      const cy = v[2] || 0;
      const r = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
      t = mul(mul([1, 0, 0, 1, cx, cy], r), [1, 0, 0, 1, -cx, -cy]);
    } else if (name === "skewx") t = [1, 0, Math.tan(((v[0] || 0) * Math.PI) / 180), 1, 0, 0];
    else if (name === "skewy") t = [1, Math.tan(((v[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    m = mul(m, t);
  }
  return m;
}

function mul(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function applyMatrix(m, p) {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

function ringsBBox(rings) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    for (const p of ring) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

// --- Elemente -> Ringe ---------------------------------------------------

function elementRings(elem, quality) {
  const tag = elem.localName;
  if (tag === "path") return parsePath(elem.getAttribute("d") || "", quality);
  if (tag === "polygon" || tag === "polyline") {
    const vals = (elem.getAttribute("points") || "").match(NUMBER_RE)?.map(Number) || [];
    const pts = [];
    for (let i = 0; i + 1 < vals.length; i += 2) pts.push({ x: vals[i], y: vals[i + 1] });
    return pts.length >= 3 ? [pts] : [];
  }
  if (tag === "rect") {
    const x = num(elem.getAttribute("x"));
    const y = num(elem.getAttribute("y"));
    const w = num(elem.getAttribute("width"));
    const h = num(elem.getAttribute("height"));
    if (w <= 0 || h <= 0) return [];
    let rx = num(elem.getAttribute("rx"));
    let ry = num(elem.getAttribute("ry"));
    if (rx > 0 && ry <= 0) ry = rx;
    if (ry > 0 && rx <= 0) rx = ry;
    rx = Math.min(rx, w / 2);
    ry = Math.min(ry, h / 2);
    if (rx <= 0 || ry <= 0) {
      return [[{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]];
    }
    const pts = [];
    const seg = 16;
    const corners = [
      [x + w - rx, y + ry, -Math.PI / 2, 0],
      [x + w - rx, y + h - ry, 0, Math.PI / 2],
      [x + rx, y + h - ry, Math.PI / 2, Math.PI],
      [x + rx, y + ry, Math.PI, (3 * Math.PI) / 2],
    ];
    for (const [cx, cy, a0, a1] of corners) {
      for (let i = 0; i <= seg; i++) {
        const a = a0 + ((a1 - a0) * i) / seg;
        pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
      }
    }
    return [pts];
  }
  if (tag === "circle" || tag === "ellipse") {
    const cx = num(elem.getAttribute("cx"));
    const cy = num(elem.getAttribute("cy"));
    let rx;
    let ry;
    if (tag === "circle") {
      rx = ry = num(elem.getAttribute("r"));
    } else {
      rx = num(elem.getAttribute("rx"));
      ry = num(elem.getAttribute("ry"));
    }
    if (rx <= 0 || ry <= 0) return [];
    const pts = [];
    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
    }
    return [pts];
  }
  return [];
}

// --- SVG-Pfadparser ------------------------------------------------------

export function parsePath(d, quality = 48) {
  const tokens = d.match(TOKEN_RE) || [];
  const rings = [];
  let ring = [];
  let current = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };
  let prevCubic = null;
  let prevQuad = null;
  let cmd = null;
  let i = 0;

  const isCmd = (t) => /^[A-Za-z]$/.test(t);
  const readNum = () => {
    while (i < tokens.length && !isCmd(tokens[i])) {
      const t = tokens[i];
      if (t === "") {
        i++;
        continue;
      }
      const v = Number(t);
      i++;
      return v;
    }
    return NaN;
  };
  // SVG erlaubt Flaggen ohne Trennzeichen, z. B. "A30 50 0 01162.5 20".
  const readFlag = () => {
    if (i >= tokens.length || isCmd(tokens[i])) return NaN;
    const t = tokens[i];
    if (!/^[01]/.test(t)) return NaN;
    if (t.length > 1) {
      tokens[i] = t.slice(1);
      return Number(t[0]);
    }
    i++;
    return Number(t);
  };
  const hasNum = () => i < tokens.length && !isCmd(tokens[i]);
  const add = (p) => {
    if (!ring.length || ring[ring.length - 1].x !== p.x || ring[ring.length - 1].y !== p.y) ring.push(p);
  };
  const finishRing = () => {
    if (ring.length >= 3) {
      const a = ring[0];
      const b = ring[ring.length - 1];
      if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) ring.pop();
      if (ring.length >= 3) rings.push(ring);
    }
    ring = [];
  };

  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i];
      i++;
    } else if (!cmd) {
      i++;
      continue;
    }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();

    if (C === "Z") {
      finishRing();
      current = { x: start.x, y: start.y };
      prevCubic = prevQuad = null;
      continue;
    }

    if (C === "M") {
      const x = readNum();
      const y = readNum();
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      finishRing();
      current = { x: rel ? current.x + x : x, y: rel ? current.y + y : y };
      start = { ...current };
      ring = [current];
      prevCubic = prevQuad = null;
      // weitere Koordinatenpaare werden zu Linien
      while (hasNum()) {
        const lx = readNum();
        const ly = readNum();
        if (!Number.isFinite(lx) || !Number.isFinite(ly)) break;
        current = { x: rel ? current.x + lx : lx, y: rel ? current.y + ly : ly };
        add(current);
      }
      continue;
    }

    if (!ring.length) {
      ring = [current];
      start = { ...current };
    }

    if (C === "L") {
      while (hasNum()) {
        const x = readNum();
        const y = readNum();
        if (!Number.isFinite(x) || !Number.isFinite(y)) break;
        current = { x: rel ? current.x + x : x, y: rel ? current.y + y : y };
        add(current);
      }
      prevCubic = prevQuad = null;
    } else if (C === "H") {
      while (hasNum()) {
        const x = readNum();
        if (!Number.isFinite(x)) break;
        current = { x: rel ? current.x + x : x, y: current.y };
        add(current);
      }
      prevCubic = prevQuad = null;
    } else if (C === "V") {
      while (hasNum()) {
        const y = readNum();
        if (!Number.isFinite(y)) break;
        current = { x: current.x, y: rel ? current.y + y : y };
        add(current);
      }
      prevCubic = prevQuad = null;
    } else if (C === "C" || C === "S") {
      while (hasNum()) {
        const p0 = { ...current };
        let c1;
        if (C === "C") {
          const x1 = readNum();
          const y1 = readNum();
          const x2 = readNum();
          const y2 = readNum();
          const x = readNum();
          const y = readNum();
          if (![x1, y1, x2, y2, x, y].every(Number.isFinite)) break;
          c1 = { x: rel ? p0.x + x1 : x1, y: rel ? p0.y + y1 : y1 };
          const c2 = { x: rel ? p0.x + x2 : x2, y: rel ? p0.y + y2 : y2 };
          const p1 = { x: rel ? p0.x + x : x, y: rel ? p0.y + y : y };
          sampleCubic(p0, c1, c2, p1, quality).forEach(add);
          prevCubic = c2;
          current = p1;
          prevQuad = null;
        } else {
          const x2 = readNum();
          const y2 = readNum();
          const x = readNum();
          const y = readNum();
          if (![x2, y2, x, y].every(Number.isFinite)) break;
          c1 = prevCubic
            ? { x: 2 * p0.x - prevCubic.x, y: 2 * p0.y - prevCubic.y }
            : { ...p0 };
          const c2 = { x: rel ? p0.x + x2 : x2, y: rel ? p0.y + y2 : y2 };
          const p1 = { x: rel ? p0.x + x : x, y: rel ? p0.y + y : y };
          sampleCubic(p0, c1, c2, p1, quality).forEach(add);
          prevCubic = c2;
          prevQuad = null;
          current = p1;
        }
      }
    } else if (C === "Q" || C === "T") {
      const p0 = { ...current };
      while (hasNum()) {
        let c;
        let p1;
        if (C === "Q") {
          const x1 = readNum();
          const y1 = readNum();
          const x = readNum();
          const y = readNum();
          if (![x1, y1, x, y].every(Number.isFinite)) break;
          c = { x: rel ? p0.x + x1 : x1, y: rel ? p0.y + y1 : y1 };
          p1 = { x: rel ? p0.x + x : x, y: rel ? p0.y + y : y };
        } else {
          const x = readNum();
          const y = readNum();
          if (![x, y].every(Number.isFinite)) break;
          c = prevQuad ? { x: 2 * p0.x - prevQuad.x, y: 2 * p0.y - prevQuad.y } : { ...p0 };
          p1 = { x: rel ? p0.x + x : x, y: rel ? p0.y + y : y };
        }
        sampleQuadratic(p0, c, p1, quality).forEach(add);
        prevQuad = c;
        prevCubic = null;
        current = p1;
        p0.x = p1.x;
        p0.y = p1.y;
      }
    } else if (C === "A") {
      while (hasNum()) {
        const rx = readNum();
        const ry = readNum();
        const rot = readNum();
        const large = readFlag();
        const sweep = readFlag();
        const x = readNum();
        const y = readNum();
        if (![rx, ry, rot, large, sweep, x, y].every(Number.isFinite)) break;
        const p1 = { x: rel ? current.x + x : x, y: rel ? current.y + y : y };
        sampleArc(current, rx, ry, rot, large !== 0, sweep !== 0, p1, quality).forEach(add);
        current = p1;
        prevCubic = prevQuad = null;
      }
    } else {
      // Unbekanntes Kommando: Argumente überspringen
      while (hasNum()) i++;
    }
  }
  finishRing();
  return rings;
}

function sampleCubic(p0, p1, p2, p3, quality) {
  const len = dist(p0, p1) + dist(p1, p2) + dist(p2, p3);
  const steps = Math.max(4, Math.min(quality, Math.ceil((quality * Math.sqrt(len / 64)) / 2)));
  const out = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}

function sampleQuadratic(p0, p1, p2, quality) {
  const len = dist(p0, p1) + dist(p1, p2);
  const steps = Math.max(4, Math.min(quality, Math.ceil((quality * Math.sqrt(len / 64)) / 2)));
  const out = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    });
  }
  return out;
}

function sampleArc(p0, rx0, ry0, phiDeg, largeArc, sweep, p1, quality) {
  let rx = Math.abs(rx0);
  let ry = Math.abs(ry0);
  if (rx < 1e-9 || ry < 1e-9 || (p0.x === p1.x && p0.y === p1.y)) return [{ ...p1 }];
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (p0.x - p1.x) / 2;
  const dy = (p0.y - p1.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = rx2 * ry2 - rx2 * y1 * y1 - ry2 * x1 * x1;
  const den = rx2 * y1 * y1 + ry2 * x1 * x1;
  const coef = (largeArc !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, num / den));
  const cx1 = coef * ((rx * y1) / ry);
  const cy1 = coef * (-(ry * x1) / rx);
  const cx = cos * cx1 - sin * cy1 + (p0.x + p1.x) / 2;
  const cy = sin * cx1 + cos * cy1 + (p0.y + p1.y) / 2;
  const ang = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    let a = Math.acos(Math.max(-1, Math.min(1, dot / (len || 1))));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const ux = (x1 - cx1) / rx;
  const uy = (y1 - cy1) / ry;
  const vx = (-x1 - cx1) / rx;
  const vy = (-y1 - cy1) / ry;
  let theta = ang(1, 0, ux, uy);
  let dtheta = ang(ux, uy, vx, vy);
  if (!sweep && dtheta > 0) dtheta -= Math.PI * 2;
  if (sweep && dtheta < 0) dtheta += Math.PI * 2;
  const steps = Math.max(6, Math.ceil((Math.abs(dtheta) / (Math.PI * 2)) * quality * 2));
  const out = [];
  for (let s = 1; s <= steps; s++) {
    const a = theta + (dtheta * s) / steps;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    out.push({
      x: cx + rx * ca * cos - ry * sa * sin,
      y: cy + rx * ca * sin + ry * sa * cos,
    });
  }
  return out;
}

function dist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

// --- Analyse: Gruppierung, Maßstab, Bauteile -----------------------------

export function analyzeSvg(svgText, cfg, options = {}) {
  const parsed = parseSvg(svgText, { curveQuality: cfg.curveQuality, ...options });
  const { elements } = parsed;
  const warnings = [...parsed.warnings];

  // 1. Gruppen nach Modus
  let groups;
  if (cfg.groupMode === "color") {
    const map = new Map();
    for (const el of elements) {
      const key = el.fill || "#000000";
      if (!map.has(key)) map.set(key, { label: el.label || key, fill: key, elements: [] });
      map.get(key).elements.push(el);
    }
    groups = Array.from(map.values());
  } else if (cfg.groupMode === "element") {
    groups = elements.map((el, i) => ({
      label: el.label || `Element ${i + 1}`,
      fill: el.fill,
      elements: [el],
    }));
  } else {
    groups = [{ label: "Teil", fill: elements[0].fill, elements }];
  }

  // 2. Elemente zu Flächen auflösen und in SVG-Einheiten vereinen
  const FACTOR = 1000; // 0,001 SVG-Einheit

  // Referenzhöhe wie im Python-Skript aus der Mehrheitsfarbe (Text) bestimmen,
  // damit ein großes Logo die Buchstaben-Referenz nicht verfälscht.
  const fillCounts = new Map();
  for (const el of elements) {
    const key = el.fill || "#000000";
    fillCounts.set(key, (fillCounts.get(key) || 0) + 1);
  }
  const majorityFill = Array.from(fillCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
  const referenceShapes = [];
  try {
    const refElementPaths = [];
    for (const el of elements) {
      if ((el.fill || "#000000") !== majorityFill) continue;
      const p = resolveRings(el.rings, el.fillRule, FACTOR);
      if (p.length) refElementPaths.push(p);
    }
    if (refElementPaths.length) {
      const refUnion = union(refElementPaths.flat(), "nonzero");
      referenceShapes.push(...shapesFromPaths(refUnion));
    }
  } catch {
    /* Fallback: alle Bauteile */
  }

  const rawGroups = [];
  for (const group of groups) {
    const elementPaths = [];
    for (const el of group.elements) {
      const p = resolveRings(el.rings, el.fillRule, FACTOR);
      if (p.length) elementPaths.push(p);
    }
    if (!elementPaths.length) continue;
    const all = union(elementPaths.flat(), "nonzero");
    const shapes = shapesFromPaths(all);
    if (!shapes.length) continue;
    rawGroups.push({ ...group, shapes });
  }
  if (!rawGroups.length) throw new Error("Aus dem SVG konnten keine Flächen erzeugt werden.");

  // 3. Referenzhöhe und Skalierung bestimmen
  const comps = [];
  for (const group of rawGroups) {
    for (const shape of group.shapes) {
      const b = pathsBBox(shapePaths(shape));
      if (!b || b.width <= 1e-9 || b.height <= 1e-9) continue;
      comps.push({ group, shape, b });
    }
  }
  if (!comps.length) throw new Error("Keine gültigen Bauteile im SVG gefunden.");
  const gx0 = Math.min(...comps.map((c) => c.b.minX));
  const gy0 = Math.min(...comps.map((c) => c.b.minY));
  const gx1 = Math.max(...comps.map((c) => c.b.maxX));
  const gy1 = Math.max(...comps.map((c) => c.b.maxY));
  const overallW = gx1 - gx0;
  const overallH = gy1 - gy0;
  const maxCompH = Math.max(...comps.map((c) => c.b.height));
  const refComps = referenceShapes
    .map((shape) => {
      const b = pathsBBox(shapePaths(shape));
      return b ? { shape, b } : null;
    })
    .filter((c) => c && c.b.width > 1e-9 && c.b.height > 1e-9);
  const refBase = refComps.length ? refComps : comps;
  const refMaxH = Math.max(...refBase.map((c) => c.b.height));
  const narrow = refBase.filter((c) => c.b.width < 0.35 * c.b.height && c.b.height > 0.5 * refMaxH);
  let referenceHeight = refMaxH;
  let referenceSource = "höchstes Textbauteil";
  if (narrow.length) {
    referenceHeight = Math.max(...narrow.map((c) => c.b.height));
    referenceSource = "schmaler Referenzbuchstabe";
  }
  let scale;
  if (cfg.scaleMode === "height") scale = cfg.targetHeight / overallH;
  else if (cfg.scaleMode === "width") scale = cfg.targetWidth / overallW;
  else if (cfg.scaleMode === "factor") scale = cfg.scaleFactor;
  else scale = cfg.referenceHeight / referenceHeight;
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("Ungültiger Maßstab.");

  // 4. Auf mm skalieren, y-Achse spiegeln, nach links/unten normalisieren
  const parts = [];
  const usedLabels = new Map();
  let partColorIndex = 0;
  for (const comp of comps) {
    const src = shapePaths(comp.shape);
    const transformed = src.map((path) =>
      pathFromPoints(
        path.map((p) => ({
          x: (p.X / FACTOR - gx0) * scale,
          y: (gy1 - p.Y / FACTOR) * scale,
        }))
      )
    );
    const scaled = union(transformed, "nonzero");
    for (const shape of shapesFromPaths(scaled)) {
      const shapeB = pathsBBox(shapePaths(shape));
      if (!shapeB || shapeB.width < 0.01 || shapeB.height < 0.01) continue;
      const base = comp.group.label || "Teil";
      const baseKey = cleanLabel(base);
      const n = (usedLabels.get(baseKey) || 0) + 1;
      usedLabels.set(baseKey, n);
      let label = base;
      if (rawGroups.length === 1 && comp.group.label === "Teil") label = "Teil";
      if (n > 1 || comps.length > 1) label = `${base} ${String(n).padStart(2, "0")}`;
      parts.push({
        label,
        fill: comp.group.fill || "#000000",
        paths: shapePaths(shape),
        bbox: shapeB,
        sourceLabel: comp.group.label || "",
        colorIndex: partColorIndex++,
      });
    }
  }

  // Lesereihenfolge: primär X, dann Y
  parts.sort((a, b) => a.bbox.minX - b.bbox.minX || a.bbox.maxY - b.bbox.maxY);
  // Labels ohne Doppelungen neu durchnummerieren
  const seen = new Map();
  for (const part of parts) {
    const key = cleanLabel(part.sourceLabel || part.label.replace(/\s+\d+$/, "")) || "Teil";
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    if (parts.length > 1) {
      part.label = `${key} ${String(n).padStart(2, "0")}`;
    } else {
      part.label = key;
    }
  }

  const mmBounds = {
    minX: 0,
    minY: 0,
    maxX: overallW * scale,
    maxY: overallH * scale,
    width: overallW * scale,
    height: overallH * scale,
  };

  return {
    parts,
    warnings,
    scale,
    referenceHeight,
    referenceSource,
    elementCount: elements.length,
    svgBounds: { width: overallW, height: overallH },
    bounds: mmBounds,
  };
}

export function cleanLabel(label) {
  return String(label || "Teil")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\/:*?"<>|]/g, "_")
    .slice(0, 48) || "Teil";
}
