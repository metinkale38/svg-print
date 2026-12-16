# SVG Sign Studio – offline SVG → 3D-Leuchtreklame

![3D-Vorschau Montage](docs/preview.png)

![Druckbett-Ansicht aller Einzelteile](docs/preview-print.png)

Ein vollständig offline arbeitendes Webtool, das gefüllte SVG-Flächen in
3D-Bauteile einer Leuchtreklame umwandelt – mit denselben Standardmaßen wie
`../svg_to_sign_3d.py` (Referenzhöhe 125,163 mm).

**Live-Demo:** https://metinkale38.github.io/svg-print/

**Einfach `index.html` doppelklicken.** Es gibt keinen Server, keinen Build-
Schritt und keine Netzwerkanfrage. Three.js, Clipper, Earcut und die
ZIP-Erzeugung sind in `app.js` gebündelt.

## Funktionen

- **SVG-Parser:** Pfade (inkl. Bézier, kompakter Arc-Flags), Rechtecke,
  Kreise, Ellipsen, Polygone, Transformationen, `use`/`symbol`, CSS-Füllfarben,
  `fill-rule` (nonzero/evenodd) und verschachtelte Gruppen.
- **Bauteil-Erkennung:** zusammenhängende Flächen werden automatisch zu
  Buchstaben/Logos; wahlweise Silhouette, Farbgruppen oder einzelne Elemente.
- **Maßstab:** Referenzbuchstabe (wie Python-Skript), Gesamthöhe, Gesamtbreite
  oder freier Faktor.
- **Rahmen:** Wandstärke, Höhe, Entwässerungsbohrungen (immer am tiefsten
  Punkt der Unterkante), Rahmenschrauben.
- **Baseplatte:** Dicke, Einzug, Kabeldurchführung, Wandbefestigungslöcher,
  optionale umlaufende Führungsschiene für LED-/Neonstreifen (Breite/Höhe
  konfigurierbar, Standard 6 × 7 mm, standardmäßig aus). Wahlweise in die
  Baseplatte eingebettet (die Plattendicke wächst um die Schienenhöhe) oder
  als separates U-Profil zum Einkleben entlang der Mittellinie des
  Buchstabens/Logos (dünner Boden, zwei Seitenwände, ohne Bohrungen,
  konfigurierbare Boden-/Wandstärke; z. B. beim I eine gerade Schiene,
  beim O ein mittiger Kreis).
- **Oberplatte:** Dicke, Überstand, Einsteckwand (Höhe/Stärke), optional
  transparente Darstellung (Standard: geschlossen).
- **Druckteilung:** automatische Teilung von Rahmen und Baseplatte auf das
  maximale Druckmaß, Schnittfuge, Verbindungsstifte, Rahmenlaschen mit
  Schrauben.
- **3D-Vorschau:** Orbit-Kamera, fokussierbare Bauteile, Explosionsansicht,
  Drahtgitter, Raster, Achsen, Farbgebung nach Bauteiltyp/-stück, Screenshot.
- **Druckteile-Ansicht:** Reiter „Druckteile“ mit jedem einzelnen Druckstück,
  Filter nach Bauteiltyp, Einzelteil-Isolation per Klick und eine
  Druckbett-Ansicht, die alle Teile flach auf einem Raster auslegt.
- **Export:** ZIP mit OBJ (mm), EPS-Silhouetten, `konfiguration.json`,
  Stückliste (`teile_uebersicht.csv`), README und Gesamt-OBJ. Zusätzlich
  Einzel-Export für OBJ/EPS/JSON. `Alle_Teile.obj` ist immer das
  montierte Gesamtmodell im globalen SVG-Layout.
- **Konfiguration:** automatisch im Browser gespeichert; als JSON
  speicherbar und wieder ladbar.

## Bedienung

1. SVG über **SVG laden**, per Drag & Drop in die Vorschau oder über das
   Beispiel laden.
2. Maßstab und Fertigungsmaße in der linken Leiste einstellen.
3. In der rechten Liste ein Bauteil anklicken, um es zu fokussieren; das
   Auge-Symbol blendet es aus. Im Reiter **Druckteile** kannst du jedes
   einzelne Druckstück isolieren und prüfen. Die Ansichtsleiste oben rechts
   schaltet zwischen **Montage** und **Druckbett** (flaches Raster) um.
4. **ZIP exportieren** erzeugt alle Dateien auf einmal.

Tastatur: `Strg/Cmd+O` = SVG öffnen, `F` = einpassen, `Esc` = Dialoge schließen.

## Koordinaten & Export

- Einheiten: **Millimeter**.
- Modellkoordinaten wie im Python-Skript: **X/Y = Zeichenebene, Z = Bautiefe**
  (Rahmenhöhe). Die Vorschau stellt das Modell aufrecht dar.
- Die Oberplatte liegt montiert oben (Z = Rahmenhöhe) und wird im lokalen
  Export druckfertig gedreht (Platte unten, Einsteckwand oben).
- „Lokales Layout“ zentriert jedes Teil einzeln (wie das Python-Skript);
  „Globales Layout“ behält das SVG-Layout für die Montageübersicht.
- EPS: 1 EPS-Einheit = 1 mm (wie im Python-Skript).

## Standardwerte (wie `svg_to_sign_3d.py`)

| Parameter | Standard |
|---|---|
| Referenzhöhe „I“ | 125,163 mm |
| Wandstärke / Rahmenhöhe | 1,2 mm / 80 mm |
| Baseplatte / Einzug | 10 mm / 1,4 mm |
| Führungsschiene (LED/Neon) | 6 mm breit / 7 mm hoch, standardmäßig aus (eingebettet oder separat) |
| Kabel / Abstand von oben | 5 mm / 10 mm |
| Rahmenschrauben | 3,2 mm Durchgang / 2,5 mm Pilot, Z = 5 mm |
| Oberplatte / Einsteckwand | 1 mm / 4 mm hoch, 1,2 mm stark |
| max. Druckmaß / Zielmaß | 250 mm / 240 mm |
| Stifte / Bohrung | 5 mm / 5,2 mm, 9 mm lang |
| Rahmenlaschen | 4 mm dick, Z = 15…55 mm |

## Grenzen

- Nur **gefüllte** Flächen werden extrudiert. Strokes, Text-Elemente, Bilder,
  Clip-Pfade, Masken und Muster werden nicht in Geometrie umgewandelt.
  Text bitte vorher im SVG in Pfade umwandeln.
- Komplexe CSS-Selektoren (Nachfahren, Attribute, Media Queries) werden nicht
  ausgewertet; einfache Klassen-, ID- und Tag-Regeln sowie `style=` schon.
- Die Oberplatte wird – wie im Original-Skript – **nicht** automatisch
  geteilt; bei Überschreitung erscheint ein Hinweis.
- Die Vorschau ist eine Konstruktionshilfe. Wandstärken, Bohrungen und
  Drucktoleranzen vor der Fertigung prüfen.

## Entwicklung

```bash
cd web
npm install
npm run build      # erzeugt app.js (offline-Bundle)
npm test           # Parser-, Geometrie- und Exporttests (Node)
npm run test:browser  # optionaler Browser-Test (Chromium/Playwright)
```

Struktur:

```
web/
  index.html        UI
  styles.css        Layout/Design
  app.js            gebündeltes Offline-Bundle (Three.js + Clipper + Earcut + fflate)
  src/
    main.js         UI-Logik, Zustand, Build-Orchestrierung
    svg.js          SVG-Parser, Gruppierung, Maßstab
    clipper.js      Polygon-Booleans/Offsets (Clipper)
    geom.js         Extrusion, CSG-Bohrungen, OBJ/EPS
    builder.js      Rahmen/Base/Oberplatte, Teilung, Stifte, Laschen
    exporters.js    ZIP/OBJ/EPS/JSON
    viewer.js       Three.js-Vorschau
    defaults.js     alle Einstellungen und UI-Schema
  test/             Node- und Browser-Tests
  examples/         Beispiel-SVG
```

## Drittanbieter

Die verwendeten Bibliotheken und Lizenzen stehen in `THIRD_PARTY_LICENSES.txt`.
