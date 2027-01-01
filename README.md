# TGA-Schema-Explorer

Browserbasiertes Text-to-Diagram- und Auswertungswerkzeug für attributierte Gebäudestrukturen (Elektro, GMA, Gebäudeautomation, Brandschutz/Sicherheit).

Aktueller Stand: **Meilenstein 3 + Bearbeitungs-Workbench (Phase 1+2) + Schema-Standards** (Schema v2). Aufbauend auf Meilenstein 2.5 (getrennte Raum- und Technikhierarchie, eigene Ansicht je Gewerk, deterministisches Flächenlayout `Fläche 2D` mit eigenständigen Karten und unsichtbaren Bereichen als Standard sowie klassischer ELK-Fallback, Schnittstellen-Badges mit optionalem Overlay, Ringe als Ringkette, kollisionsfreie Kantenbeschriftung mit Tag-Pill-Fallback, Ortsansicht Gebäude → Geschoss → Raum mit optionalen Kabeln) ergänzt M3 einen YAML/JSON-Editor mit Live-Update, den **Symbole-Tab** mit Statusübersicht, Gewerkevorschau, lokalem SVG/PNG-Upload und Manifest-Export sowie den **Reports-Tab** mit Kabelliste, Leistungsbilanz, Stückliste, Missing-Symbols-Report und IDS-light-Qualitätschecks. Unter `#editor` liegt seit der **Workbench (Phase 1+2)** eine modellzentrierte Arbeitsfläche aus Orts-/Technikbaum, Tabellen, Inspector-Formularen, Geräte-Palette und Befunde-Panel; der kanonische CodeMirror-Editor bleibt als Reiter **„Quelltext“** für Experten erhalten. Das **Baustein-Minimum** ergänzt ein leeres Projekt, Projekt-Import/-Export (YAML/JSON), kaskadierendes Löschen von Orten, Projekt-Metadaten im Inspector und die Gewerksauswahl in der Palette, sodass ein Gebäude von vorn aufgebaut, gesichert und wieder geladen werden kann. Die Beispieldaten bilden ein **Bürogebäude mit 40 Räumen auf zwei Geschossen** ab (215 Geräte, 214 Kanten, 26 Ports) – inklusive ELT-Feldszenario mit Abzweigdose, vier 3er-Steckdosen und zwei Leuchtenzweigen. Seit dem letzten Ausbau startet die App mit einem **leeren Projekt**: Gewerke (frei wählbare Bezeichnung und Farbe) und Knotentypen (Label, Strukturrolle `distribution`/`field`, optionales ID-Präfix, optionale EN-81346-Klasse, optionales Standardsymbol und Attributdefinitionen) werden projektbezogen im Schema-Panel verwaltet. Schema-Dateien (`tga-schema-template`) lassen sich exportieren und additiv importieren; „Neues Projekt mit Schema“ übernimmt die Definitionen in ein leeres Projekt. Der Startkatalog mit 15 Knotentyp-Vorlagen dient nur als Vorlage; die Beispieldaten lassen sich per Toolbar-Knopf als undo-fähiger Schritt laden. Das M1-Dashboard bleibt unter „Daten & Prüfung“ erreichbar.

## Voraussetzungen

- Node.js (entwickelt mit Node 26) und npm
- Kein Backend, keine Datenbank, keine externen Runtime-CDNs

## Loslegen

```bash
npm install
npm run dev        # lokaler Entwicklungsserver
npm test           # Unit-Tests (Vitest)
npm run typecheck  # TypeScript-Prüfung
npm run build      # Produktionsbuild nach dist/
npm run preview    # dist/ lokal über Vite ausliefern
```

Der Produktionsbuild in `dist/` kann auch mit jedem anderen statischen Server ausgeliefert werden, z. B.:

```bash
python3 -m http.server -d dist 8080
```

Danach `http://localhost:8080/` öffnen. Die Seite startet mit leerem Projekt, lädt das Symbol-Manifest relativ und lädt Beispieldaten nur auf Anforderung (Toolbar „Beispieldaten“). Sie funktioniert ohne externe Netzwerkzugriffe.

## Deployment (GitHub Pages)

Die Anwendung ist als statische Site auf GitHub Pages veröffentlicht:

**https://mstengel.github.io/Elektro-Schema-Editor/**

Der Workflow `.github/workflows/deploy.yml` baut das Projekt bei jedem Push auf `main` (und manuell per „Run workflow“), führt die Unit-Tests aus, lädt `dist/` als Pages-Artefakt hoch und veröffentlicht es über GitHub Actions. In den Repository-Einstellungen unter **Settings → Pages** ist als Quelle **GitHub Actions** gewählt. Da `vite.config.ts` `base: './'` nutzt, funktioniert der Build auch unter dem Unterpfad `/Elektro-Schema-Editor/`; die Hash-Routen (`#editor`, `#technik/ELT`, …) benötigen keine Server-Rewrites. Die Seite läuft rein im Browser, Eingaben gelten nur für die jeweilige Sitzung und werden nicht auf einem Server gespeichert.

## Ansichten

| Route | Inhalt |
| --- | --- |
| `#technik/<GEWERK>` | Technikansicht eines im Projekt definierten Gewerks mit dynamischen Gewerk-Registern (im Beispiel/Altbestand u. a. `ELT`, `GMA`, `GA`, `BRAND`, `COMMON`; direkt nach dem Start noch leer) |
| `#ort` | Ortsansicht Gebäude → Geschoss → Raum mit Geräten und optionalen Kabeln |
| `#editor` | Bearbeitungs-Workbench: Orts-/Technikbaum, Tabellen, Inspector, Palette, Befunde; Reiter „Quelltext“ für kanonisches YAML/JSON |
| `#symbole` | Symbolbibliothek: Status `ok`/`missing`/`unused`, Gewerkevorschau, lokaler SVG-/PNG-Upload und Download der aktualisierten `manifest.json` |
| `#berichte` | Live-Auswertungen: Kabelliste, Leistungsbilanz, Stückliste, Missing-Symbols-Report und IDS-light-Qualitätschecks |
| `#diagnose` | Dashboard „Daten & Prüfung“ (Validierung, Befunde, Kennzahlen, Raum- und Gewerkebäume, Kanten, Symbole, BMK) |

- Die Umschaltung **Technik / Ort** erfolgt in der Kopfzeile, die Gewerke-Register liegen über der Zeichenfläche; daneben führen Links zu **Editor**, **Symbole** und **Berichte**.
- `#diagram` und unbekannte Gewerke fallen auf das zuletzt genutzte bzw. erste definierte Gewerk zurück (im Beispiel `ELT`); in einem Projekt ohne Gewerke zeigt die Diagrammansicht einen Hinweis. Alte Projektdateien ohne `systems`/`node_types` verhalten sich über den Legacy-Fallback wie bisher.
- „Daten & Prüfung“ öffnet `#diagnose`; „← Zurück zum Diagramm“ führt zurück zu `#technik/ELT`.
- Alle Ansichten arbeiten auf demselben Sitzungszustand (`ProjectStore`): Ein gültiger Editorstand oder Symbol-Upload wirkt sofort in Diagramm, Symbolen, Berichten und Dashboard.

## Funktionsumfang

### Bearbeitungs-Workbench unter `#editor` (Phase 1+2)

- **Arbeitsmodell & Historie:** Der `ProjectStore` führt ein kanonisches **Arbeitsmodell** (`currentModel`) und das letzte gültige Projekt (`validAnalysis`). Modelländerungen laufen als benannte Commands (`src/domain/model-commands.ts`) mit Invarianten (eindeutige IDs, Raum-/Gewerksbezug, keine Zyklen, gültige Ports/Kabel). Jede Transaktion validiert anschließend und schreibt den Quelltext im aktuellen Format (YAML/JSON) neu. **Undo/Redo** (Stack bis 100 Schritte) umfasst Modell-Commands und gültige Quelltext-Änderungen; `⌘/Ctrl+Z` bzw. `⇧⌘/Ctrl+Z` wirken außerhalb von Eingabefeldern. Fehlgeschlagene Commands melden ihren Grund per Toast und lassen Modell, Quelltext und Historie unverändert.
- **Navigator:** Umschalter **Orte** (Gebäude → Geschoss → Raum aus `buildSpaceTree`) / **Technik** (Betriebsmittelbäume je im Projekt definiertem Gewerk aus `buildNodeTree`, inklusive Leer-Hinweis für definierte Gewerke ohne Geräte), Suche über ID, Name, Typ, Tag, Symbol, Zuklapp-Pfeile, Gerätezähler je Raum und Befund-Badges. Raumauswahl zeigt die Geräte direkt im Raum. Gewerks-Pills zeigen das freie Label und die Projektfarbe (inline als CSS-Variablen).
- **Tabellen:** Register **Knoten / Kanten / Ports / Spaces** mit Live-Zählern, Volltextfilter (UND-Verknüpfung), sortierbaren Spalten (numerisch, stabil, `null` ans Ende) und Zeilen-Auswahl, die den Inspector öffnet. Tastaturbedienung: `Enter`/`Leertaste` auf einer Zeile.
- **Inspector-Formulare:** Felder sind nach Rolle gekennzeichnet (*Bezeichner*, *Referenz*, *Katalog/Enum*, *Freitext*); Katalogwerte kommen aus Schema und Symbol-Manifest, Referenzen aus Auswahlfeldern. **Gerät** (ID inkl. Umbenennen mit Referenz-Nachführung, Name mit Projekt-Vorschlägen, Typ und Gewerk aus den Projektdefinitionen, dreiwertige Symbolquelle *Typ-Standard* / *Eigenes Symbol* / *Ausdrücklich kein Symbol* mit Live-Vorschau/EN-81346-Hinweis, Tag mit abgeleitetem BMK, BMK-Overrides, Raum, technischer Elternteil, Leistung, Ports inkl. Anlegen, Zu-/Abgänge mit „+ Kabel zu …“, typbasierte Attributfelder plus freie „Weitere Attribute“, Duplizieren, „Als Vorlage merken“, Löschen mit Kaskadenhinweis), **Kabel** (ID-Vorschlag, Kabeltyp-Combobox aus Projektwerten + Freitext, Länge, Reserve, Rolle mit automatischer `supply`-Vorbelegung bei Gewerkswechsel, Ring-ID, Von/Nach, Ports, Löschen), **Ort** (Art, Code, Name, Elternteil, Inhaltslisten, „+ Gerät hier“, „Kind anlegen“, Löschen mit vorher angezeigtem Umfang: Unterorte, Geräte inklusive technischer Nachfahren und betroffene Kabel – per Undo widerrufbar) und **Port** (ID, Richtung, Gerätetyp, Label, Symbol, BMK-Produkt, Klemme, Löschen).
- **Orte aufbauen:** **+ Ort** leitet die Art aus Bestand bzw. Auswahl ab (leer → Gebäude, Gebäude → Geschoss, Geschoss → Raum) und wählt den passenden Elternteil sowie die nächste freie ID vor. Das leere Projekt zeigt im Inspector einen Einstiegs-Hinweis mit „Schema verwalten“ (Gewerke/Knotentypen anlegen) und „Beispieldaten laden“. Die Toolbar enthält zusätzlich **Schema** und **Beispieldaten**.
- **Projektpanel:** Die Toolbar-Aktion **Projekt** öffnet Metadaten (Projektname, Version, Stand `JJJJ-MM-TT`, Beschreibung), **Neues leeres Projekt** (schema-gültiges Projekt ohne Gewerke/Knotentypen und ohne Orte/Geräte, ein Undo-Schritt), **Neues Projekt mit Schema** (übernimmt die wirksamen Gewerke/Knotentypen in ein leeres Projekt, ein Undo-Schritt), **Projekt importieren** (YAML/JSON; ungültige Dateien werden mit Fehlermeldung abgelehnt, das Arbeitsmodell bleibt unverändert; gültige Importe ersetzen das Arbeitsmodell, übernehmen das Format und sind per Undo widerrufbar) sowie **Als YAML/JSON exportieren** (kanonischer Quelltext des Arbeitsmodells, nur bei gültigem Modell; Dateiname aus dem Projektnamen). **Beispieldaten laden** ersetzt das Arbeitsmodell durch den 40-Raum-Datensatz – ebenfalls ein widerrufbarer Undo-Schritt.
- **Gewerke & Knotentypen (Schema-Panel):** Die Toolbar-Aktion **Schema** öffnet im Inspector die projektbezogene Schema-Verwaltung. Gewerke lassen sich mit freier ID (technisch, unveränderlich), freiem Label und Farbe (Hex oder Farbpalette) anlegen, bearbeiten und löschen; Knotentypen mit freier ID, Label, Strukturrolle `distribution` (darf Kinder tragen, bevorzugter Ringanker/Leistungsbilanzwurzel) oder `field`, optionalem `id_prefix` für ID-Vorschläge, optionaler `en81346_class` aus der Nachschlagetabelle, optionalem **Standardsymbol** (`default_symbol`) und optionalen **Attributdefinitionen** (`attribute_defs`: Schlüssel, Bezeichnung, Typ `text|number|boolean|choice`, optional Einheit bzw. Auswahlmöglichkeiten). Am Typ stehen nur Definitionen, keine Werte oder Notizen; Knotenwerte bleiben in `node.attrs`, Notizen am Knoten. Ein Symbol am Knoten ist dreiwertig: fehlend erbt den Typ-Standard, `null` bedeutet ausdrücklich kein Symbol, eine Zeichenkette ist ein Override. Entfernen einer Attributdefinition oder ein Typwechsel löscht keine Knotenwerte; nicht passende oder zusätzliche Werte bleiben unter „Weitere Attribute“ sichtbar. Löschen ist nur für unbenutzte Definitionen möglich; ein Rollenwechsel auf `field` wird abgelehnt, solange Knoten dieses Typs Kinder haben. Der **Startkatalog** (`src/data/node-type-catalog.json`, 15 Vorlagen inkl. `VERTEILER`, `STEUERUNG`, `FELDGERAET`) füllt das Anlegeformular nur als Vorlage. Altprojekte ohne `systems`/`node_types` zeigen die bisherigen 5 Gewerke und 12 Typen als implizit und ohne neue Standardsymbole/Attributdefinitionen; der erste Definitions-Edit materialisiert sie explizit, wobei im Altbestand als Elternteil genutzte Typen ihre Rolle `distribution` behalten. IDs nach dem Anlegen unveränderlich, keine festen Kataloge, alles undo-fähig.
- **Schema teilen & übernehmen:** Das Schema-Panel exportiert nur Gewerke und Knotentypen (inklusive Standardsymbolen und Attributdefinitionen) als JSON-Vorlage (`kind: "tga-schema-template"`, `version: 1`) unter `schema-<projektname>.json`; Orte, Geräte und Kabel sind nie enthalten. **Schema importieren** validiert die Datei gegen ein eigenes JSON-Schema und ergänzt fehlende IDs additiv als einen Undo-Schritt; bereits vorhandene IDs mit identischer Definition bleiben unverändert, abweichende Definitionen lehnen die gesamte Datei ab (`Schema-Konflikt: …`, Modell bleibt unverändert). **Neues Projekt mit Schema** (im Schema- und Projektpanel) legt ein leeres Projekt an und übernimmt die wirksamen Gewerke/Knotentypen (Legacy-Definitionen werden materialisiert); auch das ist ein Undo-Schritt. Die UI-Semantik von technischem Elternteil und Kabeln bleibt unverändert.
- **Projektwissen statt Kataloge:** Die Palette **+ Gerät** bietet eine **Gewerksauswahl** (alle im Projekt definierten Gewerke), die **Knotentypen** aus der Projektdefinition (mit Label, Rolle und `id_prefix`-basierten ID-Vorschlägen), einen auf dasselbe Gewerk gefilterten technischen Eltern-Picker (bevorzugt `distribution`-Typen) sowie **„Wie im Projekt“** (Typ + Gewerk + Symbol aus vorhandenen Geräten nach Häufigkeit), **„Meine Vorlagen“** (Sitzung, „Als Vorlage merken“) und **„Nach Typ“** (Symbol aus ähnlichem Gerät, sonst leer) im gewählten Gewerk. Vorschläge und Vorlagen richten die Palette auf ihr Gewerk aus und verwerfen unpassende Elternknoten. Kabeltypen werden aus bereits verwendeten `cable_type`-Werten abgeleitet und bleiben frei editierbar; BMK-/Tag-Vorschauen entstehen aus Projekt- und Manifestdaten.
- **Befunde-Panel:** Alle Validierungsbefunde mit Schwere, Code, Meldung und Pfad/Zeile. Befunde mit Objektbezug (`src/domain/suggestions.ts`: `resolveIssueTarget`) wählen beim Klick das Objekt im Inspector und fokussieren das betroffene Feld (`data-field`); modellbezogene Befunde erscheinen zusätzlich als Badge am Baumknoten. Befunde ohne Objektbezug führen in den Quelltext-Reiter.
- **Quelltext-Reiter:** Der kanonische **CodeMirror-6-Editor** (lokal gebündelt) mit YAML/JSON-Umschalter, 300-ms-Live-Update, Gutter-Diagnostik, „Beispieldaten wiederherstellen“ und Formatwechsel bleibt als Expertenansicht erhalten. Ein ungültiger Entwurf blockiert die Workbench nicht: Das letzte gültige Projekt bleibt für Diagramm/Berichte aktiv, die Workbench zeigt den letzten gültigen Arbeitsstand mit Hinweisbanner, und der Entwurf bleibt im Reiter erhalten. Stufe A (kompaktes Autor-YAML) ist zurückgestellt.
- **Nicht in Phase 1+2:** Diagramm-Einbettung mit „Verbinden“-Modus sowie Ring-/Ketten-Generatoren folgen in Phase 3.

### M3 – Quelltext-Editor, Symbolbibliothek, Live-Auswertungen

- **Quelltext-Editor (Ursprung M3, heute Reiter „Quelltext“):** **CodeMirror 6** (lokal gebündelt, keine Laufzeit-CDN) mit YAML-/JSON-Sprachmodus, `lintGutter` und Diagnostik aus den Validierungsbefunden. Der Format-Umschalter konvertiert den Quelltext (aus dem gültigen Entwurf bzw. letzten gültigen Projekt); die Live-Prüfung läuft debounct (300 ms) über `yaml` und den bestehenden Validator. Bei ungültigem Entwurf bleiben das **letzte gültige Projekt** und alle Auswertungen aktiv; Fehler erscheinen als Diagnostik im Editor und im Befunde-Panel. „Beispieldaten wiederherstellen“ setzt den Ursprungstand zurück. Änderungen gelten sitzungsweit (kein `localStorage`).
- **Tabellenansicht:** Umschalter **Knoten / Kanten / Ports / Spaces** mit Live-Zeilenzahlen; Volltextfilter über alle Spalten (UND-Verknüpfung mehrerer Begriffe), sortierbare Spaltenköpfe (numerisch, stabil, fehlende Werte ans Ende). Knoten zeigen u. a. BMK, Tag, Typ, Raum-Pfad, Leistung, Ports und Symbol; Kanten Rolle, Ring, Schnittstelle, Kabeltyp, Länge und Reserve; Ports Gerätetyp, Klemme und Symbol; Spaces Art, Code, Pfad und Kinderzahl.
- **Symbole (`#symbole`):** Alle IDs aus `manifest.json` und Projekt als Karten mit Statusfilter `Alle` / `ok` / `missing` / `unused`, Gewerkefilter und Suche. Vorschau in Gewerkefarben (`currentColor`) als geladenes Asset oder `TODO`-Platzhalter mit EN-81346-Kennbuchstabe. Zu `missing`-IDs (und projektbekannten neuen Symbolen) lässt sich eine lokale **SVG- oder PNG-Datei** zuordnen; die Karte zeigt sofort die Vorschau, das Diagramm nutzt das Symbol und der Status wechselt auf `ok`. Zuordnungen sind entfernbar; **`manifest.json` herunterladen** exportiert das effektive Manifest (deterministisch, validiert).
- **Berichte (`#berichte`):** Gewerkefilter (`Alle Gewerke` oder einzeln) über fünf Register:
  - **Kabelliste:** Summe `length_m` netto und inkl. Reservezuschlag (`attrs.reserve_pct` je Kante, sonst 0 %), gruppiert nach Gewerk und Kabeltyp, mit Ring- und Schnittstellenkennzeichnung und Summenzeile.
  - **Leistungsbilanz:** rekursive `power_w`-Summation entlang der Versorgungsbäume bis `HVP`/`UV`, inklusive Schnittstellenversorgung (z. B. `BMZ-01` über `K-401` aus `HVP-01 (ELT)`), mit Wurzeln, Knoten und Leistungsanteilen.
  - **Stückliste:** Knoten (inkl. eingebauter Komponenten wie `Z-01`) und Ports gruppiert nach Gewerk, Raum-Pfad (`spaces`), `type` bzw. `device_type`.
  - **Missing Symbols:** fehlende bzw. nicht geladene Symbol-IDs mit `en81346_class`, Norm-Referenz, Verwendungszähler und Fundstellen (Knoten/Ports) – nach Upload entsprechend aktualisiert.
  - **Qualitäts-Checks (IDS-light):** acht Prüfkategorien (doppelte Tags/BMKs, BMK-Kennbuchstabe vs. Typ/Gerätetyp, verwaiste Kanten, Pflichtattribute, Raum-/Systemkonflikte, unmarkierte Zyklen, fehlerhafte Ringe, Symbolprüfung) mit Bestanden-/Befundstatus und Einzelauflistung.
- CSV-Exporte und SVG-/GraphML-Export folgen in Meilenstein 4; das Deployment auf GitHub Pages ist umgesetzt (siehe oben).

### M2.5 – Gewerke, Schnittstellen, Ringe, Ortsansicht

- **Gewerke als eigene Ansichten:** Jedes im Projekt definierte Gewerk (im Beispiel `ELT`, `GMA`, `GA`, `BRAND`, `COMMON`) wird mit eigener Farbe getrennt gelayoutet und gerendert; Geräte anderer Gewerke hängen nicht in fremden Verteilern. Die Register zeigen Geräte-/Kabelzahlen und ausgehende Schnittstellen (z. B. „Schnittstellen → GA · → GMA“).
- **Raum vs. Technik:** Räumliche Struktur (`spaces`: Gebäude → Geschoss → Raum) ist von der technischen Hierarchie (`parent_id` nur innerhalb desselben Gewerks) getrennt. Jedes Gerät trägt seinen Raum (`location_id`) als Untertitel und im Tooltip/Inspektor; die Technikansicht enthält keine Gebäude-Container.
- **Schnittstellen:** Kanten zwischen Gewerken werden als Schnittstelle geführt (Kabelsystem = System des abgehenden Knotens, `role: supply`). Jede Technik-Karte zeigt Badges `→ GMA · BMZ-01` bzw. `← ELT · HVP-01`; ein Klick auf Badge oder Geisterkarte wechselt ins Zielgewerk und wählt den Knoten aus. Das **Schnittstellen-Overlay** blendet Geisterkarten der Gegenstellen und gestrichelte Schnittstellenkanten ein (Standard: aus).
- **Ringe:** Kanten mit `ring_id` werden in jedem Gewerk und mit jedem Knotentyp bei geschlossenem, einfach verbundenem Ring als **Ringkette** dargestellt (z. B. GMA-Melderring `L1` mit 41 Geräten). Der Ankerknoten (bevorzugt ein Knoten der Strukturrolle `distribution`, z. B. `BMZ` oder ein eigener Verteiler, sonst kleinste ID) bleibt eine eigenständige Karte oben links; die übrigen Ringgeräte liegen als Serpentinen-Raster im **Ringblock** innerhalb des unsichtbaren Bereichs des Ankers (im ELK-Fallback als Platzhalterbox im ELK-Graphen). Alle Ringketten-Kanten sind fachlich und darstellerisch gleichwertige Leitungen (`kind: 'edge'`); nur die schließende Kante wird aus Routing-Gründen außen am Block entlanggeführt, ohne eigene Linienstärke, Markierung oder Sonderrolle. Mehrere Ringe können sich denselben Anker (z. B. BMZ) teilen; 30–50+ Melder pro Ring bleiben als umbrochenes Raster überschaubar. Im Inspektor erscheinen Ringkanten und Ring-ID. Ringe mit externen Verbindungen oder nicht einfache/geschlossene Zyklen fallen auf das reguläre ELK-Routing zurück.
- **Technik-Layout (Fläche 2D, Standard):** Deterministisches 2D-Flächenlayout je Gewerk – gleiche Daten ergeben exakt dieselben Positionen, stabile Reihenfolge nach BMK/Tag bzw. `id`. **Alle Knoten (`HVP`, `UV`, `AD`, `SWITCH`, `BMZ`, …) sind eigenständige Karten in Normalgröße; es gibt keine sichtbare Verschachtelung.** Fachliche Gruppen existieren nur als unsichtbare, räumlich wirksame Bereiche: Die Ankerkarte steht **oben links** in ihrem Bereich, Kinder bzw. Kindergruppen werden rechts oder darunter gepackt; großzügige Korridore (36 px Gutter) und ein globales Gassenraster mit 4-Richtungs-A*, Seitenpaar-Auswahl, gespreizten Ankern und Mindestabständen führen Leitungen orthogonal, überlappungs- und zickzackfrei um fremde Karten herum (alle Karten sind Hindernisse); Details im Abschnitt „Kanten-Routing“ der Spezifikation. Das Ziel-Seitenverhältnis wird automatisch aus der Zeichenfläche als `clamp(canvasAspect, 1.3, 1.85)` bestimmt (Fallback `1.414`); ein `targetAspectRatio` ist nur intern für Tests/Export vorgesehen, nicht als UI-Regler. Strukturkarten tragen am Kartenfuß eine **Struktur-Leiste** mit Badge („N Elemente“) und Zuklapp-Schalter, darüber ggf. integrierte Zeilen, darunter Schnittstellen-Chips und die **Portleiste** (24 px Reserve unten, auf- wie zugeklappt). Das Muster „1 HVP + 3 UVs mit je 15–30 Endelementen“ rendert vollständig ohne Überlappungen mit einem Gesamt-Seitenverhältnis zwischen 1,1 und 2,0 (auch für Ziel 1,77 geprüft).
- **Klassischer ELK-Fallback:** Über den Layout-Umschalter in der Seitenleiste (`Fläche 2D` / `Klassisch (ELK)`) bleibt das flache ELK-Layout (`layered`, orthogonal) je Gewerk wählbar. Nur hier erscheint die **Layout-Richtung** `Auto` (berechnet ↓ und → und wählt die besser passende), `↓ Vertikal` oder `→ Horizontal`; Auto wird bei Größenänderung der Zeichenfläche neu bewertet. Reguläre Kanten erhalten ELK-Edge-Labels mit reserviertem Platz.
- **Ports:** Ein Port bündelt Gerät und Klemme – z. B. `F5` (`device_type: MCB`, `label: B16`, `attrs.terminal: "X1:13-15"`) –, ein Doppelport-Zwang besteht nicht. Die Beispieldaten führen ausschließlich solche gebündelten Abgangsports (25 × `MCB`, 1 × `RCD`, insgesamt 26; jeder mit `attrs.terminal`), keine reinen Klemmen- oder Sicherungsports. Das Schema bleibt für `TERMINAL`/`FUSE` offen; Port-Detailgrade und Kanten-Docking sind unverändert. In Fläche 2D sitzt die Portleiste unten mittig am Kartenrand (24 px reserviert), im ELK-Fallback an der Kartenaußenkante.
- **Integrierte Komponenten:** Kantenlose, sichtbare Blattkinder innerhalb eines Gewerks werden nicht als freie Karte geführt, sondern als kompakte, auswählbare Zeile in der Elternkarte dargestellt (z. B. Drehstromzähler `Z-01` in `HVP-01`). Die Elternkarte reserviert die Zeilenhöhe; beim Zuklappen oder Herausfiltern der Komponente verschwindet die Zeile mit der Karte. Der Klick auf die Zeile wählt das Kind im Inspektor aus.
- **Ortsansicht:** Deterministisches Raster Gebäude → Geschoss → Raum; Geräte sind nach Gewerk eingefärbt (Symbol bzw. Platzhalter), Ports werden hier nicht dargestellt. **Kabel anzeigen** zeichnet die Kanten optional als orthogonale Leitungen innerhalb der Container (Standard: aus). Filter nach Gewerken, Geschossen und Elementtypen sowie Statuszeile mit ausgeblendeten Elementen.
- **Inspektor:** Projektübersicht mit Kennzahlen (sichtbare Knoten/Kanten, Ports, Räume/Ringe, Schnittstellen, Platzhalter); Knoten mit BMK & Tag, Raumpfad, technischem Elternteil, technischen Kindern, Ports, Schnittstellen (Sprunglinks) und Ringkanten; Kante mit Rolle, Ring, Schnittstelle, Kabeltyp, Länge, Reserve; Port mit Richtung, Gerätetyp, Klasse, Kanten.
- **Collapse (Technik):** Doppelklick auf Verteiler (z. B. `UV-EG-01`) oder Zuklapp-Schalter in der Struktur-Leiste der Karte klappt ihn zu; der zugehörige Bereich der Nachfahren verschwindet, die Karte wird kompakt und zeigt z. B. „35 Elemente eingeklappt“ (bei `HVP-01` „147 Elemente eingeklappt“). „Verteiler zuklappen“ / „Alles aufklappen“ in der Seitenleiste.
- **Dashboard (M2.5):** Kennzahlen inkl. Räume/Spaces, Ringe, Schnittstellen, fehlende/ungenutzte Symbole; Raumhierarchie aus `spaces`; technische Bäume je Gewerk; Kantentabelle mit Rolle/Ring/Schnittstelle; Symbolbibliothek; BMK-Tabelle mit Raumpfad.

### M2 – Diagramm-Bedienung (bleibt erhalten)

- **Ansicht:** Mausrad zoomt um den Mauszeiger, Ziehen verschiebt die Ansicht; Buttons `−`, `+`, **Einpassen** (vollständige Übersicht) und **1:1** (100 %). Die Anfangsansicht passt das Diagramm ein, solange der Zoom lesbar bleibt (≥ 60 %); sonst startet sie bei 60 % mit lesbarem Ausschnitt. In Fläche 2D ist der sichtbare Ausschnitt an der Wurzelkarte **oben links** verankert. Nach Filter-, Collapse-, Layout-, Richtungs- oder Labelwechsel wird automatisch neu eingepasst, solange die Ansicht nicht manuell bewegt wurde.
- **Auswahl & Inspektor:** Klick auf Gerät, Port oder Kante (oder auf einen Inspektor-Eintrag) markiert das Element; `Escape` hebt die Auswahl auf.
- **Symbole:** 17 lokale SVGs aus `public/symbols/en60617/`. Fehlende Symbole oder Dateien erscheinen als gestrichelter **`TODO`-Platzhalter** mit EN-81346-Kennbuchstabe, Kurzlabel und Tooltip, nie als Renderfehler. **„Symbole anzeigen“** blendet Knoten- und Mini-Portsymbole aus, ohne das Layout zu ändern. Symbolwechsel im Inspektor gelten nur für die aktuelle Sitzung (In-Memory-Override mit Zurücksetzen) und lösen kein neues Layout aus.
- **Kantenbeschriftung:** in der Technik standardmäßig sichtbar als kompakte Annotation ohne Karten-Optik (Tag fett, darunter Kabeltyp · Länge in m, schmale Gewerke-Farbkante, halbtransparenter Hintergrund; Tooltip mit allen Angaben). Die Label-Platzierung ist Teil des Layouts: In Fläche 2D werden volle Labels nur kollisionsfrei entlang des Pfads (nicht auf Karten, fremden Labels oder außerhalb des Kartenrahmens) gesetzt, sonst erscheint eine Tag-Pille mit Tooltip; die Kartengeometrie bleibt dabei unverändert. Im ELK-Fallback reserviert ELK den Label-Platz. Umschalten der Beschriftung löst ein Relayout aus, reines Symbol-/Ebenen-Ausblenden nicht. Kabeltyp und Länge stehen zusätzlich im Inspektor. Ringketten-Kanten (auch die schließende Kante) werden wie jede andere Leitung beschriftet, sofern die Kantenbeschriftung aktiv ist; nur Overlay- und Ortskabel bleiben unbeschriftet.
- **Port-Details (Technik):** **Voll** (Label + Mini-Symbol), **Punkt** (12 × 12) oder **Aus** (Kanten enden direkt am Knoten).
- **Barrierefreie Bedienung:** alle Aktionen sind echte Buttons/Inputs mit `aria`-Attributen, Fokus-Indikatoren und Tastaturbedienung.

### M1 – Daten, Validierung, Dashboard

- **Datenmodell (Schema v2)** (`src/domain/types.ts`):
  - `systems` (optional im Altbestand): `[{ id, label, color }]` – freie projektbezogene Gewerke; `id` technisch (`^[A-Za-z][A-Za-z0-9_-]*$`), `label` frei, `color` als `#rrggbb`. Fehlt das Feld, gilt der bisherige Standardsatz (`ELT`, `GMA`, `GA`, `BRAND`, `COMMON`); ein leeres Array bedeutet ausdrücklich „keine Gewerke“.
  - `node_types` (optional im Altbestand): `[{ id, label, role, id_prefix?, en81346_class?, default_symbol?, attribute_defs? }]` mit `role: 'distribution' | 'field'`; `id_prefix` steuert ID-Vorschläge, `en81346_class` ist optional und gegen `en81346_classes.json` geprüft. `default_symbol` ist ein optionales Standardsymbol; `attribute_defs` ist eine optionale Liste `{ key, label, type: 'text'|'number'|'boolean'|'choice', unit?, choices? }` (Schlüssel je Typ eindeutig, `choices` nur und mindestens einmal bei `choice`). Fehlt das Feld, gelten die bisherigen 12 Typen als implizit (ohne Standardsymbole/Attributdefinitionen); bereits als Elternteil verwendete Typen werden dabei automatisch als `distribution` behandelt. Ein leeres Array bedeutet ausdrücklich „keine Knotentypen“.
  - `spaces`: `id`, `kind` (`building` | `floor` | `room`), `name`, optional `parent_id`, optional `code`.
  - `nodes` (nur Betriebsmittel): Pflicht `id`, `type` (freier nichtleerer String, verweist auf `node_types`), `system` (freier nichtleerer String, verweist auf `systems`), `location_id` (verweist auf einen Raum); optional `tag`, `bmk`, `name`, `symbol` (dreiwertig: fehlend = Typ-Standard, `null` = ausdrücklich keins, String = Override), `attrs` (freie Werte, typgerecht dargestellt), `ports`, `parent_id` (nur innerhalb desselben Gewerks; der Elterntyp muss die Rolle `distribution` haben).
  - `edges`: `id`, `from`, `to`, `system` (`= from.system`; bei Schnittstellen das abgehende System), `cable_type`, `length_m`; optional `from_port`, `to_port`, `tag`, `role` (`power` | `data` | `supply` | `other`), `ring_id`, `attrs`.
  - Projektbezogene Definitionen sind kanonisch vor `spaces`/`nodes`/`edges` abgelegt (`src/data/node-type-catalog.json` liefert nur Vorlagen für neue Projekte).
- **JSON Schemas** (Draft 2020-12) mit Ajv:
  - `src/domain/schemas/project.schema.json`
  - `src/domain/schemas/symbol-manifest.schema.json`
  - `src/domain/schemas/schema-template.schema.json` (Schema-Vorlage `kind: "tga-schema-template"`, `version: 1`)
- **Editor-Format normalisiert:** YAML mit `children`-Verschachtelung (sowohl in `spaces` als auch in `nodes`) wird in das kanonische flache Modell mit `parent_id` überführt. Verbindungen (`edges`) stehen immer explizit auf oberster Ebene. Die flache Form bleibt importierbar.
- **BMK-/Tag-Logik:** `=Funktion+Ort-Produkt` mit Explizit-Vorrang; Ortsaspekt aus `space.code` (Fallback Raum-ID). Fehlt `tag`, wird er aus der BMK abgeleitet (z. B. `=ELT+EG.05-S-EG-03`).
- **Semantische Prüfung:** u. a. Definitionsfehler (`E_DUPLICATE_SYSTEM_ID`, `E_DUPLICATE_NODE_TYPE_ID`, `E_UNKNOWN_SYSTEM`, `E_UNKNOWN_NODE_TYPE`, `E_UNKNOWN_EN_CLASS`, `E_DUPLICATE_ATTRIBUTE_KEY`, `E_PARENT_ROLE` für Kinder unter `field`-Typen), doppelte IDs (`E_DUPLICATE_SPACE_ID`), fehlende/zyklische/falsch gekindete Raumeltern (`E_SPACE_PARENT_MISSING`, `E_UNKNOWN_SPACE_PARENT`, `E_SPACE_CYCLE`, `E_SPACE_PARENT_KIND`), unbekannter oder nicht-Raum-Standort (`E_UNKNOWN_LOCATION`, `E_LOCATION_NOT_ROOM`), Systemkonflikte (`E_PARENT_SYSTEM_MISMATCH`, `E_EDGE_SYSTEM_MISMATCH`, `E_RING_SYSTEM_MISMATCH`, `E_EDGE_SELF_LOOP`), Ringprüfung (`E_RING_NOT_CLOSED`, Hinweis `I_RING_VALID`), Schnittstellen ohne Rolle (`W_INTERFACE_ROLE_MISSING`), unmarkierte Versorgungszyklen (`W_UNMARKED_CYCLE`) sowie doppelte Tags/BMKs, unbekannte Endpunkte/Ports, BMK-Kennbuchstaben-Konflikte und unbekannte Symbol-IDs.
- **EN-81346-Nachschlagetabelle** inkl. konfigurierbarer Typzuordnung: `src/data/en81346_classes.json` (u. a. `BMZ` als Klasse `A`).
- **Symbolbibliothek:** `public/symbols/manifest.json` mit 19 Einträgen: 17 vorhandenen lokalen SVG-Icons (u. a. `elt.ad` Abzweigdose, `elt.light` Leuchte), 2 bewusst fehlenden Symbolen (`gma.smoke_detector`, `ga.sensor`) und 3 ungenutzten Symbolen (`elt.mccb`, `elt.fuse`, `elt.terminal`).
- **Beispieldatensatz (Schema v2, Version 2.0):**
  - `src/data/examples/project.yaml` – Outliner-Format, gut per Hand editierbar
  - `src/data/examples/project.json` – kanonisches flaches Format
  - Beide Dateien werden mit `node scripts/generate-example.mjs` aus einer Quelle erzeugt und bleiben synchron.
  - 5 explizite Gewerke (`ELT`, `GMA`, `GA`, `BRAND`, `COMMON`) und 12 explizite Knotentypen (Rollen: Verteilungen/Controller/BMZ/SMGW/AD `distribution`, Feldgeräte `field`; Standardsymbole und Attributdefinitionen z. B. an `UV`, `METER`, `AD`, `SOCKET`, während `DETECTOR`/`CONTROLLER` ihre knoteneigenen Symbol-Overrides behalten), 43 Spaces (1 Gebäude `BLDG-01` „Bürogebäude“, 2 Geschosse, 40 Räume `EG-01`…`EG-20`/`OG-01`…`OG-20`), 215 Geräte, 214 Kanten, 26 Ports:
    - `ELT`: 148 Geräte / 148 Kanten im ELT-System (146 eigene + 2 Versorgungsschnittstellen `K-401`/`K-402`): `HVP-01` mit Drehstromzähler `Z-01`, 4 Unterverteilern (`UV-EG-01/02`, `UV-OG-01/02`), 20 Abzweigdosen (`AD-EG-01..10`, `AD-OG-01..10`, je 5 pro UV), 42 Steckdosen sowie 40 Schaltern und 40 Leuchten unter den Abzweigdosen (die Leuchten hängen gemäß Rollenregel an `AD`; die Kanten `SW→L` bleiben unverändert); Ports: `HVP-01` F1–F6 (F1–F4 `MCB B25`, F5 `RCD 40A/0.03A`, F6 `MCB B10`), je UV F1–F5 (je 5 × `MCB`; zusammen 25 × `MCB`, 1 × `RCD`).
    - **Feldszenario ELT:** Abzweigdose `AD-OG-01` als Kind von `UV-OG-01` (Abgang F5 `MCB B16`, Klemme `X1:13-15`), vier 3er-Steckdosen `S-OG-03-1/2` und `S-OG-04-1/2` sowie zwei Schalter→Leuchte-Zweige `SW-OG-03 → L-OG-03` und `SW-OG-04 → L-OG-04`.
    - `GMA`: 41 Geräte / 41 Kanten als geschlossener Melderring `L1` am `BMZ-01` (40 Melder, davon 4 Wärmemelder in `EG-01`, `EG-05`, `OG-01`, `OG-06`; Kanten `K-501`…`K-541`, Tags `W-501`…`W-541`, alle gleichwertig).
    - `GA`: 26 Geräte / 25 Kanten (DDC-Station `DDC-01` mit `SMGW-01`, acht Raumcontrollern `CTRL-EG/OG-01..04` und 16 Sensoren `SENSOR-EG/OG-01..08`; Kanten `K-601`…`K-625`).
    - 2 Versorgungsschnittstellen: `K-401` (`HVP-01` F6 → `GMA` `BMZ-01`, Tag `W-901`) und `K-402` (`HVP-01` F5 → `GA` `DDC-01`, Tag `W-902`).
  - Validierung: gültig, 0 Fehler, 0 Warnungen, 1 Hinweis (`I_RING_VALID` für Ring `L1`: 41 Betriebsmittel, 41 Kanten).

## Bedienung auf einen Blick

| Aktion | Auslöser |
| --- | --- |
| Technik / Ort wechseln | Schalter in der Kopfzeile |
| Gewerk wechseln | Register `ELT` / `GMA` / `GA` / `BRAND` |
| Verschieben / Zoomen | Ziehen auf der Zeichenfläche / Mausrad, `−` / `+` |
| Vollständige Übersicht / 100 % | **Einpassen** / **1:1** |
| Auswählen | Klick auf Gerät, Port oder Kante |
| Auswahl aufheben | `Escape` oder Klick ins Leere |
| Layout wechseln | Seitenleiste **Layout**: `Fläche 2D` / `Klassisch (ELK)` |
| Richtung wählen (nur ELK) | Seitenleiste **Layout-Richtung**: `Auto` / `↓ Vertikal` / `→ Horizontal` |
| Verteiler zu-/aufklappen (Technik) | Zuklapp-Schalter in der Struktur-Leiste, Doppelklick, Inspektor |
| Schnittstelle folgen | Badge `→ …` / `← …` oder Geisterkarte anklicken |
| Filter / Symbole / Kantenbeschriftung / Port-Details / Overlay / Kabel | Seitenleiste links |
| Symbol ändern / zurücksetzen | Inspektor rechts (gilt nur für die Sitzung) |
| Zum Dashboard und zurück | „Daten & Prüfung“ / „← Zurück zum Diagramm“ |
| Gerät / Ort / Kabel anlegen | `#editor`: Toolbar `+ Gerät` (Palette mit Gewerksauswahl, gefiltertem Eltern-Picker, „Wie im Projekt“ / „Meine Vorlagen“ / „Nach Typ“), `+ Ort` (Gebäude → Geschoss → Raum), `+ Kabel` |
| Projekt verwalten | `#editor` → Toolbar `Projekt`: Metadaten, Neues leeres Projekt, Import und Export (YAML/JSON) |
| Objekt bearbeiten | `#editor`: Objekt in Baum, Tabelle oder Befund anklicken, rechts im Inspector ändern und speichern |
| Rückgängig / Wiederholen | `#editor`: `↶` / `↷` in der Toolbar (oder `⌘/Ctrl+Z`, `⇧⌘/Ctrl+Z` außerhalb von Eingabefeldern) |
| Quelltext bearbeiten | `#editor` → Reiter „Quelltext“: tippen (Live-Update nach 300 ms), Format `YAML`/`JSON`, „Beispieldaten wiederherstellen“ |
| Tabelle filtern / sortieren | `#editor`: Register `Knoten` / `Kanten` / `Ports` / `Spaces`, Filterfeld und Spaltenkopf (auf-/absteigend) |
| Befunde ansehen | `#editor`: Panel unten; Klick auf Befund wählt Objekt und fokussiert Feld, „Im Quelltext prüfen“ öffnet den Reiter |
| Symbol zuordnen | `#symbole`: Karte → „SVG/PNG zuordnen“, danach „manifest.json herunterladen“ |
| Bericht wählen | `#berichte`: Register Kabelliste / Leistungsbilanz / Stückliste / Missing Symbols / Qualitäts-Checks, Gewerkefilter rechts oben |

## Projektstruktur

```text
.github/workflows/deploy.yml Baut, testet und veröffentlicht auf GitHub Pages
scripts/generate-example.mjs Erzeugt project.yaml + project.json (40-Raum-Bürogebäude)
public/symbols/              Manifest und 17 SVG-Symbole
src/data/                    EN-81346-Tabelle, Beispieldateien (YAML + JSON)
src/domain/                  Typen, Schemas, Normalisierung, Parsing, Validierung,
                             BMK-Logik, Symbole, Spaces, Hierarchie, Statistik
src/render/layout.ts         Layout-Einstieg, Filter, Collapse, Dispatch (Fläche 2D / ELK)
src/render/layout-aspect2d.ts Deterministisches Flächenlayout: eigenständige Karten, unsichtbare Bereiche, Seiten-/Ankerplanung, Labels
src/render/lane-router.ts     Globales Gassenraster, Belegung und 4-Richtungs-A* für das Flächenlayout
src/render/layout-technik.ts Klassisches ELK-Layout je Gewerk, ELK-Kantenlabels, Schnittstellen-Overlay (Fallback)
src/render/layout-ring.ts    Ringerkennung und Ringketten-Modul
src/render/layout-ort.ts     Ortsansicht (Gebäude/Geschoss/Raum) inkl. optionaler Kabel
src/render/router.ts         Orthogonaler A*-Router mit Hindernissen, Korridoren und Biegpenalty
src/render/symbols.ts        Symbol-Assets, Auflösung in Asset/Platzhalter, Overrides
src/render/svg.ts            Reiner SVG-Renderer (Karten, Struktur-Leisten, Kanten, Ports, Labels)
src/render/escape.ts         HTML-/Attribut-Escaping, Zahlenformatierung
src/ui/diagram-app.ts        Diagramm-Shell: Zustand, Routing, Pan/Zoom, Events, Inspektor
src/ui/diagram.css           Styling Diagramm (Gewerke, Ansichten, Karten, Chips)
src/ui/dashboard.ts          Dashboard („Daten & Prüfung“)
src/app-store.ts             Sitzungszustand (ProjectStore): Arbeitsmodell, letztes gültiges Projekt, Undo/Redo, Manifest-Uploads
src/domain/model-commands.ts Reine Modell-Commands (Geräte, Kabel, Ports, Orte), Invarianten und ID-Vorschläge
src/domain/suggestions.ts    Projektwissen (Geräte-/Kabel-Vorschläge) und Befund→Objekt/Feld-Zuordnung
src/domain/reports.ts        M3-Auswertungen (Kabelliste, Leistungsbilanz, Stückliste, Missing Symbols, IDS-light)
src/ui/app-nav.ts            Gemeinsame M3-Kopfzeile und Validierungs-Badge
src/ui/workbench-view.ts     Bearbeitungs-Workbench: Bäume, Tabellen, Inspector, Palette, Befunde, Quelltext-Reiter
src/ui/table-model.ts        Tabellenmodell, Filter und Sortierung für Knoten/Kanten/Ports/Spaces
src/ui/symbols-view.ts       Symbole-Tab (Status, Vorschau, Upload, Manifest-Download)
src/ui/reports-view.ts       Berichte-Tab (fünf Register, Gewerkefilter)
src/ui/m3.css                Styling M3-Ansichten und Workbench
src/main.ts                  Laden, Symbol-Preload, ProjectStore, Hash-Routing
tests/                       Vitest-Unit-Tests (Domäne, Layout, Renderer, M3-Auswertungen, Commands/Store, Tabellen)
```

## Tests

```bash
npm test           # 16 Testdateien, 245 Tests
npm run typecheck  # strikte TypeScript-Prüfung
npm run build      # Produktionsbuild inkl. Kopie von public/symbols nach dist/symbols
```

Abgedeckt sind u. a. Schema v2, Schema-Vorlagen (Export/Import, additive Übernahme, atomare Konfliktfehler, „Neues Projekt mit Schema“), dreiwertige Symbolauflösung, Attributdefinitionen und Legacy-Fallback, Normalisierung (spaces/nodes `children`), Validierung
(Räume, Systeme, Schnittstellen, Ringe), BMK-Logik, Symbol-Manifest, das **Flächenlayout**
(Determinismus inkl. permutierter Eingaben, eigenständige Karten ohne sichtbare
Verschachtelung, unsichtbare Bereiche mit Anker oben links und überlappungsfreien
Geschwisterbereichen, integrierte Zeilen wie `Z-01`, Port-Docking unten mittig,
globales Gassenrouting ohne Kartenquerung (Lot-Stubs, keine kollinearen Überlappungen,
Parallelenabstand ≥ 6 px, Mindestsegmente 10 px, Detour-Faktor ≤ 1,4, Ø Knickzahl ≤ 1,5,
eindeutige Anschlüsse, Determinismus), Label-Kollisionsfreiheit mit
Tag-Pill-Fallback, Overlay-Gruppe, Ringblock, Collapse für HVP/UV/AD, Filter sowie die
Abnahme „1 HVP + 3 UVs mit 15–30 Endelementen“ für Ziele `undefined`, `1.77`, `1.3` und
`1.85` mit Gesamt-Seitenverhältnis 1,1–2,0), das klassische ELK-Layout (Filter, Collapse,
Port-Detailgrade, Portbindung, ELK-Kantenlabels mit Platzreservierung und Tag-Pill-Fallback,
Schnittstellen-Overlay, Ringketten inkl. Mehrring-Anker und Ringkanten-Labels, integrierte
Komponenten, Automatik-Richtung, Leistung und Kollisionen auf dem 40-Raum-Datensatz),
Ortslayout (Container-Containment, Kabel, Filter, 240 Geräte) sowie der SVG-Renderer
(Struktur-Leisten mit Badge/Toggle, eigenständige Karten und keine `.node-container`,
Ringkette mit gleichwertigen Kanten, integrierte Zeilen, kompakte Kantenannotationen,
Chips, Geisterkarten, Ort-Container/Kabel, Platzhalter, Escaping, Geometrie-Erhalt beim
Umschalten von Symbolen/Overrides, Auswahlmarkierungen, keine externen URLs). Dazu
kommen M3-Tests für die Auswertungen (Kabelliste 214 Kabel / 2.395,5 m netto /
197,625 m Reserve / 2.593,125 m brutto, 41 Ringkanten, 2 Schnittstellenkanten;
Leistungsbilanz 36.000 W; Stückliste 215 Knoten / 26 Ports; Missing Symbols; IDS-light
inkl. synthetischer Sonderfälle und Manifest-Serialisierung), den `ProjectStore`
(ungültiger Entwurf behält letztes gültiges Projekt, YAML↔JSON-Konvertierung,
Beispieldaten wiederherstellen, Symbol-Upload/-Entfernung, Manifest-Export) sowie das
Tabellenmodell (Filter, stabile Sortierung mit `null` am Ende, Spalten/Zeilen). Dazu
kommen Tests für die Workbench-Kernlogik: Modell-Commands inklusive ID-Mustern,
Umbenennen mit Referenz-Nachführung, Gewerkwechsel-Kaskade, Kaskadenlöschung und
Ortsinvarianten, Projektvorschläge (Geräte, Symbole, Kabeltypen) und Befundzuordnung
sowie `ProjectStore`-Undo/Redo und ungültige Command-/Text-Entwürfe. Für das
Baustein-Minimum kommen Tests für leere Projekte, Metadaten-Validierung,
Orts-Kaskadenlöschung (inklusive Geräte-Nachfahren und Kanten) sowie
`ProjectStore`-Neuanlage, Import (gültig/ungültig, Formatübernahme, Undo) und
kanonischen Export hinzu. Die Definitions-Tests decken freie Gewerke/Knotentypen,
Legacy-Fallback, Materialisierung, CRUD- und Rollenregeln, `E_PARENT_ROLE`, Ringanker
über die Rolle `distribution` statt fester Typnamen, Farbableitung/Pills und den undo-fähigen
Beispieldaten-Import ab. Zusätzlich
wurde in Chromium per Browser-Smoke über alle Routen, Ansichten, Layout-Umschalter
(`Fläche 2D` / `Klassisch (ELK)`), Richtungssteuerung im ELK-Fallback, Overlay, Collapse,
Ortsansicht mit Kabeln und das Dashboard geprüft – gegen Dev-Server und statisches
`dist/` mit dem 40-Raum-Datensatz (23 Prüfungen, ohne Konsolenfehler/Exceptions).
Ein zweiter M3-Browser-Smoke deckt `#symbole` (Statusfilter, simulierter SVG-Upload,
Manifest-Export, Entfernen), `#berichte` (alle fünf Register, Gewerkefilter, Kennzahlen,
Qualitätschecks) und den Fallback auf `#technik/ELT` ab (42 Prüfungen). Ein
Workbench-Smoke prüft `#editor` mit 26 Prüfungen: Start im Arbeitsmodus mit Bäumen,
Tabellen und Inspector, Raum-/Geräte-/Kabel-/Port-Anlage, Inspector-Speichern,
abgelehnte Doppel-ID, Kabeltyp-Wiederverwendung, Tabellenfilter, Kaskadenlöschen mit
Undo/Redo, Befund-Klick mit Feld-Fokus, Quelltext-Reiter (gültig, ungültig mit
letztem gültigem Stand, Banner, Undo-Recovery), Formatwechsel und Wiederherstellen –
ohne Exceptions oder Konsolenfehler. Ein weiterer Smoke prüft das Baustein-Minimum mit
24 Prüfungen: Metadaten speichern, leeres Projekt mit Aufbau-Hinweis und Undo/Redo,
Ortsaufbau Gebäude → Geschoss → Raum mit Vorauswahl, Gewerkswechsel und gefilterter
Eltern-Picker in der Palette, Kaskadenlöschung mit Undo, YAML-/JSON-Export,
abgelehnter ungültiger Import und gültiger JSON-Import inklusive Quelltext-Reiter
und Undo. Ein Schema-Smoke (23 Prüfungen) prüft den leeren Start, die Schema-Verwaltung
(Gewerk/Knotentyp anlegen, Farbe/Palette, Doppel-ID, Rollenwechsel bei Kindern, Löschen
nur unbenutzter Definitionen, ungültige Hex-Farbe), Palette/Navigator/Inspector im eigenen
Gewerk und das Laden/Undo der Beispieldaten; ein zweiter Smoke (11 Prüfungen) prüft
Beispieldaten, GMA-Ring mit Inline-Farbe, Routenfallback, Ortsansicht, Berichte, Symbole,
Dashboard sowie Altprojekt-Import ohne `systems`/`node_types` mit Materialisierung. Ein dritter Schema-Smoke (20 Prüfungen, gegen Dev-Server und statisches `dist/`) deckt Standardsymbol/Attributdefinitionen am Knotentyp, typbasierte Knotenattribute inklusive „Weitere Attribute“, die dreiwertige Symbolquelle (erben/Override/kein Symbol), Typwechsel ohne Wertverlust, Schema-Export/-Import mit Konflikt-Ablehnung, „Neues Projekt mit Schema“ samt Undo sowie die Beispieldaten-Standardsymbole ab.

## Hinweise

- Das Manifest wird im Browser relativ geladen. Deshalb die App nicht per `file://` öffnen,
  sondern über einen lokalen Server.
- Schema v2 ist ein direkter Schnitt ohne v1-Altimport: `spaces` ersetzen `BLDG`/`LEVEL`-Knoten
  und `location_id` ersetzt das frühere Freitextfeld `room`.
- Workbench-Änderungen, Editor-Änderungen und Symbol-Uploads gelten sitzungsweit
  (In-Memory im `ProjectStore`, kein `localStorage`); „Meine Vorlagen“ leben nur in der
  aktuellen Sitzung. Dauerhaftes Sichern erfolgt bewusst über den Projekt-Export
  (YAML/JSON) im Projektpanel; Autosave ist nicht Teil des Baustein-Minimums.
- Es gibt keine fest eingebauten Betriebsmittel- oder Kabel-Kataloge: Die einzige
  kuratierte Quelle ist das Symbol-Manifest; Geräte-, Kabeltyp- und Namensvorschläge
  werden aus dem aktuellen Projekt abgeleitet.
- `norm_ref` in den Beispielsymbolen ist bewusst `null`: Es werden keine Normnummern erfunden;
  redaktionelle Verweise können später ergänzt werden.
- Nächste Schritte: Workbench-Phase 3 (Diagramm-Einbettung mit „Verbinden“-Modus,
  Ring-/Ketten-Generatoren), M3.5 (datengetriebenes Bündel-/Kanalrouting) und M4
  (SVG-/CSV-/GraphML-Exporte; YAML/JSON-Import/-Export ist mit dem
  Baustein-Minimum umgesetzt, das Deployment auf GitHub Pages ist live).
