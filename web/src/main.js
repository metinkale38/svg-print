import { DEFAULTS, SCHEMA, cloneDefaults } from "./defaults.js";
import { analyzeSvg } from "./svg.js";
import { buildAll } from "./builder.js";
import { Viewer } from "./viewer.js";
import { downloadZip, downloadOBJ, downloadEPS, downloadJSON } from "./exporters.js";
import exampleSvg from "../examples/logo.svg";

const STORAGE_KEY = "svgSignStudio.config.v1";
const PART_HEX = [
  "#4e79a7", "#f28e2b", "#59a14f", "#e15759", "#76b7b2", "#edc948",
  "#b07aa1", "#ff9da7", "#9c755f", "#bab0ac", "#86bcb6", "#d372b8",
];
const VIEW_ONLY = new Set([
  "explode", "showFrame", "showBase", "showTop", "showRibs", "showPins", "showRail",
  "showGrid", "showAxes", "background", "exportLayout", "viewMode",
]);
const PIECE_KINDS = {
  frame: { label: "Rahmen", color: "#d9d7d2" },
  base: { label: "Baseplatte", color: "#445064" },
  top: { label: "Oberplatte", color: "#b9d2e8" },
  rib: { label: "Rahmenlasche", color: "#f0a23a" },
  pin: { label: "Stift", color: "#4db3e6" },
  rail: { label: "Führungsschiene", color: "#7bd389" },
};
const STYLE_ONLY = new Set(["wireframe", "colorMode", "topTransparent"]);

const $ = (sel, root = document) => root.querySelector(sel);

const fieldByKey = new Map();
for (const section of SCHEMA) {
  for (const field of section.fields) fieldByKey.set(field.key, field);
}
let cfg = loadConfig();
let source = { name: "LOGO (Beispiel)", text: exampleSvg, size: exampleSvg.length };
let analysis = null;
let model = null;
let viewer = null;
let selectedLabel = null;
let selectedPieceKey = null;
let activeTab = cfg.viewMode === "print" ? "pieces" : "parts";
let pieceFilter = "all";
let hiddenParts = new Set();
let buildSeq = 0;
let rebuildTimer = null;
let progressTimer = null;
let busy = false;
let pendingFit = true;
let lastOverallSize = null;
let lastBuildMs = 0;
let viewerError = null;


function boot() {
  injectIcons();
  buildConfigUI();
  bindUi();
  initViewer();
  applyViewportBackground();
  updateSourceMeta();
  // Beispiel direkt laden
  scheduleRebuild(true);
}

function initViewer() {
  const mount = $("#viewerMount");
  try {
    viewer = new Viewer(mount, {
      onSelectPart: (index) => {
        if (!model || !model.parts[index]) return;
        selectPart(index, true);
      },
      onSelectPiece: (index) => {
        if (!model) return;
        selectPiece(index, true);
      },
    });
  } catch (err) {
    console.error(err);
    viewerError = "WebGL ist in diesem Browser nicht verfügbar. Die 3D-Vorschau kann nicht gestartet werden.";
    showError(viewerError);
  }
}

// --- Konfigurations-UI ---------------------------------------------------

function buildConfigUI() {
  const host = $("#configSections");
  host.innerHTML = "";
  for (const section of SCHEMA) {
    const details = document.createElement("details");
    details.className = "config-card";
    details.open = !!section.open;
    const summary = document.createElement("summary");
    summary.textContent = section.title;
    details.appendChild(summary);
    const body = document.createElement("div");
    body.className = "config-body";

    for (const field of section.fields) {
      const wrap = document.createElement("div");
      wrap.className = "field";
      wrap.dataset.key = field.key;
      if (field.type === "checkbox") wrap.classList.add("field-check");
      if (field.type === "select" && field.options.some((o) => String(o[1]).length > 20)) {
        wrap.classList.add("full-select");
      }
      if (field.visibleIf) wrap.dataset.visibleIf = "1";

      const label = document.createElement("label");
      label.htmlFor = `cfg-${field.key}`;
      label.textContent = field.label;
      if (field.help) {
        const hint = document.createElement("span");
        hint.className = "hint";
        hint.textContent = field.help;
        hint.style.display = "block";
        label.appendChild(hint);
      }

      let input;
      if (field.type === "checkbox") {
        input = document.createElement("input");
        input.type = "checkbox";
        input.id = `cfg-${field.key}`;
        input.checked = !!cfg[field.key];
        const sw = document.createElement("label");
        sw.className = "switch";
        sw.appendChild(input);
        sw.appendChild(document.createElement("span"));
        wrap.appendChild(label);
        wrap.appendChild(sw);
      } else if (field.type === "select") {
        input = document.createElement("select");
        input.id = `cfg-${field.key}`;
        for (const [value, text] of field.options) {
          const opt = document.createElement("option");
          opt.value = String(value);
          opt.textContent = text;
          input.appendChild(opt);
        }
        input.value = String(cfg[field.key]);
        wrap.appendChild(label);
        wrap.appendChild(input);
      } else if (field.type === "range") {
        input = document.createElement("input");
        input.type = "range";
        input.id = `cfg-${field.key}`;
        input.min = field.min ?? 0;
        input.max = field.max ?? 100;
        input.step = field.step ?? 1;
        input.value = cfg[field.key];
        const val = document.createElement("span");
        val.className = "range-val";
        val.dataset.rangeVal = field.key;
        val.textContent = `${cfg[field.key]}${field.unit || ""}`;
        wrap.appendChild(label);
        wrap.appendChild(input);
        wrap.appendChild(val);
      } else {
        input = document.createElement("input");
        input.type = "number";
        input.id = `cfg-${field.key}`;
        input.min = field.min;
        input.max = field.max;
        input.step = field.step ?? 1;
        input.value = cfg[field.key];
        wrap.appendChild(label);
        wrap.appendChild(input);
        if (field.unit) {
          const unit = document.createElement("span");
          unit.className = "unit";
          unit.textContent = field.unit;
          wrap.appendChild(unit);
        }
      }
      input.dataset.key = field.key;

      const handler = () => {
        const value = readInputValue(field, input);
        if (value === undefined) return;
        cfg[field.key] = value;
        if (field.type === "range") {
          const rv = $(`[data-range-val="${field.key}"]`);
          if (rv) rv.textContent = `${value}${field.unit || ""}`;
        }
        if (field.visibleIf) refreshVisibility();
        saveConfig();
        if (field.key === "viewMode") {
          applyViewModeChange();
        } else if (VIEW_ONLY.has(field.key)) {
          applyViewOnly(field.key);
        } else if (STYLE_ONLY.has(field.key)) {
          applyStyleOnly();
        } else {
          scheduleRebuild();
        }
      };
      if (field.type === "checkbox" || field.type === "select") {
        input.addEventListener("change", handler);
      } else if (field.type === "range") {
        input.addEventListener("input", handler);
      } else {
        input.addEventListener("input", handler);
        input.addEventListener("change", () => {
          if (input.value === "") {
            input.value = cfg[field.key];
            return;
          }
          const n = Number(input.value);
          if (Number.isFinite(n)) {
            const min = field.min ?? -Infinity;
            const max = field.max ?? Infinity;
            const clamped = Math.min(max, Math.max(min, n));
            if (clamped !== n) input.value = clamped;
            cfg[field.key] = clamped;
            saveConfig();
            scheduleRebuild();
          }
        });
      }
      body.appendChild(wrap);
      fieldByKey.set(field.key, field);
    }
    details.appendChild(body);
    host.appendChild(details);
  }
  refreshVisibility();
  syncToolbar();
}

function readInputValue(field, input) {
  if (field.type === "checkbox") return input.checked;
  if (field.type === "select") {
    const raw = input.value;
    const defaultType = typeof DEFAULTS[field.key];
    if (defaultType === "number") {
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    }
    return raw;
  }
  const n = Number(input.value);
  if (input.value === "" || !Number.isFinite(n)) return undefined;
  return n;
}

function refreshConfigUI() {
  for (const [key, field] of fieldByKey) {
    const input = $(`#cfg-${key}`);
    if (!input) continue;
    if (field.type === "checkbox") input.checked = !!cfg[key];
    else input.value = String(cfg[key]);
    if (field.type === "range") {
      const rv = $(`[data-range-val="${key}"]`);
      if (rv) rv.textContent = `${cfg[key]}${field.unit || ""}`;
    }
  }
  refreshVisibility();
  syncToolbar();
  applyViewportBackground();
}

function refreshVisibility() {
  for (const field of fieldByKey.values()) {
    if (!field.visibleIf) continue;
    const wrap = $(`.field[data-key="${field.key}"]`);
    if (wrap) wrap.classList.toggle("hidden", !field.visibleIf(cfg));
  }
}

function applyViewOnly(key) {
  updateSourceMeta();
  if (!viewer) return;
  if (key === "viewMode") {
    applyViewModeChange();
    return;
  }
  viewer.applyDisplay(cfg);
  if (key === "background") applyViewportBackground();
  syncToolbar();
}

function applyViewModeChange() {
  clearSolo({ fit: false });
  if (cfg.viewMode === "print") {
    selectedLabel = null;
    renderPartList();
    setActiveTab("pieces");
  } else {
    setActiveTab("parts");
  }
  if (viewer) {
    viewer.applyDisplay(cfg);
    viewer.fitView(true);
  }
  syncToolbar();
  updateHud();
}

function applyStyleOnly() {
  if (!viewer) return;
  viewer.restyle(cfg);
  syncToolbar();
}

// --- SVG laden & bauen ---------------------------------------------------

function bindUi() {
  $("#btnLoadSvg").addEventListener("click", () => $("#fileSvg").click());
  $("#dropzone").addEventListener("click", () => $("#fileSvg").click());
  $("#dropzone").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      $("#fileSvg").click();
    }
  });
  $("#fileSvg").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (file) await loadSvgFile(file);
    e.target.value = "";
  });
  $("#btnExample").addEventListener("click", () => {
    loadSource(exampleSvg, "LOGO (Beispiel)", true);
    toast("Beispiel geladen.", "success");
  });
  $("#btnResetConfig").addEventListener("click", () => {
    cfg = cloneDefaults();
    refreshConfigUI();
    saveConfig();
    applyAllViewOnly();
    scheduleRebuild(true);
    toast("Einstellungen zurückgesetzt.", "info");
  });
  $("#btnSaveConfig").addEventListener("click", () => {
    downloadJSON(`svg_sign_studio_config_${dateStamp()}.json`, {
      app: "SVG Sign Studio",
      version: "1.0.0",
      settings: cfg,
    });
  });
  $("#btnLoadConfig").addEventListener("click", () => $("#fileConfig").click());
  $("#fileConfig").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (file) await loadConfigFile(file);
    e.target.value = "";
  });
  $("#btnExportObj").addEventListener("click", () => {
    if (!model || !model.parts.length) return toast("Noch kein Modell zum Exportieren.", "warn");
    try {
      const name = downloadOBJ(model, cfg, exportMeta());
      if (name) toast(`Gesamt-OBJ erstellt: ${name}`, "success", 6000);
    } catch (err) {
      toast("OBJ-Export fehlgeschlagen: " + err.message, "error", 7000);
    }
  });
  $("#btnExportEps").addEventListener("click", () => {
    if (!model || !model.parts.length) return toast("Noch kein Modell zum Exportieren.", "warn");
    try {
      const name = downloadEPS(model);
      if (name) toast(`EPS erstellt: ${name}`, "success", 6000);
    } catch (err) {
      toast("EPS-Export fehlgeschlagen: " + err.message, "error", 7000);
    }
  });
  $("#btnExportJson").addEventListener("click", () => {
    downloadJSON(`svg_sign_studio_config_${dateStamp()}.json`, {
      app: "SVG Sign Studio",
      version: "1.0.0",
      settings: cfg,
    });
    toast("Konfiguration gespeichert.", "success");
  });
  $("#btnExportZip").addEventListener("click", async () => {
    if (!model || !model.parts.length) {
      toast("Noch kein Modell zum Exportieren.", "warn");
      return;
    }
    showProgress("Erstelle ZIP-Paket…");
    $("#progress").hidden = false;
    try {
      await nextFrame();
      const name = downloadZip(model, cfg, exportMeta());
      toast(`ZIP erstellt: ${name}`, "success", 6000);
    } catch (err) {
      console.error(err);
      toast("Export fehlgeschlagen: " + err.message, "error", 7000);
    } finally {
      $("#progress").hidden = true;
    }
  });
  $("#btnHelp").addEventListener("click", () => $("#helpDialog").showModal());
  $("#btnCloseHelp").addEventListener("click", () => $("#helpDialog").close());
  $("#helpDialog").addEventListener("click", (e) => {
    if (e.target === $("#helpDialog")) $("#helpDialog").close();
  });

  // Drop auf Viewport
  const viewport = $("#viewport");
  let dragDepth = 0;
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());
  viewport.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    viewport.classList.add("drag-over");
  });
  viewport.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) viewport.classList.remove("drag-over");
  });
  viewport.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragDepth = 0;
    viewport.classList.remove("drag-over");
    const file = Array.from(e.dataTransfer.files || []).find((f) => /\.svg$/i.test(f.name) || f.type.includes("svg"));
    if (file) await loadSvgFile(file);
    else toast("Bitte eine SVG-Datei ablegen.", "warn");
  });

  // Toolbar
  document.querySelectorAll(".view-toolbar [data-action]").forEach((btn) => {
    btn.addEventListener("click", () => handleToolAction(btn.dataset.action));
  });
  document.querySelectorAll(".view-toolbar [data-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (cfg.viewMode === btn.dataset.view) return;
      cfg.viewMode = btn.dataset.view;
      saveConfig();
      applyViewModeChange();
    });
  });

  // Bauteile / Druckteile
  $("#tabParts").addEventListener("click", () => setActiveTab("parts"));
  $("#tabPieces").addEventListener("click", () => setActiveTab("pieces"));
  $("#pieceFilter").addEventListener("change", (e) => {
    pieceFilter = e.target.value;
    renderPieceList();
  });
  $("#btnClearSolo").addEventListener("click", () => clearSolo());
  $("#btnExitSolo").addEventListener("click", () => clearSolo());

  // Mobile Panels
  $("#btnSidebar").addEventListener("click", () => toggleDrawer("sidebar"));
  $("#btnInspector").addEventListener("click", () => toggleDrawer("inspector"));
  $("#backdrop").addEventListener("click", closeDrawers);

  // Tastatur
  window.addEventListener("keydown", (e) => {
    const tag = (e.target?.tagName || "").toLowerCase();
    const typing = tag === "input" || tag === "select" || tag === "textarea";
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "o") {
      e.preventDefault();
      $("#fileSvg").click();
    } else if (!typing && e.key.toLowerCase() === "f") {
      e.preventDefault();
      viewer?.fitView(true);
    } else if (e.key === "Escape") {
      if (selectedPieceKey) clearSolo();
      closeDrawers();
      if ($("#helpDialog").open) $("#helpDialog").close();
    }
  });
}

async function loadSvgFile(file) {
  if (!/\.svg$/i.test(file.name) && !file.type.includes("svg")) {
    toast("Bitte eine SVG-Datei auswählen.", "error");
    return;
  }
  try {
    const text = await file.text();
    if (!text.includes("<svg")) throw new Error("Die Datei enthält kein SVG.");
    loadSource(text, file.name, true);
    toast(`SVG geladen: ${file.name}`, "success");
  } catch (err) {
    toast("SVG konnte nicht gelesen werden: " + err.message, "error", 6000);
  }
}

function loadSource(text, name, fit) {
  source = { text, name, size: text.length };
  analysis = null;
  hiddenParts.clear();
  selectedLabel = null;
  selectedPieceKey = null;
  viewer?.clearSolo();
  updateSoloBanner();
  pendingFit = !!fit;
  lastOverallSize = null;
  updateSourceMeta();
  scheduleRebuild(!!fit, true);
}

function scheduleRebuild(fit = false, immediate = false) {
  pendingFit = pendingFit || !!fit;
  if (rebuildTimer) clearTimeout(rebuildTimer);
  if (immediate) {
    rebuild();
  } else {
    rebuildTimer = setTimeout(() => rebuild(), 320);
  }
}

async function rebuild() {
  if (!source.text) return;
  const seq = ++buildSeq;
  setBusy(true);
  hideError();
  const started = performance.now();
  try {
    await nextFrame();
    const result = analyzeSvg(source.text, cfg);
    if (seq !== buildSeq) return;
    analysis = result;
    updateSourceMeta();

    const built = await buildAll(result.parts, cfg, (p) => {
      if (seq !== buildSeq) return;
      showProgress(p.message || "Berechne…");
    });
    if (seq !== buildSeq) return;
    const oldModel = model;
    model = built;

    if (viewer) {
      viewer.setModel(model, cfg, { fit: false });
      model.parts.forEach((part, i) => viewer.setPartVisible(i, !hiddenParts.has(part.label)));
    }
    if (oldModel) viewer?.disposeModelGeometry(oldModel);

    lastBuildMs = performance.now() - started;
    restorePieceSelection();
    setActiveTab(activeTab);
    renderPartList();
    renderPieceList();
    renderSummary();
    updateHud();
    updateSoloBanner();
    updateToolbarState();

    const overall = overallSize();
    const sizeRatio = lastOverallSize && overall.max > 0 ? overall.max / lastOverallSize : 1;
    const shouldFit = pendingFit || !lastOverallSize || sizeRatio > 1.35 || sizeRatio < 0.74;
    lastOverallSize = overall.max;
    pendingFit = false;
    if (shouldFit && viewer) viewer.fitView(true);

    const elapsed = (lastBuildMs / 1000).toFixed(lastBuildMs > 5000 ? 0 : 1).replace(".", ",");
    setStatus(
      `${model.stats.parts} Bauteile · ${model.stats.pieces} Einzelteile · ${formatInt(model.stats.triangles)} Dreiecke · ${elapsed} s`,
      `Offline · Three.js · ${formatInt(model.stats.triangles)} Faces`
    );
    $("#emptyState").hidden = model.parts.length > 0;
    $("#btnExportZip").disabled = !model.parts.length;
    setBusy(false);
    if (viewerError) showError(viewerError);
    if (result.warnings.length) {
      toast(result.warnings[0], "warn", 5000);
    }
  } catch (err) {
    if (seq !== buildSeq) return;
    console.error(err);
    setBusy(false);
    setStatus("Fehler bei der Berechnung", "Offline");
    showError(err.message || String(err));
    toast("Fehler: " + (err.message || err), "error", 7000);
    $("#emptyState").hidden = !!model;
  }
}

function exportMeta() {
  return {
    sourceName: source.name,
    scale: analysis?.scale,
    referenceHeight: analysis?.referenceHeight,
  };
}

// --- Darstellung ---------------------------------------------------------

function updateSourceMeta() {
  const kb = Math.max(1, Math.round(source.size / 1024));
  let html = `<b>${escapeHtml(source.name)}</b><br>${kb} KB`;
  if (analysis) {
    const b = analysis.bounds;
    html += ` · ${analysis.elementCount} Elemente<br>`;
    html += `Modell ${formatMm(b.width)} × ${formatMm(b.height)}`;
  }
  $("#sourceMeta").innerHTML = html;
}

function updateHud() {
  const hud = $("#viewHud");
  if (!model || !model.parts.length) {
    hud.innerHTML = "";
    return;
  }
  const o = overallSize();
  const chips = [
    `<span class="hud-chip">B ${formatDim(o.width)} × H ${formatDim(o.height)} × T ${formatDim(o.depth)}</span>`,
    `<span class="hud-chip">${model.parts.length} Bauteile · ${model.stats.pieces} Teile</span>`,
  ];
  if (selectedPieceKey) {
    const info = pieceInfoByKey(selectedPieceKey);
    if (info) chips.push(`<span class="hud-chip">Druckteil: ${escapeHtml(info.part.label)} · ${escapeHtml(info.piece.name)}</span>`);
  } else if (selectedLabel) {
    const idx = model.parts.findIndex((p) => p.label === selectedLabel);
    if (idx >= 0) chips.push(`<span class="hud-chip">Auswahl: ${escapeHtml(model.parts[idx].label)}</span>`);
  }
  hud.innerHTML = chips.join("");
}

function overallSize() {
  if (!model || !model.parts.length) return { width: 0, depth: 0, height: 0, max: 0 };
  let minX = Infinity, minY = Infinity, minZ = 0, maxX = -Infinity, maxY = -Infinity, maxZ = 0;
  for (const part of model.parts) {
    const g = part.geometryBounds;
    minX = Math.min(minX, g.minX);
    minY = Math.min(minY, g.minY);
    minZ = Math.min(minZ, g.minZ);
    maxX = Math.max(maxX, g.maxX);
    maxY = Math.max(maxY, g.maxY);
    maxZ = Math.max(maxZ, g.maxZ);
  }
  return {
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
    depth: Math.max(0, maxZ - minZ),
    max: Math.max(maxX - minX, maxY - minY, maxZ - minZ),
  };
}

function renderPartList() {
  const host = $("#partList");
  updateCountPill();
  if (!model || !model.parts.length) {
    host.innerHTML = `<div class="part-empty">Noch keine Bauteile.<br>Lade eine SVG-Datei oder ändere die Einstellungen.</div>`;
    return;
  }
  const scrollTop = host.scrollTop;
  host.innerHTML = "";
  model.parts.forEach((part, index) => {
    const hidden = hiddenParts.has(part.label);
    const row = document.createElement("div");
    row.className = "part-row" + (part.label === selectedLabel ? " selected" : "") + (hidden ? " hidden-part" : "");
    row.dataset.index = String(index);
    row.title = "Klicken, um dieses Bauteil zu fokussieren";

    const dot = document.createElement("span");
    dot.className = "part-color";
    dot.style.background = PART_HEX[part.colorIndex % PART_HEX.length];

    const main = document.createElement("div");
    main.className = "part-main";
    const name = document.createElement("div");
    name.className = "part-name";
    name.textContent = part.label;
    const meta = document.createElement("div");
    meta.className = "part-meta";
    const g = part.geometryBounds;
    meta.textContent = `${part.pieces.length} Teile · ${formatMm(g.width)} × ${formatMm(g.height)}`;
    main.appendChild(name);
    main.appendChild(meta);

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.alignItems = "center";
    actions.style.gap = "3px";
    if (part.stats.split) {
      const badge = document.createElement("span");
      badge.className = "part-badge";
      badge.textContent = "geteilt";
      actions.appendChild(badge);
    }
    const eye = document.createElement("button");
    eye.className = "eye-btn";
    eye.title = hidden ? "Bauteil einblenden" : "Bauteil ausblenden";
    eye.innerHTML = iconSvg(hidden ? "eyeOff" : "eye");
    eye.addEventListener("click", (e) => {
      e.stopPropagation();
      if (hiddenParts.has(part.label)) hiddenParts.delete(part.label);
      else hiddenParts.add(part.label);
      viewer?.setPartVisible(index, !hiddenParts.has(part.label));
      renderPartList();
    });
    actions.appendChild(eye);

    row.appendChild(dot);
    row.appendChild(main);
    row.appendChild(actions);
    row.addEventListener("click", () => selectPart(index, true));
    host.appendChild(row);
  });
  host.scrollTop = scrollTop;
}

function selectPart(index, focus) {
  if (!model || !model.parts[index]) return;
  if (cfg.viewMode === "print") {
    cfg.viewMode = "assembly";
    saveConfig();
    syncToolbar();
    viewer?.applyDisplay(cfg);
    setActiveTab("parts");
  }
  clearSolo({ fit: false });
  const label = model.parts[index].label;
  if (hiddenParts.has(label)) {
    hiddenParts.delete(label);
    viewer?.setPartVisible(index, true);
  }
  selectedLabel = selectedLabel === label ? null : label;
  renderPartList();
  updateHud();
  if (selectedLabel && focus && viewer) viewer.fitView(true, index);
  if (selectedLabel && window.innerWidth <= 1050) closeDrawers();
}

// --- Druckteile (einzelne Bauteile) -------------------------------------

function eachPiece(callback) {
  let index = 0;
  for (let pi = 0; pi < (model?.parts.length || 0); pi++) {
    const part = model.parts[pi];
    for (const piece of part.pieces) {
      callback({ part, piece, partIndex: pi, index });
      index++;
    }
  }
}

function pieceInfoByIndex(index) {
  let found = null;
  eachPiece((info) => {
    if (info.index === index) found = info;
  });
  return found;
}

function pieceInfoByKey(key) {
  if (!key) return null;
  let found = null;
  eachPiece((info) => {
    if (`${info.part.label}::${info.piece.name}` === key) found = info;
  });
  return found;
}

function pieceKey(part, piece) {
  return `${part.label}::${piece.name}`;
}

function filteredPieceCount() {
  let count = 0;
  eachPiece((info) => {
    if (pieceFilter === "all" || info.piece.kind === pieceFilter) count++;
  });
  return count;
}

function updateCountPill() {
  const pill = $("#partCount");
  if (!pill) return;
  if (!model) {
    pill.textContent = "0";
    return;
  }
  pill.textContent = String(activeTab === "pieces" ? filteredPieceCount() : model.parts.length);
}

function setActiveTab(tab) {
  activeTab = tab === "pieces" ? "pieces" : "parts";
  const onParts = activeTab === "parts";
  $("#tabParts").classList.toggle("is-active", onParts);
  $("#tabPieces").classList.toggle("is-active", !onParts);
  $("#tabParts").setAttribute("aria-selected", String(onParts));
  $("#tabPieces").setAttribute("aria-selected", String(!onParts));
  $("#partList").hidden = !onParts;
  $("#piecePanel").hidden = onParts;
  if (!onParts) renderPieceList();
  updateCountPill();
}

function renderPieceList() {
  const host = $("#pieceRows");
  if (!host) return;
  updateCountPill();
  if (!model || !model.parts.length) {
    host.innerHTML = `<div class="part-empty">Noch keine Druckteile.</div>`;
    $("#btnClearSolo").hidden = true;
    return;
  }
  const scrollTop = host.scrollTop;
  const groups = new Map();
  eachPiece((info) => {
    if (pieceFilter !== "all" && info.piece.kind !== pieceFilter) return;
    if (!groups.has(info.partIndex)) groups.set(info.partIndex, { part: info.part, rows: [] });
    groups.get(info.partIndex).rows.push(info);
  });
  host.innerHTML = "";
  for (const { part, rows } of groups.values()) {
    const head = document.createElement("div");
    head.className = "piece-group";
    head.textContent = `${part.label} · ${rows.length} ${rows.length === 1 ? "Teil" : "Teile"}`;
    host.appendChild(head);
    for (const info of rows) {
      const piece = info.piece;
      const kind = PIECE_KINDS[piece.kind] || { label: piece.kind, color: "#9aa4b2" };
      const b = piece.geometry.boundingBox || (piece.geometry.computeBoundingBox(), piece.geometry.boundingBox);
      const dims = `${formatNumber(b.max.x - b.min.x, 0)} × ${formatNumber(b.max.y - b.min.y, 0)} × ${formatNumber(b.max.z - b.min.z, 0)} mm`;
      const row = document.createElement("div");
      row.className = "piece-row" + (selectedPieceKey === pieceKey(part, piece) ? " selected" : "");
      row.dataset.pieceIndex = String(info.index);
      row.title = "Einzelteil isolieren und fokussieren";

      const dot = document.createElement("span");
      dot.className = "piece-dot";
      dot.style.background = kind.color;

      const main = document.createElement("div");
      main.className = "piece-main";
      const name = document.createElement("div");
      name.className = "piece-name";
      name.textContent = piece.name;
      const meta = document.createElement("div");
      meta.className = "piece-meta";
      meta.textContent = `${kind.label} · ${dims}`;
      main.appendChild(name);
      main.appendChild(meta);

      row.appendChild(dot);
      row.appendChild(main);
      row.addEventListener("click", () => selectPiece(info.index, true));
      host.appendChild(row);
    }
  }
  host.scrollTop = scrollTop;
  const selected = host.querySelector(".piece-row.selected");
  if (selected) selected.scrollIntoView({ block: "nearest" });
  $("#btnClearSolo").hidden = !selectedPieceKey;
}

function selectPiece(index, focus = true) {
  const info = pieceInfoByIndex(index);
  if (!info) return;
  const key = pieceKey(info.part, info.piece);
  if (selectedPieceKey === key) {
    clearSolo();
    return;
  }
  selectedPieceKey = key;
  selectedLabel = null;
  if (hiddenParts.has(info.part.label)) {
    hiddenParts.delete(info.part.label);
    viewer?.setPartVisible(info.partIndex, true);
  }
  viewer?.setSoloPiece(index);
  setActiveTab("pieces");
  renderPartList();
  renderPieceList();
  updateHud();
  updateSoloBanner();
  if (focus && viewer) viewer.fitView(true, null, index);
  if (window.innerWidth <= 1050) closeDrawers();
}

function clearSolo(options = {}) {
  const fit = options.fit !== false;
  const had = !!selectedPieceKey;
  selectedPieceKey = null;
  viewer?.setSoloPiece(null);
  renderPieceList();
  updateHud();
  updateSoloBanner();
  if (had && fit) viewer?.fitView(true);
}

function restorePieceSelection() {
  if (!selectedPieceKey) return;
  const info = pieceInfoByKey(selectedPieceKey);
  if (!info) {
    selectedPieceKey = null;
    viewer?.setSoloPiece(null);
    return;
  }
  if (hiddenParts.has(info.part.label)) {
    hiddenParts.delete(info.part.label);
    viewer?.setPartVisible(info.partIndex, true);
  }
  viewer?.setSoloPiece(info.index);
  setActiveTab("pieces");
}

function updateSoloBanner() {
  const banner = $("#soloBanner");
  const text = $("#soloText");
  if (!banner || !text) return;
  const info = pieceInfoByKey(selectedPieceKey);
  if (!info) {
    banner.hidden = true;
    const clear = $("#btnClearSolo");
    if (clear) clear.hidden = true;
    return;
  }
  text.textContent = `${info.part.label} · ${info.piece.name}`;
  banner.hidden = false;
  const clear = $("#btnClearSolo");
  if (clear) clear.hidden = false;
}

function renderSummary() {
  const host = $("#summary");
  if (!analysis) {
    host.innerHTML = "";
    return;
  }
  const o = overallSize();
  const warnings = [];
  const addWarn = (w) => {
    if (w && !warnings.includes(w)) warnings.push(w);
  };
  analysis.warnings.forEach(addWarn);
  model?.warnings.forEach(addWarn);
  configWarnings(cfg).forEach(addWarn);
  if (!cfg.splitEnabled && model) {
    for (const p of model.parts) {
      const g = p.geometryBounds;
      if (Math.max(g.width, g.height) > cfg.maxPrintSize) {
        addWarn(`${p.label} ist ${Math.round(g.width)}×${Math.round(g.height)} mm – größer als das Druckmaß (${cfg.maxPrintSize} mm).`);
      }
    }
  }
  model?.parts.forEach((p) => p.warnings.forEach((w) => addWarn(`${p.label}: ${w}`)));
  if (model) {
    for (const p of model.parts) {
      if (p.stats.frames + p.stats.bases + p.stats.ribs + p.stats.pins + (p.stats.rails || 0) === 0) addWarn(`${p.label}: keine Einzelteile erzeugt.`);
    }
  }

  const scaleLine =
    cfg.scaleMode === "reference"
      ? `Referenz: ${analysis.referenceSource} · ${formatNumber(analysis.referenceHeight, 1)} SVG-Einheiten`
      : `Skalierung: ${scaleModeLabel(cfg.scaleMode)}`;
  const elapsed = lastBuildMs ? `${(lastBuildMs / 1000).toFixed(lastBuildMs > 5000 ? 0 : 1).replace(".", ",")} s` : "–";
  const totals = { wall: 0, drains: 0, screws: 0, rails: 0 };
  if (model) {
    for (const p of model.parts) {
      totals.wall += p.stats.wallScrews.length;
      totals.drains += p.stats.drains.length;
      totals.screws += p.stats.frameScrews.length;
      totals.rails += p.stats.rails || 0;
    }
  }

  host.innerHTML = `
    <h3>Gesamtmodell</h3>
    <div class="dim-card">
      <div class="dim-big">${formatDim(o.width)} <small>×</small> ${formatDim(o.height)} <small>×</small> ${formatDim(o.depth)}</div>
      <div class="dim-sub">Breite × Höhe × Tiefe · alle Teile im SVG-Layout</div>
    </div>
    <div class="stat-grid">
      <div class="stat"><span>Bauteile</span><strong>${model?.stats.parts ?? 0}</strong></div>
      <div class="stat"><span>Einzelteile</span><strong>${model?.stats.pieces ?? 0}</strong></div>
      <div class="stat"><span>Dreiecke</span><strong>${formatInt(model?.stats.triangles ?? 0)}</strong></div>
      <div class="stat"><span>Berechnung</span><strong>${elapsed}</strong></div>
    </div>
    <div class="info-block">
      <b>Maßstab:</b> ${formatNumber(analysis.scale, 6)} mm/Einheit<br>
      ${scaleLine}<br>
      <b>SVG:</b> ${formatNumber(analysis.svgBounds.width, 1)} × ${formatNumber(analysis.svgBounds.height, 1)} Einheiten
    </div>
    ${
      model
        ? `<div class="info-block"><b>Fertigung:</b> ${formatInt(totals.wall)} Wandlöcher · ${formatInt(totals.drains)} Entwässerung · ${formatInt(totals.screws)} Rahmenschrauben · ${formatInt(model.stats.ribs)} Laschen · ${formatInt(model.stats.pins)} Stifte${totals.rails ? ` · ${formatInt(totals.rails)} Schienen` : ""}</div>`
        : ""
    }
    ${
      warnings.length
        ? `<h3>Hinweise</h3><div class="warn-list">${warnings
            .slice(0, 6)
            .map((w) => `<div class="warn"><span class="ico">${iconSvg("warning")}</span><span>${escapeHtml(w)}</span></div>`)
            .join("")}${warnings.length > 6 ? `<div class="warn"><span class="ico">${iconSvg("warning")}</span><span>… und ${warnings.length - 6} weitere</span></div>` : ""}</div>`
        : ""
    }
    <div class="legend">
      <span><i style="background:#e9e7e3;border:1px solid #cbd2db"></i>Rahmen</span>
      <span><i style="background:#445064"></i>Baseplatte</span>
      <span><i style="background:#b9d2e8"></i>Oberplatte</span>
      <span><i style="background:#f0a23a"></i>Lasche</span>
      <span><i style="background:#4db3e6"></i>Stift</span>
      <span><i style="background:#7bd389"></i>Führungsschiene</span>
    </div>
  `;
}

function configWarnings(c) {
  const out = [];
  if (c.splitEnabled && c.splitTarget > c.maxPrintSize) {
    out.push(`Zielmaß (${c.splitTarget} mm) ist größer als das max. Druckmaß (${c.maxPrintSize} mm).`);
  }
  if (c.pinsEnabled && c.pinHoleDiameter <= c.pinDiameter) {
    out.push("Stiftbohrung sollte größer als der Stift-Ø sein (Spiel einplanen).");
  }
  if (c.frameScrews && c.frameScrewPilot >= c.frameScrewClearance) {
    out.push("Pilotloch ist nicht kleiner als das Durchgangsloch der Rahmenschraube.");
  }
  if (c.frameScrews && c.frameScrewZ > c.plateThickness) {
    out.push("Rahmenschrauben liegen über der Baseplatte (Z größer als Plattendicke).");
  }
  const railActive = c.ledRailEnabled || c.ledRailSeparateEnabled;
  if (c.ledRailEnabled && c.ledRailSeparateEnabled) {
    out.push("Führungsschiene ist eingebettet und separat aktiv – bitte nur eine Variante wählen.");
  }
  if (c.baseEnabled && railActive && c.frameEnabled && c.plateThickness + c.ledRailHeight >= c.frameHeight) {
    out.push("Führungsschiene ragt über den Rahmen hinaus (Plattendicke + Schienenhöhe ≥ Rahmenhöhe).");
  }
  if (c.baseEnabled && railActive && c.ribsEnabled && c.ribZ0 < c.plateThickness + c.ledRailHeight) {
    out.push("Rahmenlaschen beginnen innerhalb der Führungsschiene (Lasche Z von < Plattendicke + Schienenhöhe).");
  }
  if (c.ledRailSeparateEnabled && c.ledRailWallThickness * 2 >= c.ledRailWidth) {
    out.push("Schienenwände sind zusammen mindestens so breit wie die Schiene – bitte Schienenbreite erhöhen oder Wandstärke verringern.");
  }
  if (c.ledRailSeparateEnabled && c.ledRailFloorThickness >= c.ledRailHeight) {
    out.push("Bodenstärke der Führungsschiene ist mindestens so groß wie die Schienenhöhe – es bleiben keine Wände übrig.");
  }
  if (c.drainEnabled && c.drainZ > 0 && c.drainZ >= c.frameHeight) {
    out.push("Entwässerungsbohrung liegt außerhalb der Rahmenhöhe.");
  }
  if (c.topEnabled && c.topLipHeight > c.frameHeight) {
    out.push("Einsteckwand der Oberplatte ist höher als der Rahmen.");
  }
  if (c.plateOffset < c.wallThickness) {
    out.push("Einzug der Baseplatte ist kleiner als die Wandstärke – Rahmen und Base überlappen sich.");
  }
  if (c.ribsEnabled && c.ribZ1 > c.frameHeight) {
    out.push("Rahmenlaschen ragen über die Rahmenhöhe hinaus.");
  }
  return out;
}

function scaleModeLabel(mode) {
  return (
    { reference: "Referenzbuchstabe", height: "Gesamthöhe", width: "Gesamtbreite", factor: "Faktor" }[mode] || mode
  );
}

function updateToolbarState() {
  syncToolbar();
}

function syncToolbar() {
  const gridBtn = $('[data-action="grid"]');
  const wireBtn = $('[data-action="wire"]');
  if (gridBtn) gridBtn.classList.toggle("is-on", !!cfg.showGrid);
  if (wireBtn) wireBtn.classList.toggle("is-on", !!cfg.wireframe);
  const viewMode = cfg.viewMode === "print" ? "print" : "assembly";
  document.querySelectorAll(".seg[data-view]").forEach((btn) => {
    btn.classList.toggle("is-on", btn.dataset.view === viewMode);
  });
  const viewSelect = $("#cfg-viewMode");
  if (viewSelect) viewSelect.value = viewMode;
  const inputs = { showGrid: cfg.showGrid, wireframe: cfg.wireframe };
  for (const [key, value] of Object.entries(inputs)) {
    const input = $(`#cfg-${key}`);
    if (input) input.checked = !!value;
  }
}

function handleToolAction(action) {
  switch (action) {
    case "fit":
    case "reset":
      viewer?.fitView(true);
      break;
    case "grid":
      cfg.showGrid = !cfg.showGrid;
      saveConfig();
      viewer?.applyDisplay(cfg);
      syncToolbar();
      break;
    case "wire":
      cfg.wireframe = !cfg.wireframe;
      saveConfig();
      viewer?.restyle(cfg);
      syncToolbar();
      break;
    case "screenshot":
      if (!viewer) return;
      try {
        const data = viewer.screenshot();
        const a = document.createElement("a");
        a.href = data;
        a.download = `svg_sign_studio_${dateStamp()}.png`;
        a.click();
        toast("Screenshot gespeichert.", "success");
      } catch (err) {
        toast("Screenshot fehlgeschlagen.", "error");
      }
      break;
    case "fullscreen":
      if (document.fullscreenElement) document.exitFullscreen();
      else $("#viewport").requestFullscreen?.();
      break;
  }
}

function applyViewportBackground() {
  const vp = $("#viewport");
  vp.classList.remove("bg-studio", "bg-light", "bg-dark");
  vp.classList.add(`bg-${cfg.background || "studio"}`);
}

function applyAllViewOnly() {
  applyViewportBackground();
  selectedPieceKey = null;
  viewer?.setSoloPiece(null);
  setActiveTab(cfg.viewMode === "print" ? "pieces" : "parts");
  viewer?.applyDisplay(cfg);
  viewer?.restyle(cfg);
  syncToolbar();
  updateSoloBanner();
  updateHud();
}

// --- Status & Meldungen --------------------------------------------------

function setBusy(value) {
  busy = value;
  if (value) {
    setStatus("Berechne Geometrie…", "Offline");
    if (!progressTimer) {
      progressTimer = setTimeout(() => {
        progressTimer = null;
        const p = $("#progress");
        if (busy) {
          p.hidden = false;
          if (!p.textContent.trim()) $("#progressText").textContent = "Berechne…";
        }
      }, 120);
    }
  } else {
    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    $("#progress").hidden = true;
  }
}

function showProgress(text) {
  const p = $("#progress");
  $("#progressText").textContent = text;
  if (busy) p.hidden = false;
}

function setStatus(left, right) {
  $("#statusLeft").textContent = left;
  if (right != null) $("#statusRight").textContent = right;
}

function showError(message) {
  $("#errorText").textContent = message;
  $("#errorCard").hidden = false;
}

function hideError() {
  $("#errorCard").hidden = true;
}

function toast(message, type = "info", ms = 4200) {
  const host = $("#toasts");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  host.appendChild(el);
  while (host.children.length > 3) host.removeChild(host.firstElementChild);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(4px)";
    el.style.transition = "opacity .2s, transform .2s";
    setTimeout(() => el.remove(), 220);
  }, ms);
}

// --- Hilfsfunktionen -----------------------------------------------------

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function formatMm(v) {
  if (!Number.isFinite(v)) return "–";
  if (v >= 1000) return `${(v / 1000).toFixed(2).replace(".", ",")} m`;
  return `${v.toFixed(1).replace(".", ",")} mm`;
}

function formatDim(v) {
  if (!Number.isFinite(v)) return "–";
  return `${Math.round(v).toLocaleString("de-DE")} mm`;
}

function formatNumber(v, digits = 2) {
  if (!Number.isFinite(v)) return "–";
  return v.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatInt(v) {
  return Math.round(v || 0).toLocaleString("de-DE");
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function dateStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
}

function toggleDrawer(which) {
  const sidebar = $("#sidebar");
  const inspector = $("#inspector");
  const backdrop = $("#backdrop");
  if (which === "sidebar") {
    inspector.classList.remove("open");
    sidebar.classList.toggle("open");
  } else {
    sidebar.classList.remove("open");
    inspector.classList.toggle("open");
  }
  backdrop.classList.toggle("show", sidebar.classList.contains("open") || inspector.classList.contains("open"));
}

function closeDrawers() {
  $("#sidebar").classList.remove("open");
  $("#inspector").classList.remove("open");
  $("#backdrop").classList.remove("show");
}

// --- Einstellungen laden/speichern --------------------------------------

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefaults();
    return sanitizeConfig(JSON.parse(raw));
  } catch {
    return cloneDefaults();
  }
}

function saveConfig() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    /* Speicher voll oder deaktiviert */
  }
}

function sanitizeConfig(data) {
  const out = cloneDefaults();
  if (!data || typeof data !== "object") return out;
  for (const [key, def] of Object.entries(DEFAULTS)) {
    if (!(key in data)) continue;
    const v = data[key];
    const field = fieldByKey.get(key);
    if (field?.options) {
      const opt = field.options.find((o) => String(o[0]) === String(v));
      if (opt) out[key] = typeof def === "number" ? Number(opt[0]) : opt[0];
      continue;
    }
    if (typeof def === "number") {
      const n = Number(v);
      if (Number.isFinite(n)) {
        const min = field?.min ?? -Infinity;
        const max = field?.max ?? Infinity;
        out[key] = Math.min(max, Math.max(min, n));
      }
    } else if (typeof def === "boolean") {
      if (typeof v === "boolean") out[key] = v;
    } else if (typeof def === "string") {
      if (typeof v === "string") out[key] = v;
    }
  }
  return out;
}

async function loadConfigFile(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const payload = data.settings || data;
    cfg = sanitizeConfig(payload);
    saveConfig();
    refreshConfigUI();
    applyAllViewOnly();
    scheduleRebuild(true);
    toast("Konfiguration geladen.", "success");
  } catch (err) {
    toast("Konfiguration konnte nicht geladen werden: " + err.message, "error", 6000);
  }
}

// --- Icons ---------------------------------------------------------------

const ICONS = {
  upload: '<path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5"/><path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15"/>',
  download: '<path d="M12 4v12m0 0 4.5-4.5M12 16l-4.5-4.5"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  camera: '<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H7l1.2-2h7.6L17 7h1.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-9Z"/><circle cx="12" cy="13" r="3.6"/>',
  grid: '<path d="M4 4h16v16H4zM4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16"/>',
  wire: '<path d="M12 3 21 8v8l-9 5-9-5V8l9-5Z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  image: '<path d="M4 5h16v14H4z"/><circle cx="9" cy="9.5" r="1.4"/><path d="m5 17 4.5-4.5 3 3 2.5-2.5L20 17"/>',
  fullscreen: '<path d="M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.6 2.6 0 0 1 5 .8c0 1.8-2.5 2-2.5 3.7"/><circle cx="12" cy="17.2" r=".7" fill="currentColor" stroke="none"/>',
  reset: '<path d="M4 5v5h5"/><path d="M5.2 13a7 7 0 1 0 1.6-7.2L4 10"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v6h7V4M8 20v-6h8v6"/>',
  folder: '<path d="M4 6h6l2 2h8v11H4z"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/>',
  eyeOff: '<path d="M4 4l16 16"/><path d="M9.9 6.2A10.5 10.5 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3.4 3.9M6.3 7.6A16.6 16.6 0 0 0 2.5 12S6 18 12 18c1 0 2-.2 2.9-.5"/>',
  warning: '<path d="M12 4 21 20H3L12 4Z"/><path d="M12 9v5"/><circle cx="12" cy="17" r=".8" fill="currentColor" stroke="none"/>',
  cube: '<path d="M12 3 21 8v8l-9 5-9-5V8l9-5Z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
};

function iconSvg(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ""}</svg>`;
}

function injectIcons() {
  document.querySelectorAll("[data-ico]").forEach((el) => {
    el.innerHTML = iconSvg(el.dataset.ico);
  });
  $("#btnCloseHelp").textContent = "×";
}

boot();
