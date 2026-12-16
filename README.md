# Leuchtreklame: SVG → 3D

**Live-Demo:** https://metinkale38.github.io/svg-print/

Dieses Repository enthält zwei Wege, aus einer SVG-Datei eine
Leuchtreklame als 3D-Modell zu erzeugen:

- **`svg_to_sign_3d.py`** – Python-Pipeline mit Shapely/Trimesh. Erzeugt
  Einzelteile als OBJ und Oberplatten-Silhouetten als EPS.
- **`web/`** – vollständig offline arbeitendes Webtool mit 3D-Vorschau,
  allen Fertigungseinstellungen, automatischer Druckteilung und ZIP-Export.
  Einfach `web/index.html` im Browser öffnen – keine Installation, kein
  Server, keine Netzwerkanfrage. Alternativ läuft die App über GitHub Pages:
  https://metinkale38.github.io/svg-print/

Die Web-App verwendet dieselben Standardmaße wie das Python-Skript
(Referenzhöhe 125,163 mm, Wandstärke 1,2 mm, Rahmenhöhe 80 mm,
Baseplatte 10 mm, Oberplatte 1 mm + 4 mm Einsteckwand). Eine optionale
Führungsschiene für LED-/Neonstreifen ist 6 mm breit + 7 mm hoch und
standardmäßig aus; sie kann in die Baseplatte eingebettet oder als
separates U-Profil (dünner Boden, zwei Seitenwände) zum Einkleben erzeugt
werden, das nach innen von der Kontur versetzt ist.

Dokumentation: [`web/README.md`](web/README.md)
