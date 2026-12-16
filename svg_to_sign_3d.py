#!/usr/bin/env python3
"""
svg_to_sign_3d.py

Erzeugt aus einer SVG-Datei 3D-Modelle fuer eine Leuchtreklame.

Fuer jedes sichtbare Buchstaben-/Logo-Element werden erzeugt:
  * Rahmen: Seitenwaende, 1.2 mm stark, 80 mm (8 cm) hoch, oben/unten offen,
    mit je einem 3-mm-Entwaesserungsloch mittig in der Wandhoehe an jeder
    unteren Seite (Default Z = 40 mm; per --drain-z-mm aenderbar).
  * Baseplatte: 10 mm dick, allseitig um (1.2 mm Wand + 0.2 mm Toleranz)
    verkleinert, mit 5-mm-Kabeldurchfuehrung 10 mm unterhalb der Oberkante
    und 2/4/6 Wandbefestigungsloechern (3 mm), je nach Breite. Bei schmalen,
    hohen Buchstaben werden die Wandloecher moeglichst mittig gesetzt.
    Optional umlaufende Fuehrungsschiene fuer LED-/Neonstreifen am Rand
    (6 mm breit, 7 mm hoch, standardmaessig aus). Sie kann in die Baseplatte
    eingebettet (LED_RAIL_ENABLED) oder als separates Druckteil zum Einkleben
    erzeugt werden (LED_RAIL_SEPARATE).
  * Rahmen-Baseplatte-Schrauben: seitliche 3-mm-Schrauben (3.2 mm Durchgang
    im Rahmen, 2.5 mm Pilotloch in der Baseplatte) bei Z=5 mm.
  * Oberplatte: ohne Ueberstand, 1 mm dick, mit 4 mm hoher Einsteckwand
    innen entlang der Rahmenwand, als OBJ und EPS.

Die Referenzhoehe ist standardmaessig 125.163 mm und kann ueber
--reference-height-mm angepasst werden.

Abhaengigkeiten:
    pip install numpy shapely trimesh mapbox_earcut manifold3d

Aufruf:
    python3 svg_to_sign_3d.py <datei.svg> [--outdir OBJ_VERZEICHNIS]
"""

import argparse
import glob
import math
import os
import re
import sys
import xml.etree.ElementTree as ET
from collections import Counter

import numpy as np
import shapely
from shapely import affinity
from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.geometry.polygon import orient
from shapely.ops import nearest_points, unary_union

try:
    import trimesh
except ImportError:
    sys.exit("Fehlendes Paket 'trimesh'. Bitte installieren: pip install trimesh manifold3d mapbox_earcut")
try:
    import manifold3d  # noqa: F401
except ImportError:
    sys.exit("Fehlendes Paket 'manifold3d'. Bitte installieren: pip install manifold3d")
try:
    import mapbox_earcut  # noqa: F401
except ImportError:
    sys.exit("Fehlendes Paket 'mapbox_earcut'. Bitte installieren: pip install mapbox_earcut")
if not hasattr(shapely, "contains_xy"):
    sys.exit("Shapely >= 2.0 erforderlich. Bitte installieren: pip install 'shapely>=2.0'")

WALL_THICKNESS = 1.2
FRAME_HEIGHT = 80.0
PLATE_THICKNESS = 10.0
PLATE_OFFSET = 1.2 + 0.2
LED_RAIL_ENABLED = False
LED_RAIL_SEPARATE = False
LED_RAIL_WIDTH = 6.0
LED_RAIL_HEIGHT = 7.0
LED_RAIL_FLOOR_THICKNESS = 1.0
LED_RAIL_WALL_THICKNESS = 1.2
DRAIN_DIAMETER = 3.0
CABLE_DIAMETER = 5.0
CABLE_FROM_TOP = 10.0
SCREW_DIAMETER = 3.0
REFERENCE_HEIGHT_MM = 125.163

TOP_PLATE_THICKNESS = 1.0
TOP_PLATE_OVERSIZE = 0.0
TOP_PLATE_LIP_HEIGHT = 4.0
TOP_PLATE_LIP_THICKNESS = WALL_THICKNESS
FRAME_SCREW_CLEARANCE_DIAMETER = 3.2
FRAME_SCREW_PILOT_DIAMETER = 2.5
FRAME_SCREW_Z = PLATE_THICKNESS / 2.0
FRAME_SCREW_ENGAGE = 6.0

MAX_PRINT_SIZE = 250.0
FRAME_SPLIT_TARGET = 240.0
SPLIT_GAP = 0.3
PIN_DIAMETER = 5.0
PIN_HOLE_DIAMETER = 5.2
PIN_LENGTH = 9.0
RIB_INNER_OFFSET = WALL_THICKNESS + 0.1
RIB_THICKNESS = 4.0
RIB_RADIUS = 14.0
RIB_Z0 = 15.0
RIB_Z1 = 55.0
RIB_SCREW_OFFSET = 8.0
RIB_SCREW_Z = 40.0

GLYPH_LABELS = [f"Teil{i + 1:02d}" for i in range(64)]

NUMBER_RE = re.compile(r"[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?")
TOKEN_RE = re.compile(r"[MmZzLlHhVvCcSsQqTtAa]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?")


def _tag(elem):
    return elem.tag.split("}")[-1]


def _numbers(text):
    return [float(v) for v in NUMBER_RE.findall(text or "")]


def _tokenize_path(d):
    return TOKEN_RE.findall(d or "")


def _cubic(p0, p1, p2, p3, steps=64):
    pts = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = (mt ** 3) * p0[0] + 3 * (mt ** 2) * t * p1[0] + 3 * mt * (t ** 2) * p2[0] + (t ** 3) * p3[0]
        y = (mt ** 3) * p0[1] + 3 * (mt ** 2) * t * p1[1] + 3 * mt * (t ** 2) * p2[1] + (t ** 3) * p3[1]
        pts.append((x, y))
    return pts


def _quadratic(p0, p1, p2, steps=48):
    pts = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = (mt ** 2) * p0[0] + 2 * mt * t * p1[0] + (t ** 2) * p2[0]
        y = (mt ** 2) * p0[1] + 2 * mt * t * p1[1] + (t ** 2) * p2[1]
        pts.append((x, y))
    return pts


def _arc(p0, rx, ry, phi_deg, large_arc, sweep, p1, steps=64):
    if rx == 0 or ry == 0 or p0 == p1:
        return [p1]
    phi = math.radians(phi_deg)
    cos_phi, sin_phi = math.cos(phi), math.sin(phi)
    dx2 = (p0[0] - p1[0]) / 2.0
    dy2 = (p0[1] - p1[1]) / 2.0
    x1p = cos_phi * dx2 + sin_phi * dy2
    y1p = -sin_phi * dx2 + cos_phi * dy2
    rx, ry = abs(rx), abs(ry)
    lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lam > 1:
        s = math.sqrt(lam)
        rx *= s
        ry *= s
    num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
    den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    coef = math.sqrt(max(0.0, num / den)) if den else 0.0
    if large_arc == sweep:
        coef = -coef
    cxp = coef * rx * y1p / ry
    cyp = -coef * ry * x1p / rx
    cx = cos_phi * cxp - sin_phi * cyp + (p0[0] + p1[0]) / 2.0
    cy = sin_phi * cxp + cos_phi * cyp + (p0[1] + p1[1]) / 2.0

    def angle(ux, uy, vx, vy):
        dot = ux * vx + uy * vy
        det = ux * vy - uy * vx
        return math.atan2(det, dot)

    theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    dtheta = angle((x1p - cxp) / rx, (y1p - cyp) / ry,
                   (-x1p - cxp) / rx, (-y1p - cyp) / ry)
    if not sweep and dtheta > 0:
        dtheta -= 2 * math.pi
    elif sweep and dtheta < 0:
        dtheta += 2 * math.pi

    pts = []
    for i in range(1, steps + 1):
        t = theta1 + dtheta * i / steps
        x = cx + rx * math.cos(t) * cos_phi - ry * math.sin(t) * sin_phi
        y = cy + rx * math.cos(t) * sin_phi + ry * math.sin(t) * cos_phi
        pts.append((x, y))
    pts[-1] = p1
    return pts


def _parse_path(d):
    tokens = _tokenize_path(d)
    rings = []
    ring = []
    cur = (0.0, 0.0)
    start = (0.0, 0.0)
    last_cmd = None
    last_ctrl = None
    i = 0
    cmd = None

    def flush():
        nonlocal ring
        if len(ring) >= 3:
            if ring[0] != ring[-1]:
                ring.append(ring[0])
            rings.append(ring)
        ring = []

    while i < len(tokens):
        tok = tokens[i]
        if tok.isalpha():
            cmd = tok
            i += 1
            if cmd in "Zz":
                flush()
                cur = start
                last_cmd = "Z"
                last_ctrl = None
                continue
            continue

        if cmd is None:
            break

        c = cmd.upper()
        rel = cmd.islower()
        arity = {"M": 2, "L": 2, "H": 1, "V": 1, "C": 6, "S": 4, "Q": 4, "T": 2, "A": 7}[c]
        if i + arity > len(tokens):
            break
        vals = [float(v) for v in tokens[i:i + arity]]
        if any(v.isalpha() for v in tokens[i:i + arity]):
            break
        i += arity

        if c == "M":
            x, y = vals
            if rel:
                cur = (cur[0] + x, cur[1] + y)
            else:
                cur = (x, y)
            start = cur
            flush()
            ring = [cur]
            cmd = "l" if rel else "L"
            last_cmd = "M"
            last_ctrl = None
            continue

        if c == "L":
            x, y = vals
            cur = (cur[0] + x, cur[1] + y) if rel else (x, y)
            ring.append(cur)
            last_cmd = "L"
            last_ctrl = None
        elif c == "H":
            x = vals[0]
            cur = (cur[0] + x, cur[1]) if rel else (x, cur[1])
            ring.append(cur)
            last_cmd = "H"
            last_ctrl = None
        elif c == "V":
            y = vals[0]
            cur = (cur[0], cur[1] + y) if rel else (cur[0], y)
            ring.append(cur)
            last_cmd = "V"
            last_ctrl = None
        elif c == "C":
            x1, y1, x2, y2, x, y = vals
            if rel:
                p1 = (cur[0] + x1, cur[1] + y1)
                p2 = (cur[0] + x2, cur[1] + y2)
                p3 = (cur[0] + x, cur[1] + y)
            else:
                p1, p2, p3 = (x1, y1), (x2, y2), (x, y)
            ring.extend(_cubic(cur, p1, p2, p3))
            cur = p3
            last_cmd = "C"
            last_ctrl = p2
        elif c == "S":
            x2, y2, x, y = vals
            if rel:
                p2 = (cur[0] + x2, cur[1] + y2)
                p3 = (cur[0] + x, cur[1] + y)
            else:
                p2, p3 = (x2, y2), (x, y)
            if last_cmd in ("C", "S") and last_ctrl is not None:
                p1 = (2 * cur[0] - last_ctrl[0], 2 * cur[1] - last_ctrl[1])
            else:
                p1 = cur
            ring.extend(_cubic(cur, p1, p2, p3))
            cur = p3
            last_cmd = "S"
            last_ctrl = p2
        elif c == "Q":
            x1, y1, x, y = vals
            if rel:
                p1 = (cur[0] + x1, cur[1] + y1)
                p2 = (cur[0] + x, cur[1] + y)
            else:
                p1, p2 = (x1, y1), (x, y)
            ring.extend(_quadratic(cur, p1, p2))
            cur = p2
            last_cmd = "Q"
            last_ctrl = p1
        elif c == "T":
            x, y = vals
            if rel:
                p2 = (cur[0] + x, cur[1] + y)
            else:
                p2 = (x, y)
            if last_cmd in ("Q", "T") and last_ctrl is not None:
                p1 = (2 * cur[0] - last_ctrl[0], 2 * cur[1] - last_ctrl[1])
            else:
                p1 = cur
            ring.extend(_quadratic(cur, p1, p2))
            cur = p2
            last_cmd = "T"
            last_ctrl = p1
        elif c == "A":
            rx, ry, phi, large_arc, sweep, x, y = vals
            p2 = (cur[0] + x, cur[1] + y) if rel else (x, y)
            ring.extend(_arc(cur, rx, ry, phi, int(large_arc), int(sweep), p2))
            cur = p2
            last_cmd = "A"
            last_ctrl = None

    flush()
    return rings


def _element_rings(elem):
    tag = _tag(elem)
    if tag == "path":
        return _parse_path(elem.get("d", ""))
    if tag == "polygon":
        vals = _numbers(elem.get("points", ""))
        pts = list(zip(vals[0::2], vals[1::2]))
        return [pts] if len(pts) >= 3 else []
    if tag == "rect":
        x = float(elem.get("x", 0) or 0)
        y = float(elem.get("y", 0) or 0)
        w = float(elem.get("width", 0) or 0)
        h = float(elem.get("height", 0) or 0)
        return [[(x, y), (x + w, y), (x + w, y + h), (x, y + h)]] if w > 0 and h > 0 else []
    if tag in ("circle", "ellipse"):
        cx = float(elem.get("cx", 0) or 0)
        cy = float(elem.get("cy", 0) or 0)
        if tag == "circle":
            rx = ry = float(elem.get("r", 0) or 0)
        else:
            rx = float(elem.get("rx", 0) or 0)
            ry = float(elem.get("ry", 0) or 0)
        if rx <= 0 or ry <= 0:
            return []
        pts = [(cx + rx * math.cos(2 * math.pi * i / 96),
                cy + ry * math.sin(2 * math.pi * i / 96)) for i in range(96)]
        return [pts]
    return []


def _element_polygon(elem):
    geoms = []
    for rings in [_element_rings(elem)]:
        for ring in rings:
            if len(ring) < 3:
                continue
            p = Polygon(ring)
            if not p.is_valid:
                p = shapely.make_valid(p)
            if p.is_empty or p.area <= 0:
                continue
            geoms.append(p)
    if not geoms:
        return None
    result = geoms[0]
    for p in geoms[1:]:
        result = result.symmetric_difference(p)
    if not result.is_valid:
        result = shapely.make_valid(result)
    return result


def read_shapes(svg_path):
    root = ET.parse(svg_path).getroot()
    shapes = []
    for elem in root.iter():
        if _tag(elem) not in ("path", "polygon", "rect", "circle", "ellipse"):
            continue
        if (elem.get("display") or "").lower() == "none":
            continue
        if (elem.get("visibility") or "").lower() in ("hidden", "collapse"):
            continue
        fill = (elem.get("fill") or "#000000").strip().lower()
        if fill in ("none", "transparent"):
            continue
        poly = _element_polygon(elem)
        if poly is None or poly.is_empty:
            continue
        shapes.append({"fill": fill, "poly": poly, "elem": elem})
    if not shapes:
        raise RuntimeError("Keine sichtbaren gefuellten SVG-Elemente gefunden.")
    return shapes


def group_shapes(shapes):
    counts = Counter(s["fill"] for s in shapes)
    majority = counts.most_common(1)[0][0]
    groups = []
    i = 0
    if shapes[0]["fill"] != majority:
        fill = shapes[0]["fill"]
        run = []
        while i < len(shapes) and shapes[i]["fill"] == fill:
            run.append(shapes[i])
            i += 1
        groups.append({"label": "Logo", "shapes": run, "is_logo": True})
    while i < len(shapes):
        groups.append({"label": None, "shapes": [shapes[i]], "is_logo": False})
        i += 1
    return groups


def explode_polygons(geom):
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return list(geom.geoms)
    if geom.geom_type == "GeometryCollection":
        result = []
        for g in geom.geoms:
            result.extend(explode_polygons(g))
        return result
    return []


def polygon_components(geom):
    return [p for p in explode_polygons(geom) if p.area > 1e-6]


def grid_points(geom, spacing):
    minx, miny, maxx, maxy = geom.bounds
    width = maxx - minx
    height = maxy - miny
    nx = max(1, int(math.ceil(width / spacing)))
    ny = max(1, int(math.ceil(height / spacing)))
    if nx * ny > 250000:
        factor = math.sqrt(nx * ny / 250000)
        nx = max(1, int(nx / factor))
        ny = max(1, int(ny / factor))
    xs = minx + (np.arange(nx) + 0.5) * width / nx
    ys = miny + (np.arange(ny) + 0.5) * height / ny
    xx, yy = np.meshgrid(xs, ys)
    pts = np.column_stack([xx.ravel(), yy.ravel()])
    mask = shapely.contains_xy(geom, pts[:, 0], pts[:, 1])
    return pts[mask]


def farthest_points(candidates, count, refs):
    if len(candidates) == 0 or count <= 0:
        return []
    pts = np.asarray(candidates, dtype=float)
    if refs:
        ref_arr = np.asarray(refs, dtype=float)
        dist = np.min(np.linalg.norm(pts[:, None, :] - ref_arr[None, :, :], axis=2), axis=1)
    else:
        dist = np.zeros(len(pts))
    chosen = []
    for _ in range(min(count, len(pts))):
        idx = int(np.argmax(dist))
        if dist[idx] <= 1e-9:
            break
        chosen.append(pts[idx])
        d_new = np.linalg.norm(pts - pts[idx], axis=1)
        dist = np.minimum(dist, d_new)
    return chosen


def line_segments_in_polygon(poly, y):
    minx, miny, maxx, maxy = poly.bounds
    line = LineString([(minx - 1.0, y), (maxx + 1.0, y)])
    inter = poly.intersection(line)
    segs = []
    if inter.is_empty:
        return segs

    def collect(g):
        if g.geom_type == "LineString":
            coords = list(g.coords)
            if len(coords) >= 2:
                segs.append((coords[0], coords[-1], g.length))
        elif g.geom_type in ("MultiLineString", "GeometryCollection"):
            for part in g.geoms:
                collect(part)

    collect(inter)
    return segs


def cable_hole(plate):
    r = CABLE_DIAMETER / 2.0
    minx, miny, maxx, maxy = plate.bounds
    cx_pref = (minx + maxx) / 2.0
    y = maxy - CABLE_FROM_TOP
    y = min(max(y, miny + r + 1.0), maxy - r - 1.0)

    for required in (CABLE_DIAMETER + 2.0, CABLE_DIAMETER + 0.5, CABLE_DIAMETER):
        segs = line_segments_in_polygon(plate, y)
        good = [s for s in segs if s[2] >= required]
        if good:
            best = min(good, key=lambda s: abs((s[0][0] + s[1][0]) / 2.0 - cx_pref))
            lo = min(best[0][0], best[1][0])
            hi = max(best[0][0], best[1][0])
            x = (lo + hi) / 2.0
            x = min(max(x, lo + r + 0.3), hi - r - 0.3) if hi - lo >= 2 * r + 0.6 else (lo + hi) / 2.0
            return (x, y)

    best = max(segs, key=lambda s: s[2]) if segs else None
    if best is None:
        return (cx_pref, y)
    lo = min(best[0][0], best[1][0])
    hi = max(best[0][0], best[1][0])
    return ((lo + hi) / 2.0, y)


def screw_hole_count(plate):
    width = plate.bounds[2] - plate.bounds[0]
    if width < 40.0:
        return 2
    if width < 200.0:
        return 4
    return 6


def centered_tall_holes(plate, cable_center, count):
    if count != 2:
        return []
    minx, miny, maxx, maxy = plate.bounds
    width = maxx - minx
    height = maxy - miny
    if width >= 40.0 or height <= 2.5 * width:
        return []
    cx = (minx + maxx) / 2.0
    r = SCREW_DIAMETER / 2.0
    top_margin = min(height / 2.0, max(CABLE_FROM_TOP + 10.0, 0.17 * height))
    ys = [maxy - top_margin, miny + top_margin]
    pts = []
    for y in ys:
        for _ in range(30):
            if math.hypot(cx - cable_center[0], y - cable_center[1]) >= CABLE_DIAMETER / 2.0 + r + 1.0:
                break
            y += 1.0 if y > cable_center[1] else -1.0
        segs = line_segments_in_polygon(plate, y)
        good = [seg for seg in segs if seg[2] >= 2 * r + 2.0]
        if not good:
            good = [seg for seg in segs
                    if min(seg[0][0], seg[1][0]) + r <= cx <= max(seg[0][0], seg[1][0]) - r]
        if not good:
            return []
        best = min(good, key=lambda seg: abs((seg[0][0] + seg[1][0]) / 2.0 - cx))
        lo = min(best[0][0], best[1][0])
        hi = max(best[0][0], best[1][0])
        x = min(max(cx, lo + r + 0.5), hi - r - 0.5) if hi - lo >= 2 * r + 1.0 else (lo + hi) / 2.0
        pts.append((x, y))
    if len(pts) == 2 and math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) >= 2 * r + 1.0:
        return pts
    return []


def screw_holes(plate, cable_center, count):
    centered = centered_tall_holes(plate, cable_center, count)
    if centered:
        return centered
    r = SCREW_DIAMETER / 2.0
    center_ref = ((plate.bounds[0] + plate.bounds[2]) / 2.0,
                  (plate.bounds[1] + plate.bounds[3]) / 2.0)
    for margin in (1.5, 1.0, 0.5, 0.2):
        safe = plate.buffer(-(r + margin), join_style=2, mitre_limit=5.0)
        if safe.is_empty:
            continue
        exclusion = Point(cable_center).buffer(CABLE_DIAMETER / 2.0 + r + 1.0)
        safe = safe.difference(exclusion)
        if safe.is_empty:
            continue
        spacing = max(1.2, min(3.0, math.sqrt(safe.area / max(80.0, count * 40.0))))
        cand = grid_points(safe, spacing)
        if len(cand) < count:
            cand = grid_points(safe, spacing / 2.0)
        if len(cand) < count:
            continue
        chosen = farthest_points(cand, count, [center_ref])
        filtered = []
        for p in chosen:
            if all(math.hypot(p[0] - q[0], p[1] - q[1]) >= 2 * r + 0.5 for q in filtered):
                filtered.append(p)
        if len(filtered) >= count:
            return filtered[:count]
        if filtered:
            return filtered
    return []


def _near_existing_hole(x, y, holes, extra=0.0):
    for hx, hy, hr in holes:
        if math.hypot(x - hx, y - hy) <= hr + FRAME_SCREW_PILOT_DIAMETER / 2.0 + extra:
            return True
    return False


def frame_screw_candidates(plate, existing_holes):
    p = orient(plate, 1.0)
    coords = list(p.exterior.coords)
    candidates = []
    for a, b in zip(coords[:-1], coords[1:]):
        dx = b[0] - a[0]
        dy = b[1] - a[1]
        length = math.hypot(dx, dy)
        if length < 1e-9:
            continue
        nx = dy / length
        ny = -dx / length
        ix, iy = -nx, -ny
        edge_margin = min(max(4.0, FRAME_SCREW_CLEARANCE_DIAMETER * 1.25), length * 0.35)
        usable = length - 2 * edge_margin
        if usable <= 0:
            continue
        steps = max(1, int(math.ceil(usable / 2.0)))
        for k in range(steps + 1):
            distance = edge_margin + usable * (k / steps)
            x = a[0] + dx * distance / length
            y = a[1] + dy * distance / length

            valid = True
            for d in np.arange(0.5, FRAME_SCREW_ENGAGE + 1.5, 0.5):
                if not plate.contains(Point(x + ix * d, y + iy * d)):
                    valid = False
                    break
            if not valid:
                continue

            collision = False
            for d in np.arange(0.0, FRAME_SCREW_ENGAGE + 0.5, 0.5):
                if _near_existing_hole(x + ix * d, y + iy * d, existing_holes, 1.0):
                    collision = True
                    break
            if collision:
                continue
            candidates.append((x, y, nx, ny))
    return candidates


def frame_screw_positions(plate, existing_holes, count):
    candidates = frame_screw_candidates(plate, existing_holes)
    if not candidates or count <= 0:
        return []
    points = np.asarray([[c[0], c[1]] for c in candidates], dtype=float)
    center = np.array([(plate.bounds[0] + plate.bounds[2]) / 2.0,
                       (plate.bounds[1] + plate.bounds[3]) / 2.0])
    dist = np.linalg.norm(points - center, axis=1)
    min_spacing = FRAME_SCREW_PILOT_DIAMETER + 2.5
    chosen = []
    for _ in range(max(count * 8, len(candidates))):
        if len(chosen) >= count:
            break
        idx = int(np.argmax(dist))
        if dist[idx] < 0:
            break
        p = candidates[idx]
        dist[idx] = -1.0
        if all(math.hypot(p[0] - q[0], p[1] - q[1]) >= min_spacing for q in chosen):
            chosen.append(p)
            d_new = np.linalg.norm(points - points[idx], axis=1)
            dist = np.minimum(dist, d_new)
            dist[idx] = -1.0
    return chosen


def add_frame_screw_holes(frame, base, positions):
    for x, y, nx, ny in positions:
        n = np.array([nx, ny, 0.0], dtype=float)
        frame_center = np.array([x, y, FRAME_SCREW_Z], dtype=float) + n * 0.8
        frame_cyl = cylinder_along(
            frame_center, n, FRAME_SCREW_CLEARANCE_DIAMETER / 2.0, 5.0, sections=32
        )
        plate_center = np.array([x, y, FRAME_SCREW_Z], dtype=float) - n * (
            (FRAME_SCREW_ENGAGE - 1.0) / 2.0
        )
        plate_cyl = cylinder_along(
            plate_center, n, FRAME_SCREW_PILOT_DIAMETER / 2.0,
            FRAME_SCREW_ENGAGE + 1.0, sections=32
        )
        try:
            frame = frame.difference(frame_cyl)
        except Exception as exc:
            print(f"  Warnung: Rahmenschraubenloch fehlgeschlagen ({exc})")
        try:
            base = base.difference(plate_cyl)
        except Exception as exc:
            print(f"  Warnung: Baseplatten-Pilotloch fehlgeschlagen ({exc})")
    return clean_mesh(frame), clean_mesh(base)


def build_top_plate(poly):
    top = poly if TOP_PLATE_OVERSIZE == 0.0 else poly.buffer(
        TOP_PLATE_OVERSIZE, join_style=2, mitre_limit=8.0
    )
    top = shapely.make_valid(top)
    top = top.simplify(0.01, preserve_topology=True)
    if top.is_empty:
        raise RuntimeError("Oberplatte ist leer")

    # Druckfertige Ausrichtung: Platte liegt unten (Z=0..Dicke), die
    # Einsteckwand steht nach oben. Beim Einbau wird die Platte gedreht.
    plate = extrude_components(top, TOP_PLATE_THICKNESS, z0=0.0)
    if plate is None:
        raise RuntimeError("Oberplatte konnte nicht extrudiert werden")

    lip_outer = top.buffer(-PLATE_OFFSET, join_style=2, mitre_limit=8.0)
    lip_inner = lip_outer.buffer(-TOP_PLATE_LIP_THICKNESS, join_style=2, mitre_limit=8.0)
    lip_band = shapely.make_valid(lip_outer.difference(lip_inner))
    lip = None
    if not lip_band.is_empty and lip_band.area > 1e-6:
        lip = extrude_components(
            lip_band, TOP_PLATE_LIP_HEIGHT, z0=TOP_PLATE_THICKNESS
        )
    if lip is None:
        print("  Warnung: Einsteckwand der Oberplatte ist leer")
        return clean_mesh(plate), top

    try:
        mesh = plate.union(lip)
    except Exception as exc:
        print(f"  Warnung: Oberplatten-Union fehlgeschlagen ({exc})")
        mesh = trimesh.util.concatenate([plate, lip])
    return clean_mesh(mesh), top


# 1 EPS-Einheit entspricht 1 mm. Die Geometrie bleibt unveraendert;
# es findet keine Umrechnung in PostScript-Punkte statt.
EPS_UNITS_PER_MM = 1.0
EPS_MARGIN_MM = 2.0
EPS_LINE_WIDTH_MM = 0.1


def _ring_points(ring):
    coords = list(ring.coords)
    if len(coords) > 1 and coords[0] == coords[-1]:
        coords = coords[:-1]
    return coords


def write_eps_polygons(path, polygons, margin_mm=EPS_MARGIN_MM):
    """Schreibt geschlossene Konturen als skaliertes EPS (1:1 in mm)."""
    rings = []
    for poly in polygons:
        if poly is None or poly.is_empty:
            continue
        for comp in polygon_components(poly):
            for ring in [comp.exterior] + list(comp.interiors):
                pts = _ring_points(ring)
                if len(pts) >= 3:
                    rings.append(pts)
    if not rings:
        raise RuntimeError(f"Keine Konturen fuer EPS: {path}")

    xs = [x for ring in rings for x, _ in ring]
    ys = [y for ring in rings for _, y in ring]
    minx, maxx = min(xs), max(xs)
    miny, maxy = min(ys), max(ys)
    offset_x = minx - margin_mm
    offset_y = miny - margin_mm
    width_units = (maxx - minx + 2.0 * margin_mm) * EPS_UNITS_PER_MM
    height_units = (maxy - miny + 2.0 * margin_mm) * EPS_UNITS_PER_MM

    with open(path, "w", newline="\n", encoding="ascii") as handle:
        handle.write("%!PS-Adobe-3.0 EPSF-3.0\n")
        handle.write("%%Creator: svg_to_sign_3d.py\n")
        handle.write("%%DocumentUnits: mm\n")
        handle.write("% 1 EPS-Einheit = 1 mm (keine Umrechnung in PostScript-Punkte)\n")
        handle.write(f"%%BoundingBox: 0 0 {math.ceil(width_units)} {math.ceil(height_units)}\n")
        handle.write(f"%%HiResBoundingBox: 0 0 {width_units:.4f} {height_units:.4f}\n")
        handle.write("%%LanguageLevel: 2\n")
        handle.write("%%Pages: 1\n")
        handle.write("%%EndComments\n")
        handle.write("%%Page: 1 1\n")
        handle.write("gsave\n")
        handle.write("0 setgray\n")
        handle.write(f"{EPS_LINE_WIDTH_MM * EPS_UNITS_PER_MM:.4f} setlinewidth\n")
        handle.write("1 setlinejoin\n")
        handle.write("1 setlinecap\n")
        for pts in rings:
            x0, y0 = pts[0]
            handle.write("newpath\n")
            handle.write(
                f"{(x0 - offset_x) * EPS_UNITS_PER_MM:.4f} "
                f"{(y0 - offset_y) * EPS_UNITS_PER_MM:.4f} moveto\n"
            )
            for x, y in pts[1:]:
                handle.write(
                    f"{(x - offset_x) * EPS_UNITS_PER_MM:.4f} "
                    f"{(y - offset_y) * EPS_UNITS_PER_MM:.4f} lineto\n"
                )
            handle.write("closepath\n")
        handle.write("stroke\n")
        handle.write("grestore\n")
        handle.write("showpage\n")
        handle.write("%%EOF\n")


def _polygons_overlap(polygons):
    for i in range(len(polygons)):
        for j in range(i + 1, len(polygons)):
            if polygons[i].intersection(polygons[j]).area > 1e-6:
                return True
    return False


def shelf_layout(polygons, gap=5.0):
    if not polygons:
        return []
    total_area = sum(p.area for p in polygons)
    max_width = max(
        max(p.bounds[2] - p.bounds[0] for p in polygons),
        math.sqrt(max(total_area, 1.0)) * 1.8,
    )
    placed = []
    x = y = row_height = 0.0
    for poly in polygons:
        minx, miny, maxx, maxy = poly.bounds
        width = maxx - minx
        height = maxy - miny
        if x > 0 and x + width > max_width:
            x = 0.0
            y += row_height + gap
            row_height = 0.0
        placed.append(affinity.translate(poly, x - minx, y - miny))
        x += width + gap
        row_height = max(row_height, height)
    return placed


def extrude_polygon(poly, height, z0=0.0):
    mesh = trimesh.creation.extrude_polygon(poly, height)
    mesh.apply_translation([0.0, 0.0, z0])
    return mesh


def extrude_components(geom, height, z0=0.0):
    meshes = []
    for comp in polygon_components(geom):
        try:
            meshes.append(extrude_polygon(comp, height, z0=z0))
        except Exception as exc:
            print(f"  Warnung: Extrusion fehlgeschlagen ({exc})")
    if not meshes:
        return None
    mesh = trimesh.util.concatenate(meshes)
    return mesh


def bottom_edge_normals(poly):
    p = orient(poly, 1.0)
    coords = list(p.exterior.coords)
    edges = []
    for a, b in zip(coords[:-1], coords[1:]):
        dx = b[0] - a[0]
        dy = b[1] - a[1]
        length = math.hypot(dx, dy)
        if length < 1e-9:
            continue
        nx = dy / length
        ny = -dx / length
        edges.append((a, b, length, nx, ny, ny < -0.6))

    n = len(edges)
    if n == 0:
        return []
    starts = [i for i in range(n) if not edges[i][5]]
    if not starts:
        order = list(range(n))
    else:
        s = starts[0]
        order = list(range(s, n)) + list(range(0, s))

    runs = []
    current = []
    for idx in order:
        if edges[idx][5]:
            current.append(idx)
        elif current:
            runs.append(current)
            current = []
    if current:
        runs.append(current)

    miny = p.bounds[1]
    height = p.bounds[3] - p.bounds[1]
    bottom_tolerance = max(3.0, 0.08 * height)
    result = []
    for run in runs:
        total = sum(edges[idx][2] for idx in run)
        if total < DRAIN_DIAMETER:
            continue
        target = total / 2.0
        acc = 0.0
        for idx in run:
            a, b, length, nx, ny, _ = edges[idx]
            if acc + length >= target:
                t = (target - acc) / length if length > 0 else 0.0
                x = a[0] + t * (b[0] - a[0])
                y = a[1] + t * (b[1] - a[1])
                if y <= miny + bottom_tolerance:
                    result.append((x, y, nx, ny))
                break
            acc += length

    if not result:
        miny = min(pt[1] for pt in coords)
        low = [pt for pt in coords if abs(pt[1] - miny) < 1e-6]
        x = (min(low, key=lambda q: q[0])[0] + max(low, key=lambda q: q[0])[0]) / 2.0
        result.append((x, miny, 0.0, -1.0))
    return result


def cylinder_along(center, axis, radius, length, sections=40):
    cyl = trimesh.creation.cylinder(radius=radius, height=length, sections=sections)
    axis = np.asarray(axis, dtype=float)
    norm = np.linalg.norm(axis)
    if norm < 1e-12:
        axis = np.array([0.0, -1.0, 0.0])
        norm = 1.0
    axis = axis / norm
    transform = trimesh.geometry.align_vectors([0.0, 0.0, 1.0], axis)
    cyl.apply_transform(transform)
    cyl.apply_translation(center)
    return cyl


def clean_mesh(mesh):
    if mesh is None:
        return None
    if not mesh.is_watertight:
        trimesh.repair.fill_holes(mesh)
    trimesh.repair.fix_winding(mesh)
    trimesh.repair.fix_normals(mesh)
    return mesh


def build_frame(poly, drain_z):
    inner = poly.buffer(-WALL_THICKNESS, join_style=2, mitre_limit=8.0)
    band = poly.difference(inner)
    band = shapely.make_valid(band)
    frame = extrude_components(band, FRAME_HEIGHT, z0=0.0)
    if frame is None:
        raise RuntimeError("Rahmen konnte nicht extrudiert werden")

    drains = bottom_edge_normals(poly)
    for x, y, nx, ny in drains:
        hole = cylinder_along((x, y, drain_z), (nx, ny, 0.0), DRAIN_DIAMETER / 2.0, 5.0)
        try:
            frame = frame.difference(hole)
        except Exception as exc:
            print(f"  Warnung: Entwaesserungsloch-Boolean fehlgeschlagen ({exc})")
    frame = clean_mesh(frame)
    return frame, drains


def make_plate_footprint(poly):
    plate = poly.buffer(-PLATE_OFFSET, join_style=2, mitre_limit=8.0)
    plate = shapely.make_valid(plate)
    if plate.is_empty:
        raise RuntimeError("Baseplatte ist nach Offset leer")
    return plate


def make_rail_footprint(plate, width):
    inner = plate.buffer(-width, join_style=2, mitre_limit=8.0)
    if inner.is_empty:
        return shapely.make_valid(plate)
    band = plate.difference(inner)
    band = shapely.make_valid(band)
    return band


def _attach_rail(base, rail_poly):
    if not LED_RAIL_ENABLED or LED_RAIL_WIDTH <= 0 or LED_RAIL_HEIGHT <= 0:
        return base
    if rail_poly is None or rail_poly.is_empty or rail_poly.area <= 1e-6:
        return base
    rail = extrude_components(rail_poly, LED_RAIL_HEIGHT, z0=PLATE_THICKNESS)
    if rail is None:
        return base
    try:
        return base.union(rail)
    except Exception as exc:
        print(f"  Warnung: Fuehrungsschienen-Union fehlgeschlagen ({exc})")
        return trimesh.util.concatenate([base, rail])


def _smooth_centerline(points, closed, passes=3):
    if len(points) < 3:
        return points
    cur = list(points)
    n = len(cur)
    for _ in range(passes):
        nxt = []
        for i, (x, y) in enumerate(cur):
            if not closed and (i == 0 or i == n - 1):
                nxt.append((x, y))
                continue
            px, py = cur[(i - 1) % n]
            ax, ay = cur[(i + 1) % n]
            nxt.append((0.25 * px + 0.5 * x + 0.25 * ax, 0.25 * py + 0.5 * y + 0.25 * ay))
        cur = nxt
    return cur


def _simplify_open(points, eps):
    if len(points) <= 2:
        return list(points)
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i0, i1 = stack.pop()
        x0, y0 = points[i0]
        x1, y1 = points[i1]
        dx, dy = x1 - x0, y1 - y0
        l2 = dx * dx + dy * dy
        best = eps * eps
        idx = -1
        for i in range(i0 + 1, i1):
            x, y = points[i]
            t = ((x - x0) * dx + (y - y0) * dy) / l2 if l2 > 1e-12 else 0.0
            t = max(0.0, min(1.0, t))
            px, py = x0 + dx * t, y0 + dy * t
            d2 = (x - px) ** 2 + (y - py) ** 2
            if d2 > best:
                best = d2
                idx = i
        if idx >= 0:
            keep[idx] = True
            stack.append((i0, idx))
            stack.append((idx, i1))
    return [p for p, k in zip(points, keep) if k]


def _simplify_closed(points, eps):
    pts = []
    for p in points:
        if not pts or math.hypot(p[0] - pts[-1][0], p[1] - pts[-1][1]) > 1e-9:
            pts.append(p)
    if len(pts) > 1 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 1e-9:
        pts.pop()
    if len(pts) <= 3:
        return pts
    far = max(range(1, len(pts)),
              key=lambda i: (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2)
    sa = _simplify_open(pts[:far + 1], eps)
    sb = _simplify_open(pts[far:] + [pts[0]], eps)
    return sa + sb[1:-1]


def _trim_open(points, trim):
    if len(points) < 2:
        return []
    lens = [math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
            for i in range(1, len(points))]
    total = sum(lens)
    if total <= 2.0 * trim + 1e-6:
        return []

    def at_distance(d):
        acc = 0.0
        for i, seg_len in enumerate(lens):
            if acc + seg_len >= d or i == len(lens) - 1:
                t = max(0.0, min(1.0, (d - acc) / seg_len)) if seg_len > 1e-12 else 0.0
                ax, ay = points[i]
                bx, by = points[i + 1]
                return (ax + (bx - ax) * t, ay + (by - ay) * t), i
            acc += seg_len
        return points[-1], len(lens) - 1

    start_p, start_i = at_distance(trim)
    end_p, end_i = at_distance(total - trim)
    out = [start_p]
    for i in range(start_i + 1, end_i + 1):
        out.append(points[i])
    out.append(end_p)
    return out


def _extend_open_points(points, geom, margin):
    if len(points) < 2:
        return points
    step = 0.5
    boundary = geom.boundary

    def extend_one(p, q):
        dx, dy = p[0] - q[0], p[1] - q[1]
        length = math.hypot(dx, dy) or 1.0
        tx, ty = dx / length, dy / length
        cur = p
        for _ in range(2000):
            nxt = (cur[0] + tx * step, cur[1] + ty * step)
            pt = Point(nxt)
            if not geom.contains(pt) or boundary.distance(pt) < margin:
                break
            cur = nxt
        return cur

    start = extend_one(points[0], points[1])
    end = extend_one(points[-1], points[-2])
    return [start] + points[1:-1] + [end]


def _compute_centerlines(geom):
    """Mittellinie des Polygons per Raster-Skelettierung (Zhang-Suen)."""
    minx, miny, maxx, maxy = geom.bounds
    width = maxx - minx
    height = maxy - miny
    if width <= 0.0 or height <= 0.0:
        return []
    res = max(0.25, min(0.75, max(width, height) / 800.0))
    pad = 2
    x0 = minx - pad * res
    y0 = miny - pad * res
    cols = int(math.ceil(width / res)) + pad * 2 + 1
    rows = int(math.ceil(height / res)) + pad * 2 + 1
    xs = x0 + (np.arange(cols, dtype=float) + 0.5) * res
    ys = y0 + (np.arange(rows, dtype=float) + 0.5) * res
    xx, yy = np.meshgrid(xs, ys)
    mask = shapely.contains_xy(geom, xx, yy)
    if not mask.any():
        return []

    sk = mask.copy()
    while True:
        changed = False
        for step in (0, 1):
            p = np.pad(sk, 1, mode="constant", constant_values=False)
            p2 = p[:-2, 1:-1]
            p3 = p[:-2, 2:]
            p4 = p[1:-1, 2:]
            p5 = p[2:, 2:]
            p6 = p[2:, 1:-1]
            p7 = p[2:, :-2]
            p8 = p[1:-1, :-2]
            p9 = p[:-2, :-2]
            b = (p2.astype(np.uint8) + p3 + p4 + p5 + p6 + p7 + p8 + p9)
            a = ((~p2 & p3).astype(np.uint8) + (~p3 & p4) + (~p4 & p5) + (~p5 & p6)
                 + (~p6 & p7) + (~p7 & p8) + (~p8 & p9) + (~p9 & p2))
            cond = sk & (b >= 2) & (b <= 6) & (a == 1)
            if step == 0:
                cond &= ~((p2 & p4 & p6) | (p4 & p6 & p8))
            else:
                cond &= ~((p2 & p4 & p8) | (p2 & p6 & p8))
            if cond.any():
                sk[cond] = False
                changed = True
        if not changed:
            break

    pixels = list(zip(*np.nonzero(sk)))
    if not pixels:
        return []
    pixel_set = set(pixels)

    def neighbors(rc):
        r, c = rc
        out = []
        for dr, dc in ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)):
            nb = (r + dr, c + dc)
            if nb not in pixel_set:
                continue
            if dr != 0 and dc != 0 and ((r + dr, c) in pixel_set or (r, c + dc) in pixel_set):
                continue
            out.append(nb)
        return out

    nbrs = {p: neighbors(p) for p in pixels}
    deg = {p: len(nbrs[p]) for p in pixels}
    visited = set()
    covered = set()
    edges = []
    node_edges = {}

    def ekey(a, b):
        return (a, b) if a <= b else (b, a)

    def add_edge(chain, closed, ea, eb):
        idx = len(edges)
        edges.append({"chain": chain, "closed": closed, "a": ea, "b": eb, "removed": False})
        for endpoint in (ea, eb):
            if endpoint is not None:
                node_edges.setdefault(endpoint, []).append(idx)
        covered.update(chain)

    def trace_from(start, first):
        chain = [start, first]
        visited.add(ekey(start, first))
        prev, cur = start, first
        while deg[cur] == 2:
            nxt = None
            for nb in nbrs[cur]:
                if nb == prev or ekey(cur, nb) in visited:
                    continue
                nxt = nb
                break
            if nxt is None:
                break
            visited.add(ekey(cur, nxt))
            chain.append(nxt)
            prev, cur = cur, nxt
            if cur == start:
                return chain, True
        return chain, False

    for p in pixels:
        if deg[p] == 0 or deg[p] == 2:
            continue
        for nb in nbrs[p]:
            if ekey(p, nb) in visited:
                continue
            chain, closed = trace_from(p, nb)
            if closed:
                add_edge(chain, True, None, None)
            else:
                add_edge(chain, False, p, chain[-1])
    for p in pixels:
        if p in covered or deg[p] != 2:
            continue
        nb = next((q for q in nbrs[p] if ekey(p, q) not in visited), None)
        if nb is None:
            continue
        chain, closed = trace_from(p, nb)
        if closed:
            add_edge(chain, True, None, None)

    prune_len = max(LED_RAIL_WIDTH * 1.6, res * 4.0)
    pruning = True
    while pruning:
        pruning = False
        for node, lst in node_edges.items():
            live = [ei for ei in lst if not edges[ei]["removed"]]
            if len(live) != 1:
                continue
            e = edges[live[0]]
            if e["closed"] or e["a"] is None or e["b"] is None:
                continue
            other = e["b"] if e["a"] == node else e["a"]
            if other == node:
                continue
            other_live = [ei for ei in node_edges.get(other, []) if not edges[ei]["removed"]]
            if len(other_live) < 2:
                continue
            if len(e["chain"]) * res < prune_len:
                e["removed"] = True
                pruning = True

    eps = max(0.18, res * 0.6)
    trim = max(LED_RAIL_WIDTH * 0.5, 2.0)
    result = []
    for e in edges:
        if e["removed"]:
            continue
        chain = e["chain"]
        if e["closed"] and len(chain) > 1 and chain[0] == chain[-1]:
            chain = chain[:-1]
        pts = [(x0 + (c + 0.5) * res, y0 + (r + 0.5) * res) for r, c in chain]
        pts = _smooth_centerline(pts, e["closed"])
        if len(pts) < 2:
            continue
        if e["closed"]:
            pts = _simplify_closed(pts, eps)
            if len(pts) >= 3:
                result.append((pts, True))
        else:
            pts = _simplify_open(pts, eps)
            pts = _extend_open_points(pts, geom, LED_RAIL_WIDTH * 0.5 + 1.5)
            pts = _trim_open(pts, trim)
            if len(pts) >= 2:
                result.append((pts, False))
    return result


def _separate_rail_footprints(plate):
    """2D-Footprints (Boden, Waende) der separaten Schiene entlang der Mittellinie."""
    if not LED_RAIL_SEPARATE or LED_RAIL_WIDTH <= 0 or LED_RAIL_HEIGHT <= 0:
        return None
    lines = _compute_centerlines(plate)
    if not lines:
        return None
    width = LED_RAIL_WIDTH
    wall = max(0.2, min(LED_RAIL_WALL_THICKNESS, width / 3.0))
    floor_parts = []
    end_cuts = []
    for pts, closed in lines:
        coords = pts + ([pts[0]] if closed else [])
        if len(coords) < 2:
            continue
        line = LineString(coords)
        floor_parts.append(
            line.buffer(width / 2.0, cap_style=2, join_style=1, quad_segs=8)
        )
        if not closed:
            for p, q in ((pts[0], pts[1]), (pts[-1], pts[-2])):
                dx, dy = q[0] - p[0], q[1] - p[1]
                length = math.hypot(dx, dy) or 1.0
                tx, ty = dx / length, dy / length
                nx, ny = -ty, tx
                half_w = width / 2.0 + 0.5
                ax = p[0] - 0.5 * tx
                ay = p[1] - 0.5 * ty
                bx = p[0] + (wall + 0.2) * tx
                by = p[1] + (wall + 0.2) * ty
                end_cuts.append(Polygon([
                    (ax + nx * half_w, ay + ny * half_w),
                    (ax - nx * half_w, ay - ny * half_w),
                    (bx - nx * half_w, by - ny * half_w),
                    (bx + nx * half_w, by + ny * half_w),
                ]))
    if not floor_parts:
        return None
    floor = unary_union(floor_parts).intersection(plate)
    floor = shapely.make_valid(floor)
    if floor.is_empty or floor.area <= 1e-6:
        return None
    walls = floor.difference(floor.buffer(-wall, join_style=1, quad_segs=8))
    if end_cuts:
        walls = walls.difference(unary_union(end_cuts))
    walls = shapely.make_valid(walls)
    return floor, walls


def _separate_rail_meshes_for_pieces(plate, pieces2d):
    fp = _separate_rail_footprints(plate)
    if fp is None:
        return []
    floor, walls = fp
    height = LED_RAIL_HEIGHT
    floor_t = max(0.2, min(LED_RAIL_FLOOR_THICKNESS, max(0.2, height - 0.2)))
    wall_h = max(0.2, height - floor_t)
    out = []
    for piece in pieces2d:
        clipped_floor = shapely.make_valid(floor.intersection(piece))
        if clipped_floor.is_empty or clipped_floor.area <= 1e-6:
            continue
        meshes = []
        floor_mesh = extrude_components(clipped_floor, floor_t, z0=0.0)
        if floor_mesh is not None:
            meshes.append(floor_mesh)
        if not walls.is_empty:
            clipped_walls = shapely.make_valid(walls.intersection(piece))
            if not clipped_walls.is_empty and clipped_walls.area > 1e-6:
                wall_mesh = extrude_components(clipped_walls, wall_h, z0=floor_t)
                if wall_mesh is not None:
                    meshes.append(wall_mesh)
        if not meshes:
            continue
        mesh = meshes[0] if len(meshes) == 1 else trimesh.util.concatenate(meshes)
        out.append(clean_mesh(mesh))
    return out


def _build_separate_rail(plate):
    meshes = _separate_rail_meshes_for_pieces(plate, [plate])
    return meshes[0] if meshes else None


def build_baseplate(plate, cable_center, screws):
    disks = [Point(cable_center).buffer(CABLE_DIAMETER / 2.0, resolution=32)]
    for p in screws:
        disks.append(Point(p).buffer(SCREW_DIAMETER / 2.0, resolution=24))
    cut_union = unary_union(disks)
    cut = plate.difference(cut_union)
    cut = shapely.make_valid(cut)
    base = extrude_components(cut, PLATE_THICKNESS, z0=0.0)
    if base is None:
        raise RuntimeError("Baseplatte konnte nicht extrudiert werden")
    if LED_RAIL_ENABLED and LED_RAIL_WIDTH > 0 and LED_RAIL_HEIGHT > 0:
        rail = make_rail_footprint(plate, LED_RAIL_WIDTH).difference(cut_union)
        rail = shapely.make_valid(rail)
        base = _attach_rail(base, rail)
    base = clean_mesh(base)
    return base


def _bbox_max(geom):
    minx, miny, maxx, maxy = geom.bounds
    return max(maxx - minx, maxy - miny)


def _find_best_neck_cut(poly, max_size, avoid_geoms):
    minx, miny, maxx, maxy = poly.bounds
    base_score = max(maxx - minx, maxy - miny)
    limit = min(maxx - minx, maxy - miny) / 2.0
    best = None
    d = 1.0
    while d < limit:
        eroded = poly.buffer(-d)
        comps = polygon_components(eroded)
        if len(comps) >= 2:
            comps = sorted(comps, key=lambda c: c.area, reverse=True)
            c0, c1 = comps[0], comps[1]
            p0, p1 = nearest_points(c0, c1)
            vx = p1.x - p0.x
            vy = p1.y - p0.y
            length = math.hypot(vx, vy)
            if length > 1e-6:
                nx = -vy / length
                ny = vx / length
                mx = (p0.x + p1.x) / 2.0
                my = (p0.y + p1.y) / 2.0
                for extra in (10.0, 16.0, 24.0):
                    cut_len = length + 2 * d + extra
                    for width in (0.15, 0.25, 0.4):
                        line = LineString([
                            (mx - nx * cut_len / 2.0, my - ny * cut_len / 2.0),
                            (mx + nx * cut_len / 2.0, my + ny * cut_len / 2.0),
                        ])
                        strip = line.buffer(width, cap_style=2)
                        if any(strip.intersects(g) for g in avoid_geoms):
                            continue
                        cut = poly.difference(strip)
                        pcs = polygon_components(cut)
                        if len(pcs) != 2 or any(p.area < 25.0 for p in pcs):
                            continue
                        score = max(_bbox_max(pcs[0]), _bbox_max(pcs[1]))
                        if score < base_score - 0.5 and (best is None or score < best[0]):
                            best = (score, pcs, line)
        d += 1.0
    return best


def shape_fitted_split(poly, max_size=MAX_PRINT_SIZE, avoid_geoms=None, depth=0):
    if avoid_geoms is None:
        avoid_geoms = []
    if _bbox_max(poly) <= max_size or depth > 10:
        return [poly], []

    result = _find_best_neck_cut(poly, max_size, avoid_geoms)
    if result is None:
        minx, miny, maxx, maxy = poly.bounds
        cx = (minx + maxx) / 2.0
        cy = (miny + maxy) / 2.0
        if (maxx - minx) >= (maxy - miny):
            line = LineString([(cx, miny - 10.0), (cx, maxy + 10.0)])
        else:
            line = LineString([(minx - 10.0, cy), (maxx + 10.0, cy)])
        strip = line.buffer(0.15, cap_style=2)
        cut = poly.difference(strip)
        pcs = polygon_components(cut)
        if len(pcs) < 2:
            return [poly], []
        pieces = []
        lines = [line]
        for p in pcs:
            sub_pieces, sub_lines = shape_fitted_split(p, max_size, avoid_geoms, depth + 1)
            pieces.extend(sub_pieces)
            lines.extend(sub_lines)
        return pieces, lines

    _, pcs, line = result
    pieces = []
    lines = [line]
    for p in pcs:
        sub_pieces, sub_lines = shape_fitted_split(p, max_size, avoid_geoms, depth + 1)
        pieces.extend(sub_pieces)
        lines.extend(sub_lines)
    return pieces, lines


def _resample_ring(poly, step=2.0):
    ring = LineString(poly.exterior.coords)
    total = ring.length
    n = max(8, int(total / step))
    distances = np.linspace(0.0, total, n, endpoint=False)
    pts = [ring.interpolate(float(s)) for s in distances]
    xy = np.asarray([[p.x, p.y] for p in pts], dtype=float)
    normals = np.zeros_like(xy)
    for i in range(n):
        a = pts[(i - 1) % n]
        b = pts[(i + 1) % n]
        tx = b.x - a.x
        ty = b.y - a.y
        length = math.hypot(tx, ty)
        if length < 1e-9:
            tx, ty, length = 1.0, 0.0, 1.0
        normals[i] = (-ty / length, tx / length)
    return xy, normals


def _greedy_ring_partition(xy, start, target):
    n = len(xy)
    cuts = [start]
    i = start + 1
    count = 1
    x0, y0 = xy[start]
    minx = maxx = x0
    miny = maxy = y0
    while count < n:
        j = i % n
        x, y = xy[j]
        nminx = min(minx, x)
        nmaxx = max(maxx, x)
        nminy = min(miny, y)
        nmaxy = max(maxy, y)
        if max(nmaxx - nminx, nmaxy - nminy) > target:
            prev = (j - 1) % n
            if prev != cuts[-1]:
                cuts.append(prev)
            px, py = xy[prev]
            minx = maxx = px
            miny = maxy = py
            minx = min(minx, x)
            maxx = max(maxx, x)
            miny = min(miny, y)
            maxy = max(maxy, y)
        else:
            minx, maxx, miny, maxy = nminx, nmaxx, nminy, nmaxy
        i += 1
        count += 1
    cidx = cuts + [start + n]
    segs = []
    for a, b in zip(cidx[:-1], cidx[1:]):
        if b <= a:
            continue
        idxs = [k % n for k in range(a, b + 1)]
        xs = xy[idxs, 0]
        ys = xy[idxs, 1]
        segs.append((xs.min(), ys.min(), xs.max(), ys.max()))
    if not segs:
        return None
    if max(max(s[2] - s[0], s[3] - s[1]) for s in segs) > target + 1e-6:
        return None
    return cuts


def _best_ring_partition(xy, forbidden, target):
    n = len(xy)
    best = None
    step = max(1, n // 120)
    for target_try in (target, target + 6.0, target + 12.0):
        for start in range(0, n, step):
            cuts = _greedy_ring_partition(xy, start, target_try)
            if cuts is None:
                continue
            collisions = 0
            for idx in cuts:
                p = xy[idx]
                if any(math.hypot(p[0] - fx, p[1] - fy) < 18.0 for fx, fy in forbidden):
                    collisions += 1
            score = (collisions, len(cuts), target_try)
            if best is None or score < best[0]:
                best = (score, cuts)
        if best is not None and best[0][0] == 0:
            break
    return [] if best is None else best[1]


def _apply_ring_cuts(loop, xy, normals, cuts):
    for half_len in (6.0, 8.0, 10.0):
        for width in (0.15, 0.25, 0.4):
            cutgeom = loop
            lines = []
            for idx in cuts:
                x, y = xy[idx]
                nx, ny = normals[idx]
                line = LineString([
                    (x - nx * half_len, y - ny * half_len),
                    (x + nx * half_len, y + ny * half_len),
                ])
                cutgeom = cutgeom.difference(line.buffer(width, cap_style=2))
                lines.append(line)
            pieces = polygon_components(cutgeom)
            if len(pieces) == len(cuts):
                return pieces, lines
    return None, []


def split_frame_band(poly, drain_specs, frame_screws, max_size=MAX_PRINT_SIZE):
    band = poly.difference(poly.buffer(-WALL_THICKNESS, join_style=2, mitre_limit=8.0))
    loops = polygon_components(band)
    if not loops:
        return [], []
    outer = max(loops, key=lambda c: (c.bounds[2] - c.bounds[0]) * (c.bounds[3] - c.bounds[1]))
    holes = [loop for loop in loops if loop is not outer]
    items = []
    seams = []
    forbidden = [(x, y) for x, y, _, _ in drain_specs]
    forbidden.extend((x, y) for x, y, _, _ in frame_screws)

    if _bbox_max(outer) > max_size:
        xy, normals = _resample_ring(outer, 2.0)
        cuts = _best_ring_partition(xy, forbidden, FRAME_SPLIT_TARGET)
        if cuts:
            pieces, lines = _apply_ring_cuts(outer, xy, normals, cuts)
            if pieces:
                for i, p in enumerate(pieces):
                    items.append({"poly": p, "kind": "outer", "index": i})
                seams.extend(lines)
            else:
                items.append({"poly": outer, "kind": "outer", "index": 0})
        else:
            items.append({"poly": outer, "kind": "outer", "index": 0})
    else:
        items.append({"poly": outer, "kind": "outer", "index": 0})

    for i, loop in enumerate(holes):
        if _bbox_max(loop) > max_size:
            xy, normals = _resample_ring(loop, 2.0)
            cuts = _best_ring_partition(xy, [], FRAME_SPLIT_TARGET)
            if cuts:
                pieces, lines = _apply_ring_cuts(loop, xy, normals, cuts)
                if pieces:
                    for j, p in enumerate(pieces):
                        items.append({"poly": p, "kind": "hole", "index": i, "sub": j})
                    seams.extend(lines)
                    continue
        items.append({"poly": loop, "kind": "hole", "index": i})
    return items, seams


def frame_screws_for_piece(piece, existing_holes, cut_lines, count):
    candidates = frame_screw_candidates(piece, existing_holes)
    if not candidates:
        return []
    filtered = candidates
    for clearance in (6.0, 4.0, 2.0):
        filtered = [
            c for c in candidates
            if all(line.distance(Point(c[0], c[1])) > clearance for line in cut_lines)
        ]
        if len(filtered) >= count:
            break
    if len(filtered) < count:
        filtered = candidates
    if not filtered:
        return []

    points = np.asarray([[c[0], c[1]] for c in filtered], dtype=float)
    center = np.asarray([(piece.bounds[0] + piece.bounds[2]) / 2.0,
                         (piece.bounds[1] + piece.bounds[3]) / 2.0])
    dist = np.linalg.norm(points - center, axis=1)
    min_spacing = FRAME_SCREW_PILOT_DIAMETER + 2.5
    chosen = []
    for _ in range(len(filtered) * 2):
        if len(chosen) >= count:
            break
        idx = int(np.argmax(dist))
        if dist[idx] < 0:
            break
        p = filtered[idx]
        dist[idx] = -1.0
        if all(math.hypot(p[0] - q[0], p[1] - q[1]) >= min_spacing for q in chosen):
            chosen.append(p)
            d_new = np.linalg.norm(points - points[idx], axis=1)
            dist = np.minimum(dist, d_new)
            dist[idx] = -1.0
    return chosen


def _line_direction(line):
    coords = list(line.coords)
    dx = coords[-1][0] - coords[0][0]
    dy = coords[-1][1] - coords[0][1]
    length = math.hypot(dx, dy)
    if length < 1e-9:
        return 1.0, 0.0
    return dx / length, dy / length


def make_ribs(poly, seam_lines):
    inner = poly.buffer(-RIB_INNER_OFFSET, join_style=2, mitre_limit=8.0)
    outer_inner = poly.buffer(-(RIB_INNER_OFFSET + RIB_THICKNESS), join_style=2, mitre_limit=8.0)
    rib_band = inner.difference(outer_inner)
    rib_band = shapely.make_valid(rib_band)
    ribs = []
    screw_specs = []
    for line in seam_lines:
        p = line.interpolate(0.5, normalized=True)
        ux, uy = _line_direction(line)
        tx, ty = -uy, ux
        region = Point(p).buffer(RIB_RADIUS, resolution=32)
        rib2d = rib_band.intersection(region)
        rib2d = shapely.make_valid(rib2d)
        comps = polygon_components(rib2d)
        if not comps:
            continue
        rib2d = max(comps, key=lambda c: c.area)
        mesh = extrude_components(rib2d, RIB_Z1 - RIB_Z0, z0=RIB_Z0)
        if mesh is None:
            continue
        for sign in (-1, 1):
            sx = p.x + tx * RIB_SCREW_OFFSET * sign
            sy = p.y + ty * RIB_SCREW_OFFSET * sign
            cyl = cylinder_along(
                (sx, sy, RIB_SCREW_Z), (ux, uy, 0.0),
                FRAME_SCREW_PILOT_DIAMETER / 2.0, 6.0
            )
            try:
                mesh = mesh.difference(cyl)
            except Exception:
                pass
            screw_specs.append((sx, sy, ux, uy))
        ribs.append(clean_mesh(mesh))
    return ribs, screw_specs


def add_pin_holes_and_dowels(base_meshes, cut_lines):
    dowels = []
    for line in cut_lines:
        p = line.interpolate(0.5, normalized=True)
        ux, uy = _line_direction(line)
        nx, ny = -uy, ux
        hole = cylinder_along(
            (p.x, p.y, FRAME_SCREW_Z), (nx, ny, 0.0),
            PIN_HOLE_DIAMETER / 2.0, 14.0
        )
        for i in range(len(base_meshes)):
            try:
                base_meshes[i] = base_meshes[i].difference(hole)
            except Exception:
                pass
        dowel = cylinder_along(
            (p.x, p.y, FRAME_SCREW_Z), (nx, ny, 0.0),
            PIN_DIAMETER / 2.0, PIN_LENGTH
        )
        dowels.append(dowel)
    return dowels


def process_large_part(name, poly, outdir, drain_z):
    plate = make_plate_footprint(poly)
    cable_center = cable_hole(plate)
    n_wall = screw_hole_count(plate)
    wall_screws = screw_holes(plate, cable_center, n_wall)

    avoid = [Point(cable_center).buffer(CABLE_DIAMETER / 2.0 + 2.0)]
    avoid.extend(Point(x, y).buffer(SCREW_DIAMETER / 2.0 + 2.0) for x, y in wall_screws)
    plate_pieces_2d, base_cut_lines = shape_fitted_split(plate, MAX_PRINT_SIZE, avoid)

    rail_band = (
        make_rail_footprint(plate, LED_RAIL_WIDTH)
        if (LED_RAIL_ENABLED or LED_RAIL_SEPARATE) and LED_RAIL_WIDTH > 0 and LED_RAIL_HEIGHT > 0
        else None
    )
    hole_geoms = [Point(cable_center).buffer(CABLE_DIAMETER / 2.0, resolution=32)]
    hole_geoms.extend(Point(x, y).buffer(SCREW_DIAMETER / 2.0, resolution=24) for x, y in wall_screws)
    hole_union = unary_union(hole_geoms)
    plate_pieces = []
    for piece in plate_pieces_2d:
        cut = piece.difference(hole_union)
        cut = shapely.make_valid(cut)
        for comp in polygon_components(cut):
            plate_pieces.append(comp)

    existing_holes = [(cable_center[0], cable_center[1], CABLE_DIAMETER / 2.0)]
    existing_holes.extend((x, y, SCREW_DIAMETER / 2.0) for x, y in wall_screws)
    piece_screws = []
    all_frame_screws = []
    for piece in plate_pieces:
        count = min(4, max(2, screw_hole_count(piece)))
        screws = frame_screws_for_piece(piece, existing_holes, base_cut_lines, count)
        piece_screws.append(screws)
        all_frame_screws.extend(screws)

    base_meshes = []
    rail_separate_meshes = []
    for piece, screws in zip(plate_pieces, piece_screws):
        mesh = extrude_components(piece, PLATE_THICKNESS, z0=0.0)
        if mesh is None:
            continue
        mesh = clean_mesh(mesh)
        for x, y, nx, ny in screws:
            cyl = cylinder_along(
                (x, y, FRAME_SCREW_Z), (nx, ny, 0.0),
                FRAME_SCREW_PILOT_DIAMETER / 2.0, FRAME_SCREW_ENGAGE + 1.0
            )
            try:
                mesh = mesh.difference(cyl)
            except Exception:
                pass
        if LED_RAIL_ENABLED and rail_band is not None:
            rail_piece = rail_band.intersection(piece)
            rail_piece = shapely.make_valid(rail_piece)
            mesh = _attach_rail(mesh, rail_piece)
        base_meshes.append(clean_mesh(mesh))

    if LED_RAIL_SEPARATE:
        rail_separate_meshes.extend(_separate_rail_meshes_for_pieces(plate, plate_pieces_2d))

    dowel_meshes = add_pin_holes_and_dowels(base_meshes, base_cut_lines)

    drain_specs = bottom_edge_normals(poly)
    frame_items, seam_lines = split_frame_band(
        poly, drain_specs, all_frame_screws, MAX_PRINT_SIZE
    )
    rib_meshes, rib_screws = make_ribs(poly, seam_lines)

    frame_meshes = []
    for item in frame_items:
        mesh = extrude_components(item["poly"], FRAME_HEIGHT, z0=0.0)
        if mesh is None:
            continue
        mesh = clean_mesh(mesh)
        for x, y, nx, ny in drain_specs:
            cyl = cylinder_along(
                (x, y, drain_z), (nx, ny, 0.0),
                DRAIN_DIAMETER / 2.0, 5.0
            )
            try:
                mesh = mesh.difference(cyl)
            except Exception:
                pass
        for x, y, nx, ny in all_frame_screws:
            cyl = cylinder_along(
                (x, y, FRAME_SCREW_Z), (nx, ny, 0.0),
                FRAME_SCREW_CLEARANCE_DIAMETER / 2.0, 5.0
            )
            try:
                mesh = mesh.difference(cyl)
            except Exception:
                pass
        for x, y, nx, ny in rib_screws:
            cyl = cylinder_along(
                (x, y, RIB_SCREW_Z), (nx, ny, 0.0),
                FRAME_SCREW_CLEARANCE_DIAMETER / 2.0, 6.0
            )
            try:
                mesh = mesh.difference(cyl)
            except Exception:
                pass
        frame_meshes.append((item, clean_mesh(mesh)))

    top, top_poly = build_top_plate(poly)

    for i, mesh in enumerate(base_meshes, start=1):
        mesh.export(os.path.join(outdir, f"{name}_Baseplatte_{i}.obj"))
    for i, rail in enumerate(rail_separate_meshes, start=1):
        rail.export(os.path.join(outdir, f"{name}_Fuehrungsschiene_{i}.obj"))
    outer_counter = 0
    hole_counters = {}
    for item, mesh in frame_meshes:
        if item["kind"] == "outer":
            suffix = f"Rahmen_{chr(65 + outer_counter)}"
            outer_counter += 1
        else:
            idx = item["index"]
            hole_counters[idx] = hole_counters.get(idx, 0) + 1
            sub = hole_counters[idx]
            suffix = f"Rahmen_H{idx + 1}_{sub}"
        mesh.export(os.path.join(outdir, f"{name}_{suffix}.obj"))
    for i, rib in enumerate(rib_meshes, start=1):
        rib.export(os.path.join(outdir, f"{name}_Rahmenlasche_{i}.obj"))
    for i, dowel in enumerate(dowel_meshes, start=1):
        dowel.export(os.path.join(outdir, f"{name}_Stift_{i}.obj"))
    top.export(os.path.join(outdir, f"{name}_Oberplatte.obj"))
    write_eps_polygons(os.path.join(outdir, f"{name}_Oberplatte.eps"), [top_poly])

    max_base = max(_bbox_max(p) for p in plate_pieces)
    max_frame = max(_bbox_max(item["poly"]) for item in frame_items) if frame_items else 0.0
    print(f"{name:24s} SPLIT  Base={len(base_meshes)} (max {max_base:.1f} mm)  "
          f"Rahmen={len(frame_meshes)} (max {max_frame:.1f} mm)  "
          f"Laschen={len(rib_meshes)}  "
          f"Stifte={len(dowel_meshes)}  "
          f"Schienen={len(rail_separate_meshes)}  "
          f"dicht={all(m.is_watertight for _, m in frame_meshes) and all(m.is_watertight for m in base_meshes) and top.is_watertight}")
    return top_poly, {
        "base_pieces": len(base_meshes),
        "frame_pieces": len(frame_meshes),
        "ribs": len(rib_meshes),
        "dowels": len(dowel_meshes),
        "max_base": max_base,
        "max_frame": max_frame,
    }


def main():
    parser = argparse.ArgumentParser(description="SVG -> 3D-Leuchtreklame (OBJ + EPS)")
    parser.add_argument("svg", help="Eingabe-SVG")
    parser.add_argument("--outdir", default=None, help="Ausgabeverzeichnis fuer OBJ- und EPS-Dateien")
    parser.add_argument("--reference-height-mm", type=float, default=REFERENCE_HEIGHT_MM,
                        help="Referenzhoehe in mm (Default 125.163)")
    parser.add_argument("--drain-z-mm", type=float, default=None,
                        help="Z-Mitte der Entwaesserungsloecher in mm (Default: halbe Rahmenhoehe = 40 mm)")
    args = parser.parse_args()

    svg_path = os.path.abspath(args.svg)
    if not os.path.isfile(svg_path):
        sys.exit(f"SVG nicht gefunden: {svg_path}")
    outdir = args.outdir or os.path.join(os.path.dirname(svg_path), "obj")
    os.makedirs(outdir, exist_ok=True)
    drain_z = args.drain_z_mm if args.drain_z_mm is not None else FRAME_HEIGHT / 2.0

    shapes = read_shapes(svg_path)
    groups = group_shapes(shapes)

    group_info = []
    for group in groups:
        geom = None
        for s in group["shapes"]:
            geom = s["poly"] if geom is None else geom.union(s["poly"])
        if geom is None or geom.is_empty:
            continue
        if not geom.is_valid:
            geom = shapely.make_valid(geom)
        group_info.append({"group": group, "geom": geom})

    text_infos = [gi for gi in group_info if not gi["group"]["is_logo"]]
    max_text_height = max(gi["geom"].bounds[3] - gi["geom"].bounds[1] for gi in text_infos)

    narrow = []
    for gi in text_infos:
        minx, miny, maxx, maxy = gi["geom"].bounds
        w = maxx - minx
        h = maxy - miny
        if h > 0 and w < 0.35 * h and h > 0.5 * max_text_height:
            narrow.append((h, gi))
    if narrow:
        ref_height_svg = max(narrow, key=lambda item: item[0])[0]
        ref_source = "schmaler Referenzbuchstabe"
    else:
        ref_height_svg = max_text_height
        ref_source = "maximale Texthoehe"
    scale = args.reference_height_mm / ref_height_svg

    all_bounds = [gi["geom"].bounds for gi in group_info]
    gx0 = min(b[0] for b in all_bounds)
    gy0 = min(b[1] for b in all_bounds)
    gx1 = max(b[2] for b in all_bounds)
    gy1 = max(b[3] for b in all_bounds)

    def to_mm(geom):
        return affinity.affine_transform(
            geom,
            [scale, 0.0, 0.0, -scale, -gx0 * scale, gy1 * scale],
        )

    parts = []
    text_label_index = 0
    for gi in group_info:
        geom_mm = to_mm(gi["geom"])
        for comp in polygon_components(geom_mm):
            comp = comp.simplify(0.02, preserve_topology=True)
            if not comp.is_valid:
                comp = shapely.make_valid(comp)
            minx, miny, maxx, maxy = comp.bounds
            cx = (minx + maxx) / 2.0
            cy = (miny + maxy) / 2.0
            local = affinity.translate(comp, -cx, -cy)
            if gi["group"]["is_logo"]:
                label = "Logo"
            else:
                if text_label_index < len(GLYPH_LABELS):
                    label = GLYPH_LABELS[text_label_index]
                else:
                    label = f"Teil{text_label_index + 1:02d}"
                text_label_index += 1
            parts.append({
                "label": label,
                "poly": local,
                "global_offset": (cx, cy),
                "is_logo": gi["group"]["is_logo"],
            })

    # Wenn ein Logo in mehrere Teile zerfaellt, durchnummerieren
    logo_total = sum(1 for p in parts if p["is_logo"])
    if logo_total > 1:
        k = 0
        for p in parts:
            if p["is_logo"]:
                k += 1
                p["label"] = f"Logo{k}"

    print(f"SVG: {svg_path}")
    print(f"Referenz: {ref_source}, Hoehe in SVG = {ref_height_svg:.4f}, Scale = {scale:.6f} mm/Einheit")
    print(f"Gesamtmass (B x H): {(gx1 - gx0) * scale:.1f} x {(gy1 - gy0) * scale:.1f} mm")
    print(f"Geometrien: {len(parts)}")
    print("")

    combined_top_polys = []
    for idx, part in enumerate(parts):
        name = f"{idx:02d}_{part['label']}"
        poly = part["poly"]

        if _bbox_max(poly) > MAX_PRINT_SIZE:
            top_poly, _info = process_large_part(name, poly, outdir, drain_z)
            off = part["global_offset"]
            combined_top_polys.append(affinity.translate(top_poly, off[0], off[1]))
            continue

        plate_poly = make_plate_footprint(poly)
        cable_center = cable_hole(plate_poly)
        n_screws = screw_hole_count(plate_poly)
        wall_screws = screw_holes(plate_poly, cable_center, n_screws)

        existing_holes = [(cable_center[0], cable_center[1], CABLE_DIAMETER / 2.0)]
        existing_holes.extend((x, y, SCREW_DIAMETER / 2.0) for x, y in wall_screws)
        frame_screws = frame_screw_positions(plate_poly, existing_holes, n_screws)

        frame, drain = build_frame(poly, drain_z)
        base = build_baseplate(plate_poly, cable_center, wall_screws)
        frame, base = add_frame_screw_holes(frame, base, frame_screws)
        top, top_poly = build_top_plate(poly)

        rail_separate = _build_separate_rail(plate_poly) if LED_RAIL_SEPARATE else None

        frame_path = os.path.join(outdir, f"{name}_Rahmen.obj")
        base_path = os.path.join(outdir, f"{name}_Baseplatte.obj")
        top_obj_path = os.path.join(outdir, f"{name}_Oberplatte.obj")
        top_eps_path = os.path.join(outdir, f"{name}_Oberplatte.eps")
        frame.export(frame_path)
        base.export(base_path)
        top.export(top_obj_path)
        write_eps_polygons(top_eps_path, [top_poly])
        if rail_separate is not None:
            rail_separate.export(os.path.join(outdir, f"{name}_Fuehrungsschiene.obj"))

        off = part["global_offset"]
        combined_top_polys.append(affinity.translate(top_poly, off[0], off[1]))

        dims = poly.bounds
        top_dims = top_poly.bounds
        print(f"{name:24s} BxH={dims[2] - dims[0]:7.2f}x{dims[3] - dims[1]:7.2f} mm  "
              f"Wandloecher={len(wall_screws)}  Rahmenschrauben={len(frame_screws)}  "
              f"Entwaesserung={len(drain)}  "
              f"Oberplatte={top_dims[2] - top_dims[0]:7.2f}x{top_dims[3] - top_dims[1]:7.2f} mm  "
              f"dicht={frame.is_watertight and base.is_watertight and top.is_watertight}")

    if _polygons_overlap(combined_top_polys):
        combined_top_polys = shelf_layout(combined_top_polys)
        combined_layout = "Raster (Ueberlappung vermieden)"
    else:
        combined_layout = "SVG-Layout"
    combined_eps_path = os.path.join(outdir, "Oberplatten_alle.eps")
    write_eps_polygons(combined_eps_path, combined_top_polys)

    for pattern in ("*_komplett.obj", "komplett_Leuchtreklame.obj"):
        for old_path in glob.glob(os.path.join(outdir, pattern)):
            try:
                os.remove(old_path)
            except OSError:
                pass

    print("")
    print(f"Dateien geschrieben nach: {outdir}")
    print(f"  pro Teil: <name>_Rahmen.obj, <name>_Baseplatte.obj, "
          f"<name>_Oberplatte.obj, <name>_Oberplatte.eps, optional <name>_Fuehrungsschiene.obj")
    print(f"  grosse Teile: <name>_Baseplatte_1..N.obj, <name>_Rahmen_A.., "
          f"<name>_Rahmenlasche_1.., <name>_Stift_1.., <name>_Fuehrungsschiene_1..")
    print(f"  Sammel-EPS: {os.path.basename(combined_eps_path)} ({combined_layout})")
    print(f"  Rahmen: Wandstaerke {WALL_THICKNESS} mm, Hoehe {FRAME_HEIGHT} mm, "
          f"Entwaesserung {DRAIN_DIAMETER} mm bei Z={drain_z:.1f} mm")
    if LED_RAIL_ENABLED and LED_RAIL_WIDTH > 0 and LED_RAIL_HEIGHT > 0:
        rail_text = f"Fuehrungsschiene eingebettet {LED_RAIL_WIDTH:g} x {LED_RAIL_HEIGHT:g} mm, "
    elif LED_RAIL_SEPARATE and LED_RAIL_WIDTH > 0 and LED_RAIL_HEIGHT > 0:
        rail_text = f"Fuehrungsschiene separat {LED_RAIL_WIDTH:g} x {LED_RAIL_HEIGHT:g} mm, "
    else:
        rail_text = ""
    print(f"  Baseplatte: Dicke {PLATE_THICKNESS} mm, Offset {PLATE_OFFSET} mm, "
          f"{rail_text}Kabel {CABLE_DIAMETER} mm bei {CABLE_FROM_TOP} mm von oben, "
          f"Wandloecher {SCREW_DIAMETER} mm")
    print(f"  Rahmenschrauben: {FRAME_SCREW_CLEARANCE_DIAMETER} mm Durchgang / "
          f"{FRAME_SCREW_PILOT_DIAMETER} mm Pilot, Z={FRAME_SCREW_Z:.1f} mm, "
          f"Einschraubtiefe {FRAME_SCREW_ENGAGE} mm")
    print(f"  Rahmenlaschen: {RIB_THICKNESS} mm dick, Z={RIB_Z0:.0f}..{RIB_Z1:.0f} mm, "
          f"2x M3 pro Stoss bei Z={RIB_SCREW_Z:.0f} mm")
    print(f"  Verbindungsstifte: {PIN_DIAMETER} mm x {PIN_LENGTH} mm, "
          f"Bohrung {PIN_HOLE_DIAMETER} mm")
    print(f"  Oberplatte: ohne Ueberstand, {TOP_PLATE_THICKNESS:.1f} mm dick, "
          f"Einsteckwand {TOP_PLATE_LIP_HEIGHT:.1f} mm hoch / "
          f"{TOP_PLATE_LIP_THICKNESS:.1f} mm stark, "
          f"OBJ bei Z=0..{TOP_PLATE_THICKNESS + TOP_PLATE_LIP_HEIGHT:.1f} mm "
          f"(Drucklage: Platte unten)")


if __name__ == "__main__":
    main()
