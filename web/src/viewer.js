import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const KIND_COLORS = {
  frame: 0xd9d6cf,
  base: 0x445064,
  top: 0xaecce6,
  rib: 0xf0a23a,
  pin: 0x4db3e6,
  rail: 0x7bd389,
};

const PART_PALETTE = [
  0x4e79a7, 0xf28e2b, 0x59a14f, 0xe15759, 0x76b7b2, 0xedc948,
  0xb07aa1, 0xff9da7, 0x9c755f, 0xbab0ac, 0x86bcb6, 0xd372b8,
];

export class Viewer {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 100000);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.classList.add("viewer-canvas");
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 30000;

    this.modelRoot = new THREE.Group();
    // Modellkoordinaten wie im Python-Skript: X/Y = Zeichenebene, Z = Bautiefe.
    // Three.js zeigt nach +Y nach oben, daher bleibt das Modell ungedreht stehen.
    this.scene.add(this.modelRoot);
    this.offsetGroup = new THREE.Group();
    this.modelRoot.add(this.offsetGroup);

    this.pieceGroups = [];
    this.partGroups = [];
    this.hiddenParts = new Set();
    this.materials = [];
    this.cfg = null;
    this.model = null;
    this.selection = null;
    this.soloPiece = null;
    this.layoutMode = null;
    this.printBounds = null;

    this._setupLights();
    this._setupGround();

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this._downPos = null;
    this.renderer.domElement.addEventListener("pointerdown", (e) => {
      this._downPos = { x: e.clientX, y: e.clientY };
    });
    this.renderer.domElement.addEventListener("pointerup", (e) => {
      if (!this._downPos) return;
      const moved = Math.hypot(e.clientX - this._downPos.x, e.clientY - this._downPos.y);
      this._downPos = null;
      if (moved > 5) return;
      this._handleClick(e);
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this._animate = this._animate.bind(this);
    this.renderer.setAnimationLoop(this._animate);
  }

  _setupLights() {
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.35);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(180, 320, 220);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 4000;
    key.shadow.camera.left = -1500;
    key.shadow.camera.right = 1500;
    key.shadow.camera.top = 1500;
    key.shadow.camera.bottom = -1500;
    this.keyLight = key;
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0xdfeaff, 1.1);
    fill.position.set(-260, 160, -180);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xffffff, 0.8);
    rim.position.set(30, 120, -320);
    this.scene.add(rim);
  }

  _setupGround() {
    this.groundGroup = new THREE.Group();
    const planeGeo = new THREE.CircleGeometry(4000, 64);
    const shadowMat = new THREE.ShadowMaterial({ opacity: 0.22, color: 0x000000 });
    this.ground = new THREE.Mesh(planeGeo, shadowMat);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.position.y = -0.05;
    this.ground.receiveShadow = true;
    this.groundGroup.add(this.ground);

    this.grid = new THREE.GridHelper(2000, 40, 0x9aa4b2, 0xc7ced8);
    this.grid.material.opacity = 0.4;
    this.grid.material.transparent = true;
    this.grid.position.y = 0;
    this.groundGroup.add(this.grid);
    this.scene.add(this.groundGroup);

    this.axes = new THREE.AxesHelper(120);
    this.axes.visible = false;
    this.scene.add(this.axes);
  }

  setModel(model, cfg, options = {}) {
    const fit = options.fit !== false;
    this.model = model;
    this.cfg = cfg;
    this._clearModel();
    this.materials = [];
    this.pieceGroups = [];
    this.partGroups = [];
    this.soloPiece = null;
    this.layoutMode = null;
    this.printBounds = null;
    if (!model || !model.parts.length) return;

    const bounds = worldBoundsOfParts(model);
    this.offsetGroup.position.set(-bounds.centerX, 0, -bounds.centerZ);
    this.model.bounds = bounds;

    const partMats = new Map();
    for (let pi = 0; pi < model.parts.length; pi++) {
      const part = model.parts[pi];
      const partGroup = new THREE.Group();
      partGroup.userData.partIndex = pi;
      this.partGroups.push(partGroup);
      for (let pieceIndex = 0; pieceIndex < part.pieces.length; pieceIndex++) {
        const piece = part.pieces[pieceIndex];
        const key = `part-${part.colorIndex}-${piece.kind}`;
        if (!partMats.has(key)) {
          partMats.set(key, this._makeMaterial(piece.kind, part, cfg));
          this.materials.push(partMats.get(key));
        }
        const mat = partMats.get(key);
        const mesh = new THREE.Mesh(piece.geometry, mat);
        mesh.castShadow = piece.kind !== "top" || !cfg.showTop;
        mesh.receiveShadow = true;
        mesh.userData.partIndex = pi;
        mesh.userData.pieceIndex = this.pieceGroups.length;
        mesh.userData.kind = piece.kind;
        const holder = new THREE.Group();
        holder.add(mesh);
        holder.userData.kind = piece.kind;
        holder.userData.partIndex = pi;
        holder.userData.pieceIndex = this.pieceGroups.length;
        partGroup.add(holder);
        const b = piece.geometry.boundingBox || (piece.geometry.computeBoundingBox(), piece.geometry.boundingBox);
        this.pieceGroups.push({
          holder,
          mesh,
          kind: piece.kind,
          partIndex: pi,
          pieceIndex: this.pieceGroups.length,
          piece,
          centerX: (b.min.x + b.max.x) / 2,
          centerZ: (b.min.z + b.max.z) / 2,
          width: b.max.x - b.min.x,
          depth: b.max.z - b.min.z,
          height: b.max.y - b.min.y,
        });
      }
      this.offsetGroup.add(partGroup);
      partGroup.visible = true;
    }

    this._computePrintLayout();
    this.applyDisplay(cfg);
    this._resizeGround(bounds);
    this.applyDisplay(cfg);
    if (fit) this.fitView(false);
  }

  _computePrintLayout() {
    const pieces = this.pieceGroups;
    const n = pieces.length;
    if (!n) {
      this.printBounds = null;
      return;
    }
    // Drucklage: alle Teile flach auf das Druckbett legen (+90° um X).
    // Aus der Zeichenebene X/Y wird die Druckbett-Ebene, Z wird zur Höhe.
    // Die Baseplatte wird umgekehrt (-90°) gedreht, damit die Platte unten
    // aufliegt und die Führungsschiene nach oben zeigt.
    const rotUp = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    const rotBase = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    const box = new THREE.Box3();
    for (const pg of pieces) {
      box.setFromBufferAttribute(pg.mesh.geometry.getAttribute("position"));
      pg.printBox = box.clone().applyMatrix4(pg.kind === "base" || pg.kind === "rail" ? rotBase : rotUp);
      pg.printW = pg.printBox.max.x - pg.printBox.min.x;
      pg.printD = pg.printBox.max.z - pg.printBox.min.z;
      pg.printH = pg.printBox.max.y - pg.printBox.min.y;
    }
    const maxW = Math.max(...pieces.map((p) => p.printW), 1);
    const maxD = Math.max(...pieces.map((p) => p.printD), 1);
    const gap = Math.max(22, Math.max(maxW, maxD) * 0.07);
    const cellW = maxW + gap;
    const cellD = maxD + gap;
    const cols = Math.max(1, Math.min(20, Math.ceil(Math.sqrt(n))));
    const rows = Math.ceil(n / cols);
    const layoutW = cols * cellW;
    const layoutD = rows * cellD;
    const bounds = this.model?.bounds || { centerX: 0, centerZ: 0 };
    const baseX = bounds.centerX - layoutW / 2 + cellW / 2;
    const baseZ = bounds.centerZ - layoutD / 2 + cellD / 2;
    pieces.forEach((pg, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const targetX = baseX + col * cellW;
      const targetZ = baseZ + row * cellD;
      pg.layout = {
        dx: targetX - (pg.printBox.min.x + pg.printBox.max.x) / 2,
        dy: -pg.printBox.min.y,
        dz: targetZ - (pg.printBox.min.z + pg.printBox.max.z) / 2,
        targetX,
        targetZ,
      };
    });
    this.printBounds = { width: layoutW, depth: layoutD, cols, rows };
  }

  _makeMaterial(kind, part, cfg) {
    const color = cfg.colorMode === "part"
      ? PART_PALETTE[(part.colorIndex || 0) % PART_PALETTE.length]
      : KIND_COLORS[kind] ?? 0xcccccc;
    const isTop = kind === "top";
    const seeThrough = isTop && !!cfg.topTransparent;
    const mat = new THREE.MeshStandardMaterial({
      color,
      roughness: isTop ? 0.18 : kind === "base" ? 0.55 : 0.62,
      metalness: kind === "pin" ? 0.55 : 0.05,
      transparent: seeThrough,
      opacity: seeThrough ? 0.55 : 1,
      side: isTop ? THREE.DoubleSide : THREE.FrontSide,
      depthWrite: true,
      wireframe: !!cfg.wireframe,
      emissive: 0x000000,
    });
    if (kind === "frame") {
      mat.roughness = 0.35;
      mat.metalness = 0.02;
    }
    mat.userData = { kind, colorIndex: part.colorIndex || 0 };
    return mat;
  }

  restyle(cfg) {
    this.cfg = cfg;
    for (const mat of this.materials) {
      const kind = mat.userData.kind;
      const colorIndex = mat.userData.colorIndex || 0;
      const isTop = kind === "top";
      const seeThrough = isTop && !!cfg.topTransparent;
      if (cfg.colorMode === "part") {
        mat.color.setHex(PART_PALETTE[colorIndex % PART_PALETTE.length]);
      } else {
        mat.color.setHex(KIND_COLORS[kind] ?? 0xcccccc);
      }
      mat.wireframe = !!cfg.wireframe;
      mat.transparent = seeThrough;
      mat.opacity = seeThrough ? 0.55 : 1;
      mat.depthWrite = true;
      mat.side = isTop ? THREE.DoubleSide : THREE.FrontSide;
      mat.needsUpdate = true;
    }
    this.applyDisplay(cfg);
  }

  setPartVisible(index, visible) {
    if (visible) this.hiddenParts.delete(index);
    else this.hiddenParts.add(index);
    this.applyDisplay(this.cfg);
  }

  setSoloPiece(index) {
    this.soloPiece = index == null ? null : index;
    this.applyDisplay(this.cfg);
  }

  clearSolo() {
    this.soloPiece = null;
    if (this.cfg) this.applyDisplay(this.cfg);
  }

  applyDisplay(cfg) {
    this.cfg = cfg;
    const mode = cfg.viewMode === "print" ? "print" : "assembly";
    const visibleKinds = {
      frame: cfg.showFrame,
      base: cfg.showBase,
      top: cfg.showTop,
      rib: cfg.showRibs,
      pin: cfg.showPins,
      rail: cfg.showRail,
    };
    const e = (cfg.explode / 100) * Math.max(30, Math.min(300, (this.model?.bounds?.depth || 80) * 1.6));
    const off = { base: 0, frame: e * 0.55, top: e * 1.7, rib: e * 0.85, pin: e * 1.15, rail: e * 0.25 };
    for (const pg of this.pieceGroups) {
      const isSolo = this.soloPiece != null && this.soloPiece === pg.pieceIndex;
      const soloOk = this.soloPiece == null || isSolo;
      // Das isolierte Einzelteil bleibt sichtbar, auch wenn sein Typ in der
      // Darstellung ausgeblendet wurde – sonst wäre die Einzelansicht leer.
      pg.holder.visible = (isSolo || !!visibleKinds[pg.kind]) && !this.hiddenParts.has(pg.partIndex) && soloOk;
      if (mode === "print" && pg.layout) {
        pg.holder.rotation.x = pg.kind === "base" || pg.kind === "rail" ? -Math.PI / 2 : Math.PI / 2;
        pg.holder.position.set(pg.layout.dx, pg.layout.dy, pg.layout.dz);
      } else {
        pg.holder.rotation.x = 0;
        pg.holder.position.set(0, 0, off[pg.kind] || 0);
      }
    }
    if (mode !== this.layoutMode && this.model) {
      this.layoutMode = mode;
      this._resizeGround(this.model.bounds);
    }
    this.layoutMode = mode;
    for (const m of this.materials) {
      m.wireframe = !!cfg.wireframe;
      m.needsUpdate = true;
    }
    this.grid.visible = !!cfg.showGrid;
    this.axes.visible = !!cfg.showAxes;
    if (this.ground) this.ground.visible = true;
    this._applyBackground(cfg.background);
  }

  _applyBackground(mode) {
    const colors = {
      studio: { grid1: 0x9aa4b2, grid2: 0xc7ced8, shadow: 0.22 },
      light: { grid1: 0x8d99a8, grid2: 0xd6dbe2, shadow: 0.18 },
      dark: { grid1: 0x3f4d63, grid2: 0x223047, shadow: 0.45 },
    };
    const c = colors[mode] || colors.studio;
    this.grid.material.color.setHex(c.grid1);
    this.grid.material.opacity = mode === "dark" ? 0.55 : 0.4;
    if (this.ground) this.ground.material.opacity = c.shadow;
  }

  _resizeGround(bounds) {
    const pw = this.printBounds?.width || 0;
    const pd = this.printBounds?.depth || 0;
    const size = Math.max(400, Math.min(16000, Math.max(bounds.width, bounds.depth, pw, pd) * 2.1));
    const gridSize = Math.ceil(size / 100) * 100;
    this.scene.remove(this.groundGroup);
    this.groundGroup = new THREE.Group();
    const planeGeo = new THREE.CircleGeometry(gridSize, 64);
    const shadowMat = new THREE.ShadowMaterial({ opacity: 0.22, color: 0x000000 });
    this.ground = new THREE.Mesh(planeGeo, shadowMat);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.position.y = -0.05;
    this.ground.receiveShadow = true;
    this.groundGroup.add(this.ground);
    const divisions = Math.max(10, Math.min(100, Math.round(gridSize / 100)));
    this.grid = new THREE.GridHelper(gridSize, divisions, 0x9aa4b2, 0xc7ced8);
    this.grid.material.opacity = 0.4;
    this.grid.material.transparent = true;
    this.groundGroup.add(this.grid);
    this.scene.add(this.groundGroup);
    this.axes.scale.setScalar(Math.max(0.5, Math.min(20, gridSize / 400)));
    if (this.cfg) this.applyDisplay(this.cfg);
  }

  fitView(animate = true, partIndex = null, pieceIndex = null) {
    if (!this.model || !this.model.parts.length) return;
    this.offsetGroup.updateWorldMatrix(true, true);
    const box = new THREE.Box3();
    if (pieceIndex != null) {
      const pg = this.pieceGroups[pieceIndex];
      if (pg) {
        pg.holder.updateWorldMatrix(true, false);
        box.expandByObject(pg.holder);
      }
      if (box.isEmpty()) box.copy(new THREE.Box3().setFromObject(this.offsetGroup));
    } else if (partIndex != null) {
      for (const pg of this.pieceGroups) {
        if (pg.partIndex !== partIndex || !pg.holder.visible) continue;
        pg.holder.updateWorldMatrix(true, false);
        box.expandByObject(pg.holder);
      }
      if (box.isEmpty()) box.copy(new THREE.Box3().setFromObject(this.offsetGroup));
    } else {
      box.setFromObject(this.offsetGroup);
    }
    if (box.isEmpty()) return;
    this.offsetGroup.updateWorldMatrix(true, true);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const fov = (this.camera.fov * Math.PI) / 180;
    const aspect = Math.max(0.3, this.camera.aspect || 1);
    const radius = 0.5 * Math.hypot(size.x, size.y, size.z);
    const vHalf = fov / 2;
    const hHalf = Math.atan(Math.tan(vHalf) * aspect);
    const halfAngle = Math.min(vHalf, hHalf);
    const margin = partIndex != null || pieceIndex != null
      ? 1.18
      : (this.layoutMode === "print" ? 1.22 : 1.05);
    let distance = (radius / Math.max(0.05, Math.sin(halfAngle))) * margin;
    distance = Math.max(distance, maxDim * 0.55, 20);
    const dir = this.layoutMode === "print"
      ? new THREE.Vector3(0.22, 0.82, 0.53).normalize()
      : new THREE.Vector3(0.34, 0.34, 0.9).normalize();
    const targetPos = center.clone().addScaledVector(dir, distance);
    this.camera.near = Math.max(0.1, distance / 2000);
    this.camera.far = distance * 40;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    if (animate) {
      this._animateCamera(targetPos, center);
    } else {
      this.camera.position.copy(targetPos);
      this.controls.update();
    }
    this._fitShadow(center, maxDim);
  }

  _fitShadow(center, maxDim) {
    if (!this.keyLight) return;
    const d = Math.max(300, maxDim * 1.3);
    this.keyLight.position.set(center.x + d * 0.7, center.y + d * 1.1, center.z + d * 0.8);
    this.keyLight.target.position.copy(center);
    this.scene.add(this.keyLight.target);
    const cam = this.keyLight.shadow.camera;
    cam.left = -d;
    cam.right = d;
    cam.top = d;
    cam.bottom = -d;
    cam.near = 1;
    cam.far = d * 5;
    cam.updateProjectionMatrix();
  }

  _animateCamera(targetPos, target) {
    if (this._camAnim) cancelAnimationFrame(this._camAnim);
    const startPos = this.camera.position.clone();
    const startTarget = this.controls.target.clone();
    const t0 = performance.now();
    const duration = 520;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / duration);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.camera.position.lerpVectors(startPos, targetPos, e);
      this.controls.target.lerpVectors(startTarget, target, e);
      this.controls.update();
      if (k < 1) this._camAnim = requestAnimationFrame(step);
    };
    this._camAnim = requestAnimationFrame(step);
  }

  _handleClick(ev) {
    if (!this.model) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const meshes = this.pieceGroups.filter((pg) => pg.holder.visible).map((pg) => pg.mesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length) {
      const pieceIndex = hits[0].object.userData.pieceIndex;
      if (this.callbacks.onSelectPiece && pieceIndex != null) {
        this.callbacks.onSelectPiece(pieceIndex);
      } else {
        const idx = hits[0].object.userData.partIndex;
        if (this.callbacks.onSelectPart) this.callbacks.onSelectPart(idx);
      }
    }
  }

  _clearModel() {
    while (this.offsetGroup.children.length) {
      this.offsetGroup.remove(this.offsetGroup.children[0]);
    }
    for (const m of this.materials) m.dispose();
    this.offsetGroup.position.set(0, 0, 0);
  }

  disposeModelGeometry(model) {
    for (const part of model?.parts || []) {
      for (const piece of part.pieces) piece.geometry?.dispose?.();
    }
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _animate() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  screenshot() {
    const bg = { studio: 0xeef2f7, light: 0xffffff, dark: 0x0b1220 }[this.cfg?.background] ?? 0xeef2f7;
    const previous = this.scene.background;
    this.scene.background = new THREE.Color(bg);
    this.renderer.render(this.scene, this.camera);
    const data = this.renderer.domElement.toDataURL("image/png");
    this.scene.background = previous;
    return data;
  }
}

function worldBoundsOfParts(model) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const part of model.parts) {
    for (const piece of part.pieces) {
      const b = piece.geometry.boundingBox || (piece.geometry.computeBoundingBox(), piece.geometry.boundingBox);
      minX = Math.min(minX, b.min.x);
      minY = Math.min(minY, b.min.y);
      minZ = Math.min(minZ, b.min.z);
      maxX = Math.max(maxX, b.max.x);
      maxY = Math.max(maxY, b.max.y);
      maxZ = Math.max(maxZ, b.max.z);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; minZ = 0; maxX = 100; maxY = 100; maxZ = 10;
  }
  return {
    width: maxX - minX,
    height: maxY - minY,
    depth: maxZ - minZ,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    centerZ: (minZ + maxZ) / 2,
  };
}
