// Zentrale Konfiguration. Alle Werte in Millimetern bzw. in SVG-Einheiten,
// sofern nicht anders angegeben.

export const DEFAULTS = {
  // --- SVG / Gruppierung -------------------------------------------------
  groupMode: "all", // all | color | element
  curveQuality: 48, // Segmente pro Kubik/Quadrant (24 = grob, 64 = fein)

  // --- Maßstab -----------------------------------------------------------
  scaleMode: "reference", // reference | height | width | factor
  referenceHeight: 125.163,
  targetHeight: 300,
  targetWidth: 300,
  scaleFactor: 0.34,

  // --- Rahmen ------------------------------------------------------------
  frameEnabled: true,
  wallThickness: 1.2,
  frameHeight: 80,
  drainEnabled: true,
  drainDiameter: 3,
  drainZ: 0, // 0 = automatisch (halbe Rahmenhöhe)
  frameScrews: true,
  frameScrewClearance: 3.2,
  frameScrewPilot: 2.5,
  frameScrewZ: 5,
  frameScrewEngage: 6,

  // --- Baseplatte --------------------------------------------------------
  baseEnabled: true,
  plateThickness: 10,
  plateOffset: 1.4,
  ledRailEnabled: false,
  ledRailSeparateEnabled: false,
  ledRailWidth: 6,
  ledRailHeight: 7,
  ledRailInset: 3,
  ledRailFloorThickness: 1,
  ledRailWallThickness: 1.2,
  cableEnabled: true,
  cableDiameter: 5,
  cableFromTop: 10,
  wallScrews: true,
  wallScrewDiameter: 3,
  wallScrewCount: 0, // 0 = automatisch (2/4/6)

  // --- Oberplatte --------------------------------------------------------
  topEnabled: true,
  topThickness: 1,
  topOversize: 0,
  topTransparent: false,
  topLipHeight: 4,
  topLipThickness: 1.2,

  // --- Druck / Teilung ---------------------------------------------------
  splitEnabled: true,
  maxPrintSize: 250,
  splitTarget: 240,
  splitGap: 0.3,
  pinsEnabled: true,
  pinDiameter: 5,
  pinHoleDiameter: 5.2,
  pinLength: 9,
  ribsEnabled: true,
  ribThickness: 4,
  ribRadius: 14,
  ribZ0: 15,
  ribZ1: 55,
  ribScrewOffset: 8,
  ribScrewZ: 40,
  ribInnerOffset: 1.3,

  // --- Qualität / Bohrungen ---------------------------------------------
  csgHoles: true,

  // --- Darstellung -------------------------------------------------------
  explode: 0,
  showFrame: true,
  showBase: true,
  showTop: true,
  showRibs: true,
  showPins: true,
  showRail: true,
  wireframe: false,
  showGrid: true,
  showAxes: false,
  colorMode: "type", // type | part
  viewMode: "assembly", // assembly | print
  background: "studio", // studio | light | dark

  // --- Export ------------------------------------------------------------
  exportLayout: "local", // local | global
};

export const SCHEMA = [
  {
    id: "svg",
    title: "SVG & Gruppierung",
    open: true,
    fields: [
      {
        key: "groupMode",
        label: "Teile ermitteln aus",
        type: "select",
        options: [
          ["all", "Silhouette (alle Flächen vereinen)"],
          ["color", "Farbgruppen (getrennt nach Füllfarbe)"],
          ["element", "Einzelne SVG-Elemente"],
        ],
        help: "Zusammenhängende Flächen werden automatisch zu einem Bauteil. Bei „Farbgruppen“ werden unterschiedliche Füllfarben getrennt.",
      },
      {
        key: "curveQuality",
        label: "Kurvengenauigkeit",
        type: "select",
        options: [
          [24, "Grob (schnell)"],
          [48, "Standard"],
          [64, "Fein (langsam)"],
        ],
      },
    ],
  },
  {
    id: "scale",
    title: "Maßstab",
    open: true,
    fields: [
      {
        key: "scaleMode",
        label: "Skalierung",
        type: "select",
        options: [
          ["reference", "Referenzbuchstabe (wie Python-Skript)"],
          ["height", "Gesamthöhe"],
          ["width", "Gesamtbreite"],
          ["factor", "Faktor (mm pro SVG-Einheit)"],
        ],
        help: "Beim Referenzbuchstaben wird ein schmaler, hoher Buchstabe (z. B. „I“) auf die Referenzhöhe skaliert – wie im Original-Skript.",
      },
      { key: "referenceHeight", label: "Referenzhöhe", type: "number", min: 1, step: 1, unit: "mm", visibleIf: (c) => c.scaleMode === "reference" },
      { key: "targetHeight", label: "Gesamthöhe", type: "number", min: 1, step: 1, unit: "mm", visibleIf: (c) => c.scaleMode === "height" },
      { key: "targetWidth", label: "Gesamtbreite", type: "number", min: 1, step: 1, unit: "mm", visibleIf: (c) => c.scaleMode === "width" },
      { key: "scaleFactor", label: "Faktor", type: "number", min: 0.0001, step: 0.01, unit: "mm/Einh.", visibleIf: (c) => c.scaleMode === "factor" },
    ],
  },
  {
    id: "frame",
    title: "Rahmen / Gehäuse",
    open: true,
    fields: [
      { key: "frameEnabled", label: "Rahmen erzeugen", type: "checkbox" },
      { key: "wallThickness", label: "Wandstärke", type: "number", min: 0.4, max: 10, step: 0.1, unit: "mm" },
      { key: "frameHeight", label: "Rahmenhöhe", type: "number", min: 5, max: 500, step: 1, unit: "mm" },
      { key: "drainEnabled", label: "Entwässerungslöcher", type: "checkbox" },
      { key: "drainDiameter", label: "Entwässerungs-Ø", type: "number", min: 0.5, max: 12, step: 0.1, unit: "mm" },
      { key: "drainZ", label: "Entwässerung Z", type: "number", min: 0, max: 500, step: 1, unit: "mm", help: "0 = automatisch auf halber Rahmenhöhe." },
      { key: "frameScrews", label: "Rahmenschrauben", type: "checkbox" },
      { key: "frameScrewClearance", label: "Durchgangsloch", type: "number", min: 0.5, max: 12, step: 0.1, unit: "mm" },
      { key: "frameScrewPilot", label: "Pilotloch in Base", type: "number", min: 0.5, max: 12, step: 0.1, unit: "mm" },
      { key: "frameScrewZ", label: "Schrauben Z", type: "number", min: 0, max: 500, step: 0.5, unit: "mm" },
      { key: "frameScrewEngage", label: "Einschraubtiefe", type: "number", min: 1, max: 40, step: 0.5, unit: "mm" },
    ],
  },
  {
    id: "base",
    title: "Baseplatte",
    open: true,
    fields: [
      { key: "baseEnabled", label: "Baseplatte erzeugen", type: "checkbox" },
      { key: "plateThickness", label: "Dicke", type: "number", min: 1, max: 50, step: 0.5, unit: "mm" },
      { key: "plateOffset", label: "Einzug zum Rahmen", type: "number", min: 0, max: 10, step: 0.1, unit: "mm" },
      {
        key: "ledRailEnabled",
        label: "Führungsschiene in Baseplatte einbetten",
        type: "checkbox",
        help: "Umlaufende Erhöhung am Rand der Baseplatte für LED- oder Neonstreifen. Die Gesamtdicke der Baseplatte wächst um die Schienenhöhe. Standard: aus.",
      },
      {
        key: "ledRailSeparateEnabled",
        label: "Separate Führungsschiene zum Einkleben",
        type: "checkbox",
        help: "Erzeugt die umlaufende Schiene als separates Druckteil zum Einkleben: dünner Boden mit je einer Wand außen und innen (U-Profil), nach innen von der Kontur versetzt. Standard: aus.",
      },
      {
        key: "ledRailWidth",
        label: "Schienenbreite",
        type: "number",
        min: 0.5,
        max: 40,
        step: 0.5,
        unit: "mm",
        visibleIf: (c) => c.baseEnabled && (c.ledRailEnabled || c.ledRailSeparateEnabled),
      },
      {
        key: "ledRailHeight",
        label: "Schienenhöhe",
        type: "number",
        min: 0.5,
        max: 50,
        step: 0.5,
        unit: "mm",
        visibleIf: (c) => c.baseEnabled && (c.ledRailEnabled || c.ledRailSeparateEnabled),
      },
      {
        key: "ledRailInset",
        label: "Abstand zur Kontur",
        type: "number",
        min: 0,
        max: 50,
        step: 0.5,
        unit: "mm",
        help: "Wie weit die separate Schiene vom Rand der Baseplatte nach innen versetzt wird.",
        visibleIf: (c) => c.baseEnabled && c.ledRailSeparateEnabled,
      },
      {
        key: "ledRailFloorThickness",
        label: "Bodenstärke der Schiene",
        type: "number",
        min: 0.2,
        max: 20,
        step: 0.1,
        unit: "mm",
        visibleIf: (c) => c.baseEnabled && c.ledRailSeparateEnabled,
      },
      {
        key: "ledRailWallThickness",
        label: "Seitenwandstärke der Schiene",
        type: "number",
        min: 0.2,
        max: 20,
        step: 0.1,
        unit: "mm",
        visibleIf: (c) => c.baseEnabled && c.ledRailSeparateEnabled,
      },
      { key: "cableEnabled", label: "Kabeldurchführung", type: "checkbox" },
      { key: "cableDiameter", label: "Kabel-Ø", type: "number", min: 0.5, max: 40, step: 0.1, unit: "mm" },
      { key: "cableFromTop", label: "Kabelabstand von oben", type: "number", min: 1, max: 200, step: 0.5, unit: "mm" },
      { key: "wallScrews", label: "Wandbefestigungslöcher", type: "checkbox" },
      { key: "wallScrewDiameter", label: "Wandloch-Ø", type: "number", min: 0.5, max: 20, step: 0.1, unit: "mm" },
      {
        key: "wallScrewCount",
        label: "Anzahl Wandlöcher",
        type: "select",
        options: [
          [0, "Automatisch (2/4/6 nach Breite)"],
          [2, "2 Löcher"],
          [4, "4 Löcher"],
          [6, "6 Löcher"],
        ],
      },
    ],
  },
  {
    id: "top",
    title: "Oberplatte",
    open: false,
    fields: [
      { key: "topEnabled", label: "Oberplatte erzeugen", type: "checkbox" },
      { key: "topThickness", label: "Plattendicke", type: "number", min: 0.2, max: 20, step: 0.1, unit: "mm" },
      { key: "topOversize", label: "Überstand", type: "number", min: 0, max: 20, step: 0.1, unit: "mm" },
      {
        key: "topTransparent",
        label: "Oberplatte transparent",
        type: "checkbox",
        help: "Aus: geschlossene, blickdichte Ansicht. An: Blick in den Rahmen (oder einfach „Oberplatte“ in der Darstellung ausblenden).",
      },
      { key: "topLipHeight", label: "Einsteckwand Höhe", type: "number", min: 0, max: 50, step: 0.5, unit: "mm" },
      { key: "topLipThickness", label: "Einsteckwand Stärke", type: "number", min: 0.2, max: 10, step: 0.1, unit: "mm" },
    ],
  },
  {
    id: "split",
    title: "Druckteilung & Verbinder",
    open: false,
    fields: [
      { key: "splitEnabled", label: "Automatisch auf Druckgröße teilen", type: "checkbox" },
      { key: "maxPrintSize", label: "Max. Druckmaß", type: "number", min: 30, max: 2000, step: 5, unit: "mm" },
      { key: "splitTarget", label: "Zielmaß pro Teil", type: "number", min: 20, max: 2000, step: 5, unit: "mm", help: "Etwas kleiner als das maximale Druckmaß." },
      { key: "splitGap", label: "Schnittfuge", type: "number", min: 0, max: 5, step: 0.05, unit: "mm" },
      { key: "pinsEnabled", label: "Verbindungsstifte", type: "checkbox" },
      { key: "pinDiameter", label: "Stift-Ø", type: "number", min: 1, max: 20, step: 0.1, unit: "mm" },
      { key: "pinHoleDiameter", label: "Stiftbohrung-Ø", type: "number", min: 1, max: 20, step: 0.1, unit: "mm" },
      { key: "pinLength", label: "Stiftlänge", type: "number", min: 2, max: 50, step: 0.5, unit: "mm" },
      { key: "ribsEnabled", label: "Rahmenlaschen an Stößen", type: "checkbox" },
      { key: "ribThickness", label: "Laschenstärke", type: "number", min: 1, max: 20, step: 0.5, unit: "mm" },
      { key: "ribRadius", label: "Laschenradius", type: "number", min: 3, max: 100, step: 1, unit: "mm" },
      { key: "ribZ0", label: "Lasche Z von", type: "number", min: 0, max: 500, step: 1, unit: "mm" },
      { key: "ribZ1", label: "Lasche Z bis", type: "number", min: 0, max: 500, step: 1, unit: "mm" },
      { key: "ribScrewOffset", label: "Laschenschrauben-Abstand", type: "number", min: 1, max: 40, step: 0.5, unit: "mm" },
      { key: "ribScrewZ", label: "Laschenschrauben Z", type: "number", min: 0, max: 500, step: 1, unit: "mm" },
    ],
  },
  {
    id: "quality",
    title: "Qualität",
    open: false,
    fields: [
      {
        key: "csgHoles",
        label: "Echte horizontale Bohrungen (CSG)",
        type: "checkbox",
        help: "Entwässerung, Rahmenschrauben und Stiftbohrungen werden als echte 3D-Bohrungen ausgeschnitten. Ausschalten beschleunigt die Vorschau bei sehr komplexen SVGs.",
      },
    ],
  },
  {
    id: "view",
    title: "Darstellung",
    open: true,
    fields: [
      { key: "showFrame", label: "Rahmen", type: "checkbox" },
      { key: "showBase", label: "Baseplatte", type: "checkbox" },
      { key: "showTop", label: "Oberplatte", type: "checkbox" },
      { key: "showRibs", label: "Laschen", type: "checkbox" },
      { key: "showPins", label: "Stifte", type: "checkbox" },
      { key: "showRail", label: "Führungsschiene", type: "checkbox" },
      { key: "explode", label: "Explosionsansicht", type: "range", min: 0, max: 100, step: 1, unit: "%" },
      { key: "wireframe", label: "Drahtgitter", type: "checkbox" },
      { key: "showGrid", label: "Raster", type: "checkbox" },
      { key: "showAxes", label: "Achsen", type: "checkbox" },
      {
        key: "viewMode",
        label: "Ansicht",
        type: "select",
        options: [
          ["assembly", "Montage (Gesamtsignet)"],
          ["print", "Druckbett (alle Teile flach)"],
        ],
        help: "„Druckbett“ legt alle Einzelteile flach und getrennt auf ein Raster – ideal zum Prüfen der Druckteile.",
      },
      {
        key: "colorMode",
        label: "Farbgebung",
        type: "select",
        options: [
          ["type", "Nach Bauteiltyp"],
          ["part", "Nach Bauteil"],
        ],
      },
      {
        key: "background",
        label: "Hintergrund",
        type: "select",
        options: [
          ["studio", "Studio"],
          ["light", "Hell"],
          ["dark", "Dunkel"],
        ],
      },
    ],
  },
  {
    id: "export",
    title: "Export",
    open: false,
    fields: [
      {
        key: "exportLayout",
        label: "OBJ-Koordinaten",
        type: "select",
        options: [
          ["local", "Jedes Teil lokal zentriert (wie Skript)"],
          ["global", "Globales SVG-Layout"],
        ],
      },
    ],
  },
];

export function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULTS));
}
