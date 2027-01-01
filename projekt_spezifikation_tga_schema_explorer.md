# Projekt-Spezifikation: TGA-Schema-Explorer

Browserbasiertes Text-to-Diagramm- und Auswertungs-Werkzeug für attributierte Gebäudestrukturen (Hauptverteiler, Unterverteiler, Abzweigdosen, Endelemente) ohne 3D-Geometrie – gewerkeübergreifend. Gewerke (Label, Farbe) und Knotentypen (Label, Strukturrolle `distribution`/`field`, optionales ID-Präfix, optionale EN-81346-Klasse, optionales Standardsymbol und optionale Attributdefinitionen) sind frei und projektbezogen definierbar; die App startet mit leerem Schema, der bisherige Bestand (u. a. `ELT`, `GMA` mit `BMZ`, `GA`, `BRAND`) ist Beispieldaten bzw. Legacy-Fallback.

## 1. Ziel & Architektur

- **Einsatzszenario:** Statisches Web-Frontend für den Betrieb auf **Uberspace** (kein Datenbank-Zwang, keine externen Runtime-CDN-Abhängigkeiten).
- **Stack:** Vite + TypeScript (Vanilla), `elkjs` (`0.13.0`), YAML-Parser (`yaml`), JSON-Schema-Validierung (Ajv), CodeMirror 6 (lokal gebündelt), Unit-Tests mit Vitest.
- **Single Source of Truth:** Flat-Files (`project.yaml` / `project.json`) im Browser geladen und bearbeitet, optional mit `localStorage`-Autosave.
- **Nachhaltige Symbol-Bibliothek:** Trennung von Projektdaten und einem wachsenden, lokal gepflegten Symbol-Katalog (`public/symbols/manifest.json` + SVGs/PNGs).
- **Spätere Erweiterung (optional):** Kleines Backend über ein Uberspace Web-Backend, falls serverseitiges Speichern/Versionieren gewünscht ist.
- **Grundprinzipien der Domäne (ab M2.5):**
  - **Raum und Technik sind getrennt.** Die räumliche Struktur (Gebäude → Geschoss → Raum) liegt in `spaces`; die technische Struktur (`parent_id`) verbindet nur Betriebsmittel desselben Gewerks.
  - **Gewerke sind getrennt.** Jedes im Projekt definierte Gewerk (im Beispiel/Altbestand `ELT`, `GMA`, `GA`, `BRAND`, `COMMON`) ist ein eigenes System mit eigener Farbe; Geräte anderer Gewerke hängen nicht in fremden Verteilern. Übergänge heißen **Schnittstellen** und werden explizit modelliert.
  - **Schemata sind frei und projektbezogen.** Gewerke und Knotentypen sind kein fest verdrahteter Katalog: IDs sind technisch, Labels und Farben frei; die Strukturrolle `distribution`/`field` steuert, ob ein Typ Kinder tragen und als Ringanker bzw. Leistungsbilanz-Kandidat dienen darf. Der Startkatalog liefert nur Vorlagen. Knotentypen können ein Standardsymbol (`default_symbol`) und Attributdefinitionen (`attribute_defs`) tragen; Symbole bleiben am Knoten dreiwertig (erben, `null` = keins, Override). Schema-Dateien (`tga-schema-template`, Version 1) übertragen nur Gewerke und Knotentypen additiv; „Neues Projekt mit Schema“ übernimmt sie in ein leeres Projekt.
  - **Topologien ernst nehmen.** Offene Versorgungsbäume, geschlossene Ringe (z. B. Melderring) und Schnittstellen werden unterschieden und jeweils passend dargestellt.
  - **Zwei Sichtweisen auf dieselben Daten:** Technikansicht (je Gewerk) und Ortsansicht (nach Raum) sind getrennte Darstellungen, keine gemeinsame Container-Verschachtelung.

## 2. Datenmodell (Schema v2, Version 2.0)

Das Modell trennt **Räume** (`spaces`), **technische Knoten/Betriebsmittel** (`nodes` mit `location_id`), **Ports** (Anschlüsse/Abgangsbetriebsmittel direkt am Knoten) und **Kanten** (Kabel/Leitungen inkl. Schnittstellen und Ringen). Es orientiert sich bei den Attributen an Open-BIM-Konzepten (`Pset_*`, Typ-/Instanz-Trennung, IDS-ähnliche Pflichtfeld-Prüfung) sowie an der Kennzeichnungssystematik nach **DIN EN 81346**.

### 2.1 Beispiel-Struktur (`project.json`, Auszug)

```json
{
  "meta": {
    "project": "Beispielgebäude",
    "version": "2.0",
    "updated_at": "2026-12-26"
  },
  "systems": [
    { "id": "ELT", "label": "Elektrotechnik", "color": "#b45309" }
  ],
  "node_types": [
    {
      "id": "HVP",
      "label": "Hauptverteilung",
      "role": "distribution",
      "id_prefix": "HVP",
      "en81346_class": "A",
      "default_symbol": "elt.hvp"
    },
    {
      "id": "SOCKET",
      "label": "Steckdose",
      "role": "field",
      "id_prefix": "S",
      "en81346_class": "Q",
      "default_symbol": "elt.socket",
      "attribute_defs": [{ "key": "gangs", "label": "Steckplätze", "type": "number" }]
    }
  ],
  "spaces": [
    { "id": "BLDG-01", "kind": "building", "name": "Bürogebäude" },
    { "id": "EG", "kind": "floor", "parent_id": "BLDG-01", "name": "Erdgeschoss", "code": "EG" },
    { "id": "EG-01", "kind": "room", "parent_id": "EG", "name": "Technikraum EG", "code": "EG.01" }
  ],
  "nodes": [
    {
      "id": "HVP-01",
      "type": "HVP",
      "system": "ELT",
      "tag": "=ELT+EG.01-HVP01",
      "bmk": { "function": "ELT", "location": "EG.01", "product": "HVP01" },
      "location_id": "EG-01",
      "name": "Hauptverteilung",
      "ports": [
        {
          "id": "F1",
          "direction": "out",
          "device_type": "MCB",
          "label": "B25",
          "bmk_product": "F1",
          "symbol": "elt.mcb",
          "attrs": {
            "characteristic": "B",
            "rated_current_a": 25,
            "poles": 3,
            "terminal": "X1:1-3"
          }
        }
      ]
    },
    {
      "id": "Z-01",
      "parent_id": "HVP-01",
      "type": "METER",
      "system": "ELT",
      "tag": "=ELT+EG.01-P1",
      "location_id": "EG-01",
      "name": "Drehstromzähler",
      "symbol": "elt.meter"
    },
    {
      "id": "UV-EG-01",
      "type": "UV",
      "system": "ELT",
      "tag": "=ELT+EG.02-UV01",
      "location_id": "EG-02",
      "name": "Unterverteiler EG Nord",
      "symbol": "elt.uv",
      "power_w": 12000,
      "attrs": { "voltage_v": 400, "ip_rating": "IP54" },
      "bim_ref": { "ifc_pset": "Pset_DistributionBoardCommon" }
    },
    {
      "id": "BMZ-01",
      "type": "BMZ",
      "system": "GMA",
      "tag": "=GMA+EG.01-Z01",
      "location_id": "EG-01",
      "name": "Brandmeldezentrale",
      "symbol": "gma.bmz"
    }
  ],
  "edges": [
    {
      "id": "K-001",
      "from": "HVP-01",
      "from_port": "F1",
      "to": "UV-EG-01",
      "system": "ELT",
      "tag": "W-101",
      "cable_type": "NYM-J 5x16",
      "length_m": 14.5,
      "attrs": { "reserve_pct": 10 }
    },
    {
      "id": "K-501",
      "from": "BMZ-01",
      "to": "DET-EG-01",
      "system": "GMA",
      "role": "data",
      "ring_id": "L1",
      "tag": "W-501",
      "cable_type": "J-Y(St)Y 2x2x0.8",
      "length_m": 18.0
    },
    {
      "id": "K-401",
      "from": "HVP-01",
      "from_port": "F6",
      "to": "BMZ-01",
      "system": "ELT",
      "role": "supply",
      "tag": "W-901",
      "cable_type": "NYM-J 3x1.5",
      "length_m": 6.5
    }
  ]
}
```

Die Beispieldaten (`src/data/examples/project.yaml` / `project.json`) werden mit `node scripts/generate-example.mjs` aus einer Quelle erzeugt und umfassen ein **Bürogebäude mit 40 Räumen auf zwei Geschossen** sowie **5 explizite Gewerke und 12 explizite Knotentypen** (Rollen: `HVP`/`UV`/`SMGW`/`AD`/`CONTROLLER`/`BMZ` = `distribution`, `METER`/`SOCKET`/`SWITCH`/`LIGHT`/`SENSOR`/`DETECTOR` = `field`; die Leuchten hängen gemäß Rollenregel an `AD`, die Kanten `SW→L` bleiben unverändert): 43 `spaces` (1 Gebäude `BLDG-01`, 2 Geschosse `EG`/`OG`, 40 Räume `EG-01`…`EG-20` und `OG-01`…`OG-20` mit Codes `EG.01`…`OG.20`), **215 Geräte, 214 Kanten und 26 Ports**. Das **ELT-Feldszenario** steckt in `AD-OG-01` (Kind von `UV-OG-01`, Abgang F5 `MCB B16` mit `attrs.terminal: "X1:13-15"`): vier 3er-Steckdosen (`S-OG-03-1/2`, `S-OG-04-1/2`, `attrs.gangs: 3`, je zwei in Büro OG und Besprechung OG), zwei Schalter→Leuchte-Zweige (`SW-OG-03 → L-OG-03`, `SW-OG-04 → L-OG-04`). Alle 26 Beispielports sind gebündelte Abgangsports (`HVP-01` F1–F6: 4 × `MCB B25`, F5 `RCD 40A/0.03A`, F6 `MCB B10`; je `UV` F1–F5: je 5 × `MCB`; zusammen 25 × `MCB`, 1 × `RCD`) mit `attrs.terminal`; reine `TERMINAL`-/`FUSE`-Ports kommen in den Beispieldaten nicht vor. Ring `L1` ist ein geschlossener Melderring mit 41 Geräten/41 Kanten am `BMZ-01`; die GA umfasst `DDC-01` mit `SMGW-01`, acht Raumcontrollern (`CTRL-EG/OG-01..04`) und 16 Sensoren (26 Geräte / 25 Kanten).

### 2.2 Pflichtfelder, Hierarchie & DIN EN 81346-BMK-Logik

- **Räume (`spaces`):** `id`, `kind` (`building` | `floor` | `room`), `name`; optional `parent_id`, `code`, `attrs`. `spaces` und `nodes` dürfen leer sein (`[]`), damit ein leeres Projekt („Neues Projekt“, Version `0.1`, aktuelles Datum) schema-gültig ist; `meta.project`, `meta.version` und `meta.updated_at` (`JJJJ-MM-TT`, gültiges Kalenderdatum) bleiben Pflicht.
  - Strikt dreistufige Raumhierarchie: `building` hat kein `parent_id`; `floor` hängt unter einem `building`; `room` hängt unter einem `floor`. Fehlende, unbekannte oder falsch gekindete Eltern sowie Zyklen sind Fehler.
  - `code` dient als Kurzkennung in Diagrammen und BMK (z. B. `EG.01`); ohne `code` wird die Raum-ID verwendet.
- **Projektbezogene Definitionen (`systems`, `node_types`, optional im Altbestand):** `systems` ist eine Liste aus `{ id, label, color }` (ID technisch `^[A-Za-z][A-Za-z0-9_-]*$`, Label frei, Farbe `#rrggbb`), `node_types` eine Liste aus `{ id, label, role, id_prefix?, en81346_class? }` mit `role: 'distribution' | 'field'`. Katalog-Vorlagen (`src/data/node-type-catalog.json`, 15 Einträge inkl. `VERTEILER`, `STEUERUNG`, `FELDGERAET`) füllen nur das Anlegeformular. Fehlen die Felder in einer Altdatei, gelten die bisherigen 5 Gewerke bzw. 12 Typen als implizit; bereits im Altbestand als Elternteil verwendete Typen werden dabei automatisch als `distribution` behandelt und beim ersten Definitions-Edit materialisiert. Explizit leere Arrays bedeuten „keine Definitionen“ und sind der Zustand neuer leerer Projekte.
- **Knoten-Pflichtfelder (`nodes`, nur Betriebsmittel):** `id`, `type` (freier nichtleerer String, muss in `node_types` definiert sein), `system` (freier nichtleerer String, muss in `systems` definiert sein), `location_id`.
  - `location_id` muss auf einen Raum (`space.kind === 'room'`) verweisen. Räume sind keine technischen Knoten; `BLDG`/`LEVEL` sind keine Knotentypen mehr.
  - `tag`, `bmk`, `name`, `symbol`, `ports`, `power_w` und `bim_ref` sind optional. Fehlt `tag`, wird er aus der BMK abgeleitet (`=Funktion+Ort-Produkt`); die BMK-Vorschau wird nach denselben Regeln berechnet.
- **Technische Hierarchie (`parent_id`):** Nur innerhalb desselben Gewerks erlaubt (Eltern- und Kindknoten müssen dasselbe `system` haben). Der Elterntyp muss die Strukturrolle `distribution` haben; ein `field`-Typ darf keine Kinder tragen (`E_PARENT_ROLE`). Sie bildet Baugruppen ab (z. B. `Z-01` in `HVP-01`, Melder in `BMZ-01`), niemals Gebäude oder Geschosse. `parent_id` darf nicht auf sich selbst zeigen; Zyklen werden erkannt.
- **BMK-Struktur:** `bmk: { function, location, product }` bildet die Aspekte nach **DIN EN 81346** (`=Funktion`, `+Ort`, `-Produkt`) ab. Fallback: Funktion = `node.system`, Ort = `space.code` (bzw. Raum-ID), Produkt = `node.id`; explizites `bmk`/`tag` hat Vorrang. Tag und BMK werden in der Ansicht als `=Funktion+Ort-Produkt` gezeigt.
- **Referenz-Tabelle Kennbuchstaben (`src/data/en81346_classes.json`):** Mitgelieferte Nachschlagetabelle für gängige Kennbuchstaben (z. B. `A` Baugruppen/Systeme, `B` Sensoren/Umformer, `E` Beleuchtung/Strahler, `F` Schutzgeräte, `K` Relais/Schütze, `P` Zähler/Messgeräte, `Q` Starkstrom-Schaltgeräte, `T` Transformatoren, `W` Leitungen/Kabel, `X` Klemmen/Stecker). Welche optionale `en81346_class` ein Knotentyp erwartet, legt die Projektdefinition fest; der Startkatalog liefert Vorschläge, keine Pflichtzuordnung.
- **Optionale Ports am Knoten (`ports`):** Beschreiben Anschlussstellen oder Abgangsbetriebsmittel (z. B. `MCB`, `RCD`, `FUSE`, `TERMINAL`) mit `id`, `direction` (`in`/`out`/`inout`), `device_type`, knapper Anzeige-`label` (z. B. `B16`, `X1:3`), optionalem `bmk_product`, optionalem `symbol` und beliebigen `attrs`. Ein Port darf Gerät und Klemme bündeln (z. B. `F5`: `device_type: MCB`, `attrs.terminal: "X1:13-15"`); getrennte Klemmenports (`X1`, `X2`) bleiben optional – es besteht kein Doppelport-Zwang. Die Beispieldaten nutzen ausschließlich diese Bündelung; `TERMINAL` und `FUSE` bleiben schemaoptional. Port-IDs sind je Knoten eindeutig.
- **Kanten-Pflichtfelder (`edges`):** `id`, `from`, `to`, `system`, `cable_type`, `length_m`; optional `from_port`, `to_port`, `tag`, `role` (`power` | `data` | `supply` | `other`), `ring_id`, `attrs`.
  - `system` ist das Kabel-/Gewerkesystem und muss dem System des `from`-Knotens entsprechen. Eine Kante zwischen verschiedenen Gewerken ist eine **Schnittstelle** (Kabelsystem = abgehendes System); die Rolle sollte `supply` (oder eine passende Rolle) sein, fehlt sie, meldet die Validierung `W_INTERFACE_ROLE_MISSING`.
  - `from`/`to` müssen existieren (unbekannte Endpunkte sind Fehler); Selbstschlaufen (`from === to`) sind unzulässig. `from_port`/`to_port` müssen am jeweiligen Knoten existieren.
- **Ringe:** Alle Kanten eines geschlossenen Rings tragen dieselbe `ring_id` (z. B. `L1`). Regeln: alle Kanten des Rings im selben Gewerk, gültige Endpunkte, jeder Ringknoten hat Grad 2, der Ring ist zusammenhängend, mindestens 2 Kanten, keine Selbstschlaufen. Alle Ringkanten sind gleichwertige Leitungen; die Traversierungsreihenfolge ab Anker dient nur der kompakten Darstellung und zeichnet keine Kante aus. Ein gültiger Ring erzeugt den Hinweis `I_RING_VALID`; ein nicht als Ring markierter Versorgungszyklus die Warnung `W_UNMARKED_CYCLE` (Daten-/Meshtopologien bleiben davon unberührt). Ringe werden im Layout als Ringkette dargestellt (siehe 4.1); Ringe mit externen Verbindungen oder nicht einfache/geschlossene Zyklen fallen auf das reguläre ELK-Routing zurück.
- **Weitere Prüfungen:** Definitionsfehler (`E_DUPLICATE_SYSTEM_ID`, `E_DUPLICATE_NODE_TYPE_ID`, `E_UNKNOWN_SYSTEM`, `E_UNKNOWN_NODE_TYPE`, `E_UNKNOWN_EN_CLASS`, `E_PARENT_ROLE`), doppelte Knoten-/Raum-IDs, doppelte Tags/BMKs, BMK-/Klassenkonflikte, unbekannte Symbol-IDs, fehlende Pflichtattribute, Zyklen in der technischen `parent_id`-Hierarchie.
- **Gewerke-Profile (optional/validierbar):** z. B. `ELT` (`power_w`), `GMA` (`loop`, `address`), `GA` (`datapoint_id`).

### 2.3 Wachsende Symbol-Bibliothek (`symbols/manifest.json`)

Symbole sind **reine Informations-Icons** innerhalb von Knoten- oder Port-Boxen – sie ersetzen keinen Schaltplan und benötigen **keine pixelgenauen Kanten-Ankerpunkte**. Das Layout bleibt dadurch vollständig robust.

```json
{
  "version": "1.0",
  "symbols": [
    {
      "id": "elt.mcb",
      "system": "ELT",
      "label": "Leitungsschutzschalter",
      "en81346_class": "F",
      "norm_ref": null,
      "file": "en60617/elt.mcb.svg",
      "format": "svg",
      "status": "present",
      "license": "custom/own"
    },
    {
      "id": "gma.smoke_detector",
      "system": "GMA",
      "label": "Rauchmelder",
      "en81346_class": "B",
      "norm_ref": null,
      "file": null,
      "format": "svg",
      "status": "missing",
      "license": null
    }
  ]
}
```

- **Bestand (M2.5):** 19 Manifest-Einträge: 17 vorhandene lokale SVGs (neu: `elt.ad` Abzweigdose und `elt.light` Leuchte), 2 bewusst fehlende (`gma.smoke_detector`, `ga.sensor`), 3 ungenutzte Symbole (`elt.mccb`, `elt.fuse`, `elt.terminal`).
- **Kein Erfinden von Normnummern:** `norm_ref` ist ein redaktionelles Metadatum für verifizierte Verweise aus den eigenen Normenunterlagen und in den Beispieldaten bewusst `null`.
- **Platzhalter-Logik (First-Class-Feature):** Fehlt eine Symbol-Datei (`status: "missing"` oder Ladefehler), rendert das Tool einen gut erkennbaren **textlichen Platzhalter** (gestrichelter Rahmen im Icon-Slot mit BMK-Kennbuchstaben und Kurzlabel/Tooltip, z. B. `TODO: -B / Rauchmelder`), statt leer zu bleiben oder abzustürzen.
- **Stückweiser Aufwuchs:** Fehlende SVGs/PNGs lassen sich schrittweise über den Datei-Ordner (`symbols/`) ergänzen oder direkt im Browser-Tab „Symbole“ zuweisen und als aktualisiertes Manifest herunterladen.

## 3. Kernfunktionen

### 3.1 Ansichten & UI (M2/M2.5)

- **Kopfzeile:** Ansichtsschalter **Technik / Ort**, Validierungs-Badge und Button **„Daten & Prüfung“**.
- **Technikansicht (`#technik/<GEWERK>`):**
  - Register für alle im Projekt definierten Gewerke mit Geräte-/Kabelzahlen und Hinweisen zu ausgehenden Schnittstellen; leere Gewerke zeigen einen Hinweis mit Filter-Reset. In einem Projekt ohne Gewerke erscheint ein Hinweis auf die Schema-Verwaltung im Editor.
  - Links: Einstellungen (Symbole, Kantenbeschriftung, Schnittstellen-Overlay), Port-Details (`Voll`/`Punkt`/`Aus`), **Layout-Umschalter** (`Fläche 2D` Standard / `Klassisch (ELK)` Fallback), Layout-Richtung (`Auto`/`↓ Vertikal`/`→ Horizontal`, nur im ELK-Fallback sichtbar), Elementtyp-Filter, Gruppen-Zuklappen, Filter-Reset, Symbolhinweis.
  - Mitte: SVG-Canvas (Pan & Zoom, `Einpassen`, `1:1`) mit deterministischem **Flächenlayout** des aktiven Gewerks (Standard) bzw. klassischem ELK-Layered-Fallback. Keine Gebäude-Container; Raumkennungen stehen als Untertitel an den Karten. Im Flächenlayout gibt es **keine sichtbare Verschachtelung**: Jede Karte (`HVP`, `UV`, `AD`, `SWITCH`, `BMZ`, …) ist eine eigenständige Karte in Normalgröße, Gruppen existieren nur als unsichtbare, räumlich wirksame Bereiche mit Ankerkarte oben links.
  - Karten zeigen BMK/Tag, Name, Typ/Raum, Symbol bzw. Platzhalter, Ports mit Label/Mini-Symbol und Schnittstellen-Badges (`→ GMA · BMZ-01`). Strukturkarten tragen in Fläche 2D am Kartenfuß eine Struktur-Leiste mit Badge (`N Elemente`) und Zuklapp-Schalter; die Portleiste sitzt unten mittig (24 px Reserve, auf- und zugeklappt). Ein Klick auf ein Badge wechselt ins Zielgewerk und wählt den Gegenknoten aus.
  - **Schnittstellen-Overlay:** blendet Geisterkarten der Gegenstellen (gestrichelt, mit `↗ Gewerk · Raum`) und gestrichelte Schnittstellenkanten ein; Klick auf eine Geisterkarte wechselt ins andere Gewerk. In Fläche 2D stehen die Geisterkarten in einer äußeren Gruppe „Schnittstellen“ rechts neben dem Wurzelbereich.
  - **Ringe:** geschlossene, einfach verbundene Ringe werden in jedem Gewerk und mit jedem Knotentyp als **Ringkette** dargestellt: Der Ankerknoten (bevorzugt ein Knoten der Strukturrolle `distribution`, im Beispiel `BMZ`, sonst kleinste ID) ist eine eigenständige Karte oben links, die übrigen Ringgeräte liegen als Serpentinen-Raster im Ringblock innerhalb des unsichtbaren Bereichs des Ankers (im ELK-Fallback in einer Platzhalterbox; Beispieldaten: Ring `L1` mit 41 Geräten, davon 40 Melder). Alle Ringketten-Kanten sind gleichwertige Kanten (`kind: 'edge'`) mit normaler Linienstärke; nur die schließende Kante wird aus Routing-Gründen außen herumgeführt. Mehrere Ringe können sich denselben Anker teilen.
  - **Integrierte Komponenten:** Kantenlose, sichtbare Blattkinder werden als kompakte, auswählbare Zeile in ihrer Elternkarte dargestellt (z. B. `Z-01` Drehstromzähler in `HVP-01`) statt als freie Karte im Layout zu schweben; die Elternkarte wächst um den Zeilenbereich, die Zeile verschwindet beim Zuklappen bzw. Herausfiltern.
  - Rechts: Inspektor mit Projektübersicht (Kennzahlen, sichtbare/ausgeblendete Elemente, Legende) bzw. Details zu Knoten, Port oder Kante inklusive Navigation (technische Kinder/Eltern, Schnittstellen-Sprunglinks, Ringkanten).
- **Ortsansicht (`#ort`):**
  - Deterministisches Raster **Gebäude → Geschoss → Raum** mit Geräten je Raum, eingefärbt nach Gewerk (Symbol/Platzhalter); keine Ports, standardmäßig **keine Kabel**.
  - Seitenleiste: Symbole, **Kabel anzeigen**, Gewerke-, Geschoss- und Elementtyp-Filter, Filter-Reset.
  - Mit Kabeln werden die Kanten orthogonal innerhalb der Container geführt (Schnittstellenkabel gestrichelt).
  - Geräte sind auswählbar; der Inspektor zeigt dieselben Knotendetails wie in der Technik.
- **Dashboard (`#diagnose`, „Daten & Prüfung“):**
  - Validierungsstatus und Befundliste (Schwere, Code, Meldung, Pfad), Kennzahlen (Geräte, Kanten, Ports, Räume/Spaces, Ringe, Schnittstellen, Symbole), Verteilung nach Gewerk.
  - Raumhierarchie aus `spaces` (mit Code und Gerätezahl), technische Strukturbäume je Gewerk, Kantentabelle (inkl. Rolle, Ring, Schnittstelle), Symbolbibliothek (Status, Verwendungen, Datei), BMK-Tabelle (Gerät, Typ, Raum, Tag, Tag-Quelle, BMK, Quelle, Klasse).
  - „← Zurück zum Diagramm“ führt zum aktiven bzw. ersten definierten Gewerk (im Beispiel `#technik/ELT`).
- **Bearbeitungs-Workbench (`#editor`, Phase 1+2 + Baustein-Minimum – umgesetzt):** Unter `#editor` liegt eine modellzentrierte Arbeitsfläche (Topbar, Toolbar, Navigator links, Tabellen/Quelltext Mitte, Inspector rechts, Befunde unten). Der `ProjectStore` führt ein kanonisches Arbeitsmodell (`currentModel`) und das letzte gültige Projekt (`validAnalysis`); Modelländerungen laufen als benannte, reine Commands (`src/domain/model-commands.ts`) mit Invarianten (eindeutige IDs, Raum-/Gewerksbezug, keine Zyklen, gültige Ports/Kabel) und schreiben den Quelltext im aktuellen Format neu. **Undo/Redo** (bis 100 Schritte) umfasst Commands und gültige Quelltext-Änderungen; fehlgeschlagene Commands melden ihren Grund und lassen Modell, Text und Historie unverändert. Das **Baustein-Minimum** ergänzt ein leeres Projekt, Projektpanel mit Metadaten und YAML/JSON-Import/-Export, kaskadierendes Löschen von Orten sowie die Gewerksauswahl in der Palette. Die **projektbezogene Schema-Verwaltung** (Gewerke mit Farbe, Knotentypen mit Rolle) und das Laden der Beispieldaten als undo-fähiger Schritt sind im Schema-Panel der Workbench umgesetzt. Details siehe 3.3.
- **Quelltext-Reiter (Expertenansicht, aus M3):** **CodeMirror 6** (lokal gebündelt, keine Laufzeit-CDN; `yaml`/`json`-Sprachmodus, `lintGutter` + Diagnostik aus den Validierungsbefunden) mit Format-Umschalter `YAML`/`JSON` (konvertiert den Quelltext), „Beispieldaten wiederherstellen“ und Statuszeile (gültig/ungültig, letztes gültiges Projekt bleibt aktiv). Live-Update ist debounct (300 ms); beim Wechsel in den Arbeitsmodus wird ein ausstehender Stand synchron übernommen. Änderungen gelten sitzungsweit über den `ProjectStore` (kein `localStorage`).
- **Tabellenansicht:** Umschalter `Knoten` / `Kanten` / `Ports` / `Spaces` mit Live-Zeilenzahlen, Volltextfilter über alle Spalten (UND-Verknüpfung der Suchbegriffe) und sortierbare Spaltenköpfe (numerisch, stabil, fehlende Werte ans Ende). Spalten u. a.: Knoten – ID, Gewerk, Typ, Name, BMK, Tag, Raum-Pfad, Leistung, Ports, Symbol; Kanten – ID, Gewerk, Von/Nach, Rolle, Ring, Schnittstelle, Kabeltyp, Länge, Reserve; Ports – Knoten, Port, Richtung, Gerätetyp, Label, Klemme, Symbol; Spaces – ID, Art, Name, Code, Pfad, Kinder.
- **Symbole (`#symbole`, M3):** Karten aller IDs aus `manifest.json` und Projekt mit Statusfilter `Alle`/`ok`/`missing`/`unused`, Gewerkefilter und Suche. Vorschau in Gewerkefarben (`currentColor`) als geladenes Asset oder `TODO`-Platzhalter mit EN-81346-Kennbuchstabe. Lokaler **SVG-/PNG-Upload** zu einer `missing`-ID (oder einem projektbekannten neuen Symbol) setzt das Asset in der Sitzung, aktualisiert Status und Verwendungen in Diagramm, Symbolen und Berichten und ist wieder entfernbar; **`manifest.json` herunterladen** exportiert das effektive, validierte Manifest deterministisch.
- **Berichte (`#berichte`, M3):** Gewerkefilter (`Alle Gewerke` oder einzeln) über fünf Register – **Kabelliste** (Summe `length_m` netto und inkl. Reservezuschlag `attrs.reserve_pct`, gruppiert nach Gewerk/Kabeltyp, Ring-/Schnittstellenkennzeichnung, Summenzeile), **Leistungsbilanz** (rekursive `power_w`-Summation entlang der Versorgungsbäume bis `HVP`/`UV`, Schnittstellenversorgung einbezogen), **Stückliste** (Knoten inkl. eingebauter Komponenten und Ports, gruppiert nach Gewerk, Raum-Pfad, `type`/`device_type`), **Missing Symbols** (Symbol-ID, `en81346_class`, Norm-Referenz, Verwendungszähler, Fundstellen) und **Qualitäts-Checks (IDS-light)** (doppelte Tags/BMKs, BMK-Kennbuchstabe vs. Typ/Gerätetyp, verwaiste Kanten, Pflichtattribute, Raum-/Systemkonflikte, unmarkierte Zyklen, fehlerhafte Ringe, Symbolprüfung). CSV-Exporte bleiben M4.
- **Routing:** `#technik/<GEWERK>` (zuletzt genutztes bzw. erstes definiertes Gewerk; im Beispiel `ELT`), `#ort`, `#editor`, `#symbole`, `#berichte`, `#diagnose`; `#diagram` und unbekannte Gewerke fallen auf das aktive/erste definierte Gewerk zurück (ohne definierte Gewerke: Hinweis). Routenwechsel aktualisieren den Hash ohne Seiten-Reload und ohne sichtbare Verschachtelung im Layout.

### 3.2 Ebenen- & Zweig-Steuerung

- **Filter:** Technik filtert nach Elementtypen (Trefferzahlen global); Ort filtert nach Gewerken, Geschossen und Elementtypen. Ausgefilterte Knoten und Kanten verschwinden sofort; die Seitenleiste zeigt Trefferzahlen, die Statuszeile ausgeblendete Elemente.
- **Collapse/Expand (Technik):** Komplexe Betriebsmittel (`HVP`, `UV`, `AD`, …) und Gruppen lassen sich zuklappen; eingebaute Kindknoten (inkl. integrierter Zeilen wie `Z-01`), der Bereich der Nachfahren und deren Kanten verschwinden, die Karte wird kompakt und zeigt einen Zähler (z. B. `UV-EG-01`: „35 Elemente eingeklappt“, `HVP-01`: „147 Elemente eingeklappt“). In Fläche 2D zeigt die Struktur-Leiste am Kartenfuß Badge (`N Elemente`) und Zuklapp-Schalter; zugeklappt erscheinen Aufklapp-Pfeil und Zähler. „Verteiler zuklappen“ / „Alles aufklappen“ in der Seitenleiste.
- **Port-Detailtiefe (Technik):** *Voll* (Label + Mini-Symbol), *Punkt* (12 × 12) oder *Aus* (Kanten enden direkt am Knoten). Ports behalten ihre reservierte Breite, damit „Symbole anzeigen“ ohne Verschiebung der Kanten schaltet. In Fläche 2D reserviert jede Karte mit Ports unten 24 px Portleiste (Ports mittig, auch zugeklappt); im ELK-Fallback sitzen Ports an der Kartenaußenkante. Ein Port bündelt Gerät und Klemme (z. B. `F5` mit `attrs.terminal`); die Beispieldaten nutzen nur solche gebündelten Abgangsports (26: 25 × `MCB`, 1 × `RCD`), getrennte Klemmenports (`X1`, `X2`) bleiben optional.
- **Layout-Richtung (Technik, nur ELK-Fallback):** `Auto` berechnet vertikale und horizontale Anordnung und wählt die für das aktuelle Seitenverhältnis der Zeichenfläche passendere; manuell `↓ Vertikal` oder `→ Horizontal`. In Fläche 2D ist die Richtungssteuerung ausgeblendet.
- **Kantenbeschriftung (Technik):** kompakte kartenlose Annotationen (Tag fett, darunter Kabeltyp · Länge) für alle sichtbaren Leitungen einschließlich Ringketten-Kanten (auch der schließenden Kante). In Fläche 2D werden volle Labels nur kollisionsfrei entlang des Pfads platziert (keine Überlappung mit Karten oder anderen vollen Labels, innerhalb des Kartenrahmens); sonst erscheint eine Tag-Pille mit Tooltip. Im ELK-Fallback reserviert ELK den Label-Platz. Umschalten der Beschriftung ist Teil des Layoutschlüssels und löst ein Relayout aus; in Fläche 2D bleibt die Kartengeometrie dabei unverändert. Kabeltyp und Länge stehen zusätzlich im Inspektor.

### 3.3 Bearbeitungs-Workbench (Phase 1+2 + Baustein-Minimum – umgesetzt)

- **Arbeitsmodell & Commands:** `src/domain/model-commands.ts` stellt reine Mutationen `addNode`/`updateNode`/`removeNode`, `addEdge`/`updateEdge`/`removeEdge`, `addPort`/`updatePort`/`removePort`, `addSpace`/`updateSpace`/`removeSpace`, `addSystem`/`updateSystem`/`removeSystem`, `addNodeType`/`updateNodeType`/`removeNodeType` sowie `createEmptyProject`, `updateProjectMeta`, `spaceDeletionImpact`/`removeSpaceCascade` mit `ModelCommandError` und ID-Vorschlägen (`suggestNodeId` aus `id_prefix`, `suggestEdgeId`, `suggestPortId`, `suggestSpaceId`) bereit. Definitions-Commands materialisieren zuerst implizite Legacy-Definitionen, prüfen eindeutige IDs, gültige Labels/Hex-Farben/Rollen/EN-81346-Klassen und schützen verwendete Definitionen sowie `field`-Typen mit Kindern vor Rollen- bzw. Löschänderungen. Invarianten: eindeutige IDs, Raum-Existenz und Raumart, Gewerkstreue der technischen Hierarchie inkl. Zyklusfreiheit, gültige Ports/Endpunkte, Kabeltyp und Länge ≥ 0. Umbenennen führt Kinder, Kabel und Portreferenzen nach; ein Gewerkwechsel verschiebt abgehende Kabel (`system`) und passt die Schnittstellenrolle (`supply`/`power`) an, wird aber bei Kindern im bisherigen Gewerk abgelehnt. Löschen eines Geräts entfernt Nachfahren und betroffene Kabel im Verbund. Für Orte gibt es den strikten Command `removeSpace` (nur ohne Inhalt) und die Workbench-Kaskade `removeSpaceCascade`: Sie entfernt den Unterbaum, alle Geräte in den betroffenen Räumen samt technischer Nachfahren (auch in anderen Räumen) und alle Kanten mit mindestens einem betroffenen Endpunkt. `spaceDeletionImpact` liefert den Umfang (Orte, Geräte, Kabel) für Hinweis und Button. `updateProjectMeta` validiert nichtleeren Projektnamen und Version sowie ein gültiges Kalenderdatum (`JJJJ-MM-TT`); leere Beschreibungen werden entfernt. Der Store validiert jede Transaktion, schreibt kanonisches YAML/JSON und pflegt Undo/Redo (100 Schritte).
- **Shell:** Topbar mit Gültigkeitsbadge, Toolbar (`Arbeiten`/`Quelltext`, `+ Gerät`, `+ Ort`, `+ Kabel`, `Projekt`, `↶`/`↷`, Status, Toast), Navigator links, Kontextfläche Mitte, Inspector rechts, Befunde-Panel unten. Tastatur: `⌘/Ctrl+Z` und `⇧⌘/Ctrl+Z` außerhalb von Eingabefeldern, `Enter`/`Leertaste` auf Tabellenzeilen.
- **Navigator:** `Orte` als Space-Baum (`buildSpaceTree`) mit Gerätezahl je Raum, `Technik` als Betriebsmittelbäume je Gewerk (`buildNodeTree`), Suche über ID/Name/Typ/Tag/Symbol, Zuklappen und Befund-Badges je Objekt. Im leeren Projekt zeigt der Ortsbaum einen Hinweis auf `+ Ort`; der Inspector begrüßt mit „Projekt aufbauen“ sowie den Aktionen „Schema verwalten“ (Gewerke/Knotentypen) und „Beispieldaten laden“. Der Technikbaum gruppiert nach den aufgelösten Projektgewerksdefinitionen inklusive Leer-Hinweis für definierte Gewerke ohne Geräte.
- **Orte aufbauen:** `+ Ort` leitet die Art aus Bestand bzw. Auswahl ab (leer → Gebäude, Gebäude → Geschoss, Geschoss → Raum) und wählt den passenden Elternteil sowie die nächste freie ID vor; ein Wechsel der Art setzt einen passenden Standard-Elternteil. ID-Vorschläge starten im leeren Projekt bei `01` (z. B. `G-01`, `F-01`, `R-01`, `HVP-01`, `K-01`); Knoten-IDs nutzen den `id_prefix` des gewählten Knotentyps, sonst Muster aus dem Projekt.
- **Inspector:** rollenbasierte Felder (*Bezeichner*, *Referenz*, *Katalog/Enum*, *Freitext*). Gerät: Identität (ID mit Umbenennung, Name mit Projekt-Vorschlägen, Typ, Gewerk, Symbol mit Vorschau aus Manifest/Sitzungs-Uploads, Tag inkl. abgeleitetem BMK, BMK-Overrides), Einordnung (Raum, technischer Elternteil gleichen Gewerks), Technik & Ports (Leistung, Portliste, Port anlegen), Verbindungen (abgehend/ankommend, „+ Kabel zu …“), Attributzeilen, Duplizieren, „Als Vorlage merken“, Löschen mit Kaskadenhinweis. Kabel: ID, Kabeltyp (Projektwerte + Freitext), Länge, Reserve (`attrs.reserve_pct`), Rolle, Ring-ID, Tag, Von/Nach, Ports, Hinweis und automatische `supply`-Vorbelegung bei Gewerkswechsel, Löschen. Ort: Art, Code, Name, Elternteil, Geräte/Unterorte, „+ Gerät hier“, „Kind anlegen“, Löschen mit angezeigtem Kaskadenumfang („Ort löschen (X Orte, Y Geräte, Z Kabel)“); die Löschung ist wie alle Workbench-Aktionen per Undo widerrufbar. Port: ID, Richtung, Gerätetyp, Label, Symbol, BMK-Produkt, Klemme, erwartete EN-81346-Klasse, Löschen.
- **Projektpanel:** Die Toolbar-Aktion **Projekt** öffnet im Inspector `.wb-project-panel` mit Metadatenformular (Projektname, Version, Stand, Beschreibung) und Projektdatei-Aktionen. **Neues leeres Projekt** ersetzt das Arbeitsmodell durch ein schema-gültiges leeres Projekt („Neues Projekt“, Version `0.1`, heutiges Datum; `systems: []`, `node_types: []`, `spaces`/`nodes`/`edges` leer) als ein Undo-Schritt. **Neues Projekt mit Schema** übernimmt die wirksamen Gewerke/Knotentypen (Legacy materialisiert) in ein leeres Projekt, ebenfalls ein Undo-Schritt. Die Toolbar-Aktionen **Schema** und **Beispieldaten** öffnen die Definitionsverwaltung bzw. laden den Beispieldatensatz als widerrufbaren Schritt. **Projekt importieren** liest eine YAML-/JSON-Datei vollständig, analysiert sie und ersetzt nur bei gültigem Projekt das Arbeitsmodell (ein Undo-Schritt, Formatübernahme, kanonischer Quelltext); ungültige Dateien lassen das Modell unverändert und zeigen die ersten Befunde im Panel (`#wb-project-import-error`) und als Toast. **Als YAML/JSON exportieren** lädt den kanonischen Quelltext des Arbeitsmodells (`formatProjectSource`) unter einem aus dem Projektnamen abgeleiteten Dateinamen herunter; bei Modellfehlern wird der Export mit Meldung abgebrochen.
- **Schemata verwalten (Gewerke & Knotentypen):** Das Schema-Panel im Inspector listet die aufgelösten Gewerke und Knotentypen. Gewerke: freie ID (nach Anlage unveränderlich), freies Label, Farbe per Hex oder Palette; Löschen nur ohne Knoten/Kanten im Projekt. Knotentypen: freie ID (unveränderlich), Label, Rolle `distribution`/`field`, optionales `id_prefix`, optionale `en81346_class`, optionales Standardsymbol (`default_symbol`, Manifest-ID mit Vorschau/Autovervollständigung) und optionale Attributdefinitionen (`attribute_defs` mit Schlüssel, Bezeichnung, Typ `text|number|boolean|choice`, optional Einheit bzw. Auswahlmöglichkeiten; Schlüssel je Typ eindeutig, `choice` braucht mindestens eine eindeutige Auswahl). Der Startkatalog (15 Vorlagen) füllt nur das Anlegeformular; Löschen nur unbenutzt; Rollenwechsel auf `field` wird bei vorhandenen Kindern abgelehnt. Farben werden inline als CSS-Variablen (`--sys`, `--sys-bg`, `--sys-soft`, `--sys-border`, `--sys-ink`) aus dem Hex-Wert abgeleitet; `.sys-<ID>` bleibt als Marker erhalten. Altprojekte ohne Felder zeigen einen Legacy-Hinweis und werden beim ersten Definitions-Edit materialisiert; als Elternteil genutzte Alt-Typen behalten `distribution`. Legacy-Typen erhalten keine neuen Standardsymbole/Attributdefinitionen. Alle Änderungen laufen als undo-fähige Commands über den `ProjectStore`.
- **Standardsymbol & Attributwerte am Knoten:** `resolveNodeSymbol(node, defs)` löst das wirksame Symbol zentral auf: `node.symbol === null` → ausdrücklich keins; nichtleerer String → Override; fehlend → `default_symbol` des Typs, sonst keins. Alle Konsumenten (Diagramm, Tabelle, Palette/Vorschläge, Symbolreferenzen, Reports, Validierung, Suche, Inspector, Upload-Defaults) verwenden dieses wirksame Symbol. Im Geräte-Inspector wählt die Symbolquelle zwischen Typ-Standard, eigenem Override und ausdrücklich keinem Symbol; die Symbolauswahl des Diagramms arbeitet weiterhin mit Sitzungs-Overrides auf Basis des Typ-Standards. Typbasierte Attributfelder werden passend zum Knotentyp dargestellt (Text, Zahl, Ja/Nein, Auswahl); nicht passende oder zusätzliche Werte bleiben unter „Weitere Attribute“ erhalten. Attributdefinitionen am Typ tragen keine Werte und kein Pflichtverhalten; ein Typwechsel oder das Entfernen einer Definition löscht keine Knotenwerte.
- **Schema exportieren/importieren:** `src/domain/schema-template.ts` definiert die portable Vorlage `{ kind: "tga-schema-template", version: 1, systems, node_types }` (validiert gegen `schema-template.schema.json`, inkl. Duplikat- und EN-Klassenprüfung). Der Export schreibt die wirksamen Definitionen als `schema-<projektname>.json`. Der Import ergänzt fehlende IDs additiv in einem Undo-Schritt; identische vorhandene Definitionen bleiben unverändert, jede abweichende Definition mit gleicher ID führt zur vollständigen Ablehnung mit `Schema-Konflikt: …`, das Arbeitsmodell bleibt unverändert. Die UI-Semantik von technischem Elternteil und Kabeln bleibt unangetastet.
- **Projektwissen (keine festen Kataloge):** `src/domain/suggestions.ts` leitet Gerätevorschläge (Typ + Gewerk + häufigstes Symbol + Beispielname), häufigstes Symbol je Typ, Kabeltypen und Namen ausschließlich aus dem aktuellen Projekt ab. Die Palette enthält eine Gewerksauswahl (alle im Projekt definierten Gewerke), die Knotentypen aus der Projektdefinition und einen auf dasselbe Gewerk gefilterten technischen Eltern-Picker; sie bietet „Wie im Projekt“, „Meine Vorlagen“ (Sitzungsspeicher, max. dedupliziert) und „Nach Typ“ im gewählten Gewerk. Vorschläge und Vorlagen richten die Palette auf ihr Gewerk aus und verwerfen unpassende Elternknoten; einzige kuratierte Quelle bleibt der Startkatalog für Vorlagen und das Symbol-Manifest.
- **Befunde:** Das Panel listet alle Befunde mit Schwere, Code, Meldung und Pfad/Zeile. `resolveIssueTarget` ordnet Befunde Objekten und Feldern zu: Klick selektiert Objekt, öffnet Inspector und fokussiert das Feld (`data-field`) bzw. springt bei Befunden ohne Objektbezug in den Quelltext. Ungültige Textentwürfe blockieren die Workbench nicht: Sie zeigt das Arbeitsmodell, ein Banner weist auf den ungültigen Entwurf hin; das Befund-Panel zeigt die Befunde des Entwurfs.
- **Nicht Bestandteil von Phase 1+2 / Baustein-Minimum:** Autosave, SVG-/CSV-/GraphML-Exporte, Diagramm-Einbettung mit „Verbinden“-Modus, Ring-/Ketten-Generatoren (Phase 3) und Stufe A (kompaktes Autor-YAML, zurückgestellt).

### 3.4 Symbole-Tab (Bibliotheks-Manager, M3 – umgesetzt)

- Kartenübersicht aller in `manifest.json` und im aktuellen Projekt referenzierten Symbol-IDs (19 im Beispiel: 14 `ok`, 2 `missing`, 3 `unused`) mit Statusfilter (`Alle`, `ok`, `missing`, `unused`), Gewerkefilter und Suche.
- Vorschau in den Gewerkefarben (`currentColor`) über `renderSymbolSlot` – geladenes SVG/PNG-Asset oder `TODO`-Platzhalter mit EN-81346-Kennbuchstabe; Metadaten (Gewerk, Klasse, Norm-Referenz, Verwendungszähler, Datei, Format).
- **Nachliefern im Browser:** Upload/Zuordnung einer lokalen `SVG`-/`PNG`-Datei zu einer `missing`-ID oder einem projektbekannten neuen Symbol, sofortige Vorschau und Nutzung im Canvas, Statuswechsel auf `ok`, Entfernen der Zuordnung sowie Download der aktualisierten, deterministisch serialisierten `manifest.json`. Zuordnungen gelten sitzungsweit über den `ProjectStore`.

### 3.5 Live-Auswertungen (Reports-Tab, M3 – umgesetzt)

- **Kabelliste (`buildCableList`):** Summe `length_m` netto und inkl. Reservezuschlag (`attrs.reserve_pct`, sonst 0 %) gruppiert nach `system` und `cable_type`, inklusive Ring- (Kanten mit `ring_id`) und Schnittstellenkennzeichnung (Rolle `supply`/Systemwechsel), Kennzahlen und Summenzeile. Beispieldaten: 214 Kabel, 2.395,5 m netto, 197,625 m Reserve, 2.593,125 m brutto, 41 Ringkanten, 2 Schnittstellenkanten.
- **Leistungsbilanz (`buildPowerBalance`):** Rekursive Summation von `power_w` entlang der Versorgungsbäume bis zu `UV` und `HVP`; Schnittstellenversorgung wird einbezogen (z. B. `BMZ-01` aus `HVP-01 (ELT)` über `K-401`). Kandidaten sind alle Knoten mit Strukturrolle `distribution`; Beispieldaten: 36.000 W, Wurzel `HVP-01`, 36 Zeilen (alle `distribution`-Knoten: HVP, 4 UV, 20 AD, BMZ, SMGW, 8 Controller, DDC).
- **Stückliste (`buildBillOfMaterials`):** Anzahl der Knoten (inkl. eingebauter Komponenten wie `Z-01`) sowie der Ports gruppiert nach `system`, Raum (`location_id`/`spaces`-Pfad) und `type`/`device_type`. Beispieldaten: 215 Knoten, 26 Ports.
- **Missing-Symbols-Report (`buildMissingSymbolsReport`):** Liste aller im Projekt genutzten Knoten/Ports, deren Symbol auf einen Platzhalter fällt oder deren Datei nicht geladen ist (mit `symbol`-ID, `en81346_class`, `norm_ref`, Verwendungszähler und Fundstellen). Nach Symbol-Upload verschwindet die ID aus dem Report.
- **Qualitäts-Checks (`buildIdsLightChecks`, IDS-light):** doppelte `tag`s/BMKs, BMK-Kennbuchstabe passt nicht zum `type`/`device_type`, verwaiste Kanten, fehlende Pflichtattribute, Raum-/Systemkonflikte, unmarkierte Zyklen, fehlerhafte Ringe sowie Symbolprüfung – je Kategorie mit Bestanden-/Befundstatus und Einzelauflistung. Beispieldaten: 0 Befunde.
- Alle Auswertungen sind reine Domänenfunktionen (`src/domain/reports.ts`), deterministisch und zusätzlich über den Gewerkefilter eingrenzbar.

### 3.6 Exporte (M4)

- Aktuell gefilterte Ansicht als **SVG** (referenzierte Symbole optional eingebettet, damit die Datei eigenständig bleibt)
- Auswertungstabellen & Missing-Symbols-Report als **CSV**
- Gesamt- oder Teilgraph als **GraphML**
- Projektdatei als **JSON** / **YAML** sowie aktualisiertes **`manifest.json`**

## 4. Layout-Regeln (`elkjs` + eigene Module)

### 4.1 Technikansicht

**Standard: Deterministisches Flächenlayout („Fläche 2D“, `aspect2d`)**

- **Grundprinzip:** Gleiche Daten ergeben exakt dieselben Positionen; die Reihenfolge ist stabil nach BMK/Tag bzw. `id` sortiert. **Alle Knoten (`HVP`, `UV`, `AD`, `SWITCH`, `BMZ`, …) sind eigenständige Karten in Normalgröße** und werden einheitlich über `renderTechnikNode` gerendert (Klasse `node-leaf`, Strukturkarten zusätzlich `node-leaf--structure`). Es gibt **keine sichtbare Verschachtelung** (keine `.node-container`, keine Karten in Karten). Fachliche Gruppen existieren nur als unsichtbare, rein räumlich wirksame `region`-Rahmen.
- **Unsichtbare Bereiche & Packung:** Jeder Strukturknoten mit sichtbaren Kindern oder Ringblock besitzt eine `region`: Ankerkarte **oben links**, Kinder bzw. Kindergruppen rechts oder darunter. `packGrid` packt mit fester Zellbreite/-höhe, prüft Spaltenzahlen `1…n` und bewertet die log-Abweichung vom Ziel-Seitenverhältnis (Tie-Break: kleinere Fläche, dann mehr Spalten); pro Region werden die Varianten „unter dem Anker“ und „neben dem Anker“ verglichen. Geschwisterbereiche überlappen sich nie; Nachfahren liegen vollständig im Bereich ihres sichtbaren Elternteils. Abstände: `ROOT_PAD = 28`, `GUTTER = 36` (Korridore für Leitungen), `REGION_PAD = 12`, `ROUTE_CLEARANCE = 10` (Lot-Stub-Länge und Mindestabstand zu Karten), `BEND_PENALTY = 40`, `MIN_SEGMENT_LENGTH = 10` (Mindestlänge jedes Segments), `ANCHOR_MARGIN = 12`, `ANCHOR_SPACING = 12`, `ROUTE_MIN_PARALLEL = 8`, `SOFT_OCCUPANCY_PENALTY = 8`, `SIDE_SELECTION_BEND_PENALTY = 80`, `SIDE_SELECTION_CANDIDATES = 6`, `SIDE_LOAD_PENALTY = 220`.
- **Ziel-Seitenverhältnis:** Automatisch `clamp(canvasAspect, 1.3, 1.85)` aus der Zeichenfläche, Fallback `1.414` bei ungültigem Wert. `targetAspectRatio` ist nur intern für Tests/Export vorgesehen, es gibt keinen UI-Regler. Abnahme: „1 HVP + 3 UVs mit je 15–30 Endelementen“ rendert ohne Überlappungen mit Gesamt-Seitenverhältnis zwischen `1,1` und `2,0` – geprüft für automatisches Ziel sowie `1.77`, `1.3` und `1.85`.
- **Kanten-Routing (globales Gassenraster):** Das Flächenlayout routet alle sichtbaren Kanten über das eigene Modul `lane-router.ts` statt über Bereichsportale. `buildLaneGrid` erzeugt ein globales orthogonales Raster aus den um `ROUTE_CLEARANCE` aufgeblähten Kartenkanten, Mittellinien der Korridore zwischen Karten (24–120 px Lücke, bis zu 4 Spuren mit ≥ 8 px Abstand), äußeren Randspuren und den Stub-Endpunkten aller Anschlüsse; **alle Karten sind Hindernisse**. Die Belegung (`addPathToOccupancy`) sperrt belegte Spuren inklusive `ROUTE_MIN_PARALLEL`-Puffer, sodass keine kollinearen Überlappungen und keine zu engen Parallelen entstehen. Der 4-Richtungs-A* (`createLaneRouter`) springt zwischen Knicken mindestens `MIN_SEGMENT_LENGTH`, bestraft Richtungswechsel mit `BEND_PENALTY`, bevorzugt Korridor-Mittellinien und bricht Kosten-Gleichstände deterministisch über Zustandsindizes. Die Seitenpaar-Auswahl (`selectSidePairs`) probiert je Kante bis zu `SIDE_SELECTION_CANDIDATES` Seitenkombinationen auf einem gemeinsamen Auswahlraster (mit gecachten Routenkosten, `SIDE_SELECTION_BEND_PENALTY = 80` und `SIDE_LOAD_PENALTY` bei Überlast einer Seite); feste Ports bleiben unverändert. `planAttachments` spreizt Mehrfachseiten nach Zielkoordinate mit mindestens 12 px Abstand, schützt feste Ports, richtet Einzelachsen auf den Gegenanschluss aus (0-Knick-Geradlinien) und setzt Lot-Stubs auf die aufgeblähte Hindernisgrenze (≥ 10 px, erste/letzte Segmente senkrecht). Routenreihenfolge: Ring-Öffnungs-/Schließkanten, Baumkanten, restliche Kanten, Overlay. Gelingt die harte Belegung nicht, folgt ein weicher Ausweichlauf (`SOFT_OCCUPANCY_PENALTY = 8`) und als Notfall `minSegment = 2`; auf den Beispieldaten (ELT 146, GMA 41, GA 25 Kanten) greift kein Fallback.
- **Routing-Qualität (Stufe 4, geprüft in `tests/routing.test.ts`):** Auf ELT/GMA/GA gilt: kein Segment näher als 1 px an einer Kartenkante außer dem eigenen Lot-Stub; erster/letzter Abschnitt senkrecht zur Karte bzw. vertikal am Port, Stub ≥ 8 px; keine kollinearen Überlappungen, Parallelenabstand ≥ 6 px; keine Segmente < 10 px; Detour-Faktor ≤ 1,4 gegen den kürzesten hindernisfreien orthogonalen Weg zwischen denselben Stub-Punkten; durchschnittliche Knickzahl ≤ 1,5; eindeutige Anschlusspunkte; Labels kollisionsfrei; deterministische Geometrie. Gemessen gegen den kürzesten hindernisfreien Weg zwischen denselben Stub-Punkten: ELT Ø 1,075 Knicke (Detour Ø 1,009, max 1,358), GMA Ø 0,024 (Detour 1,0), GA Ø 1,16 (Detour Ø 1,006, max 1,101). Öffnungs- und Schließkante des Ringblocks sowie Overlay-Kanten laufen über dasselbe Gassenraster; die inneren Ringkanten behalten ihre Ringgeometrie. Keine Kante durchquert eine fremde Karte.
- **Kartenmaße & Struktur-Leiste:** `measureNodeCard` berücksichtigt Titel, Untertitel, Symbol, volle Portbreite, ggf. Schnittstellen-Footer und integrierte Zeilen. Strukturkarten tragen am Kartenfuß eine **Struktur-Leiste** (`GROUP_BAR_HEIGHT = 28`) mit Badge („N Elemente“) und Zuklapp-Schalter (`data-action="toggle-collapse"`); darüber ggf. eingebettete Zeilen (z. B. `Z-01` in `HVP-01`), darunter der Schnittstellen-Footer. Karten mit Ports reservieren ganz unten **24 px Portleiste** (`PORT_BAR_HEIGHT`) – aufgeklappt wie zugeklappt; die Ports sitzen mittig. Beim Zuklappen verschwindet die `region` der Nachfahren samt Nachfahrenkarten und Kanten, die Karte wird kompakt und zeigt Aufklapp-Pfeil sowie „N Elemente eingeklappt“ (z. B. `HVP-01`: „147 Elemente eingeklappt“, `UV-EG-01`: „35 Elemente eingeklappt“).
- **Integrierte Komponenten:** Kantenlose, sichtbare Blattkinder (z. B. `Z-01` in `HVP-01`) werden nicht als eigene Karte geführt, sondern als anklickbare `data-node-id`-Zeile in der Elternkarte gerendert; die Elternkarte wächst entsprechend.
- **Schnittstellen:** Ausgehende/ankommende Badges stehen direkt an der Karte (unabhängig vom Overlay). Das Overlay legt eine äußere Gruppe `Schnittstellen` (`kind: 'interface'`) rechts neben den Wurzelbereich und platziert Geisterkarten der Gegenstellen darin; Overlay-Kanten sind gestrichelt, orthogonal und unbeschriftet.
- **Ringe:** `detectRings` prüft Grad 2, Zusammenhang und System; `layoutRingChain` legt die Ringkette mit Serpentinen-Raster an (Spaltenzahl per Aspekt-Suche `1…min(10, m)` gegen das begrenzte Canvas-Seitenverhältnis 0,8–2,4, sodass 30–50+ Melder kompakt umbrochen werden; Beispieldaten: Ring `L1` mit 41 Geräten, davon 40 Melder). Der Ankerknoten (bevorzugt ein Knoten mit Strukturrolle `distribution`, im Beispiel `BMZ`, sonst kleinste ID) bleibt eine Karte; im Flächenlayout liegt der Ringblock innerhalb des unsichtbaren Bereichs des Ankers. Alle Ringketten-Kanten sind normale Kanten (`kind: 'edge'`) ohne hervorgehobene Sonderrolle; die schließende Kante wird nur aus Routing-Gründen außen am Block entlanggeführt. Mehrere Ringe dürfen sich denselben Anker teilen. Ringe mit externen Verbindungen oder nicht einfache/geschlossene Zyklen fallen auf das reguläre Routing zurück.
- **Kantenbeschriftung:** Volle Labels (Tag fett, darunter Kabeltyp · Länge) werden entlang des orthogonalen Pfads über `labelCandidatesOnPath` platziert und nur akzeptiert, wenn sie weder Karten noch andere volle Labels überlappen und innerhalb des Kartenrahmens (12 px Rand) bleiben – so bläht kein einzelnes Label die Gesamt-Bounds auf. Ist kein voller Platz kollisionsfrei, erscheint eine kompakte Tag-Pille mit Tooltip. Ringketten-Kanten werden wie jede andere Leitung beschriftet. `labelBox`/`labelMode` werden gespeichert und von `computeBounds` einbezogen; nur Overlay-Kanten bleiben unbeschriftet. `showEdgeLabels` ist Teil der Layoutoptionen; das Umschalten löst ein Relayout aus, in Fläche 2D bleibt die Kartengeometrie dabei unverändert, reines Symbol-Ausblenden ist eine Render-Schicht.
- **Farbcodierung** nach `system` aus der Projektdefinition (`systems[].color`) inline über CSS-Variablen (`--sys`, `--sys-bg`, `--sys-soft`, `--sys-border`, `--sys-ink`). Das Symbol bzw. der Platzhalter sitzt in festem Info-Icon-Slot innerhalb der Karte; Port-Detailgrade ändern nur die Darstellung, nicht die reservierte Breite.

**Klassischer Fallback („Klassisch (ELK)“, `elk`)**

- **Flaches ELK-Layout je Gewerk:** `layered`, orthogonal (`elk.edgeRouting: ORTHOGONAL`), ohne Container für Gebäude/Geschosse/Räume; technische `parent_id`-Beziehungen dienen als Hierarchie-/Schichtinformation. Die Renderer-Ebene bleibt dieselbe kartenbasierte Darstellung ohne `.node-container`.
- **Richtung:** `DOWN` oder `RIGHT`; bei `Auto` werden beide Layouts berechnet und über einen Fit-Score (`layoutFitScore`) für das aktuelle Canvas-Seitenverhältnis verglichen. Die Richtungssteuerung (`Auto`/`↓ Vertikal`/`→ Horizontal`) ist nur in diesem Modus sichtbar.
- **Karten, Ports, Komponenten:** `measureNodeCard` und integrierte Zeilen wie oben; zugeklappte Karten wachsen passend zur Port-Zeile und zeigen einen Zähler. Abgangsbetriebsmittel sind kompakte `elkjs`-Ports an der Kartenaußenkante, Kanten docken am Port-Rand an. Integrierte Kinder sind keine ELK-Knoten, sondern Zeilen relativ zur Elternkarte.
- **Schnittstellen & Ringe:** Overlay-Kanten zu Geisterkarten werden als gestrichelte Kanten orthogonal geroutet; im ELK-Fallback liegen Ringblöcke als Platzhalterbox (`ring:<id>`, Dummy-ELK-Kante `ring-dummy:<id>`) im ELK-Graphen, der Anker bleibt im Graphen. Ringketten-Kanten bleiben gleichwertige `edge`-Kanten; die schließende Kante wird nur außen herumgeführt.
- **Kantenbeschriftung (ELK-Edge-Labels):** Reguläre sichtbare Kanten (auch im Ring-Fallback) erhalten im ELK-Graphen `labels: [{ id, text, width, height }]`; ELK reserviert den Platz (`elk.spacing.edgeLabel`, `elk.edgeLabels.placement: CENTER`). Zurückgelieferte Boxen werden gegen Karten, Ringboxen und andere volle Labels geprüft und als `full` gespeichert, sonst Tag-Pille am Pfadmittelpunkt. Ringketten-Kanten erhalten ihre Labels über `layoutRingChain` (bei `showEdgeLabels` mit größeren Kartenabständen); nur Overlay- und Ortskabel bleiben unbeschriftet.

### 4.2 Ortsansicht

- **Deterministisches Raster** ohne ELK: Geräte werden nach Raum gruppiert, Räume nach Geschoss, Geschosse nach Gebäude (Beispieldaten: 215 Geräte in 40 Räumen, 2 Geschossen und 1 Gebäude). Gerätekarten sind kompakt (164 × 56 px), Spaltenzahl je Raum richtet sich nach Geräteanzahl (1–3 einreihig, 4 als 2×2, 5–9 dreispaltig); Räume werden in Zeilen gepackt, die ein breiteres Querformat begünstigen.
- **Container:** Gebäude, Geschoss und Raum sind rein räumliche Container mit Kopfzeile (Name, Code, Anzahl Geschosse/Räume/Geräte). Alle Geräte liegen vollständig in ihrem Raum, Räume im Geschoss, Geschosse im Gebäude.
- **Kabel:** Nur bei **„Kabel anzeigen“** werden Projektkanten als orthogonale Leitungen (`router.ts`) um Geräte und Kopfzeilen herum geroutet und bleiben innerhalb der Container. Schnittstellenkabel erhalten eine gestrichelte Sonderklasse, Ringkabel die Ring-ID als Tooltip.
- **Filter:** Gewerke, Geschosse und Elementtypen blenden Geräte und zugehörige Kabel aus; leere Räume/Geschosse verschwinden aus dem Raster.

### 4.3 Leistung

- Layouts werden je Gewerk und Modus (`aspect2d`/`elk`) getrennt und inkrementell nach Optionen gecacht; interaktive Änderungen (Auswahl, Symbol-Override) lösen kein Relayout aus. Die Kantenbeschriftung ist Teil des Layouts und löst beim Umschalten ein Relayout aus; das reine Ein-/Ausblenden der Symbole bleibt eine Render-Schicht.
- Ziel: 300 Knoten / 400 Kanten in unter 2 Sekunden im Browser; Ortslayout mit 240 Geräten bleibt performant.
- Der 40-Raum-Datensatz (215 Geräte / 214 Kanten, ELT 148/146, GMA 41/41, GA 26/25, Ortsansicht mit 214 Kabeln) wird in Unit-Tests und Browser-Smoke auf Laufzeit, Label-Kollisionsfreiheit, Kartenüberlappung und Kartenquerung geprüft. Das Flächenlayout ist vollständig deterministisch (auch bei permutierter Eingabe); der orthogonale Router prüft Hindernisse über Blockierungsraster und Korridore, sodass auch die Ortsansicht mit 214 Kabeln interaktiv bleibt.

## 5. Meilensteine für den Coding Agent

1. **Meilenstein 1 (abgeschlossen):** Vite + TypeScript, Datenmodell + Validator (inkl. `bmk`-Logik, `en81346_classes.json`, `ports`-Block und `symbols/manifest.json`), Beispieldatensatz, Dashboard.
2. **Meilenstein 2 (abgeschlossen):** Interaktiver SVG-Renderer (ELK-Layout, Pan/Zoom, Inspektor, Filter, Collapse/Expand, kompakte Port-Darstellung, Info-Icon-Slot mit SVG/PNG-Rendering und klarem `TODO`-Platzhalter).
3. **Meilenstein 2.5 (abgeschlossen):** Schema v2 mit getrennten `spaces` und technischer Hierarchie; getrennte Gewerke-Ansichten mit Schnittstellen-Badges, Overlay und Sprungnavigation; **deterministisches Flächenlayout „Fläche 2D“ als Standard** (eigenständige Karten ohne sichtbare Verschachtelung, unsichtbare Bereiche mit Anker oben links, Korridor-Routing ohne Kartenquerung, kollisionsfreie Labels mit Tag-Pill-Fallback, automatisches Ziel-Seitenverhältnis `clamp(canvasAspect, 1.3, 1.85)`) sowie **Layout-Umschalter** auf klassisches ELK-Layered als Fallback (Richtungssteuerung nur dort); Ringe als Ringkette (mehrere Ringe je Anker, 30–50+ Melder) aus gleichwertigen Kanten; Port-Bündelung (Gerät + Klemme) ohne Doppelport-Zwang und ohne Klemmen-/Sicherungsports in den Beispieldaten (26 Ports: 25 × `MCB`, 1 × `RCD`), in Fläche 2D mit 24-px-Portleiste unten; Struktur-Leiste mit Badge/Toggle; integrierte, auswählbare Komponentenzeilen für kantenlose Kindknoten (z. B. `Z-01` in `HVP-01`); Ortsansicht Gebäude → Geschoss → Raum mit optionalen Kabeln; ELT-Feldszenario (Abzweigdose, 4× 3er-Steckdosen, zwei Schalter→Leuchte-Zweige, Typ `LIGHT`, Symbole `elt.ad`/`elt.light`); erweitertes Dashboard; **40-Raum-/2-Geschoss-Beispieldatensatz** (215 Geräte, 214 Kanten, 26 Ports, Ring `L1` mit 41 Geräten) inkl. Generator `scripts/generate-example.mjs`; **168 Unit-Tests** in 10 Dateien + Browser-Smoke (23 Prüfungen gegen Dev-Server und statisches `dist/`).
4. **Meilenstein 3 (abgeschlossen):** YAML/JSON-Editor mit Live-Update (CodeMirror 6 + `yaml`, debounct, Fehlerliste, letztes gültiges Projekt bleibt aktiv), Tabellen-Ansicht (Knoten/Kanten/Ports/Spaces filter- und sortierbar), **Symbole-Tab** (Status, Vorschau in Gewerkefarben, lokaler SVG-/PNG-Upload, Manifest-Export) und **Reports-Tab** (Kabelliste, Leistungsbilanz, Stückliste, Missing-Symbols-Report, IDS-light-Checks); Routen `#editor`, `#symbole`, `#berichte`; **192 Unit-Tests** in 13 Dateien, Browser-Smokes mit 23 + 42 Prüfungen. CSV-Exporte bleiben M4.
5. **Bearbeitungs-Workbench, Phase 1+2 + Baustein-Minimum (abgeschlossen):** Modell-Commands mit Invarianten und ID-Vorschlägen, Projekt-Vorschläge ohne feste Kataloge, modellzentrischer `ProjectStore` mit Undo/Redo, Workbench-Shell unter `#editor` (Orts-/Technikbaum, Tabellen, Inspector für Gerät/Kabel/Ort/Port/Projekt, Palette, Befunde-Panel mit Feld-Fokus), Quelltext-Reiter als Expertenansicht; **Baustein-Minimum** mit leerem Projekt, Projekt-Import/-Export (YAML/JSON), kaskadierender Ortslöschung, Metadatenpflege und Gewerksauswahl in der Palette; **214 Unit-Tests** in 14 Dateien, Workbench-Browser-Smoke mit 26 Prüfungen und Baustein-Minimum-Smoke mit 24 Prüfungen. Phase 3 (Diagramm-Einbettung, Ring-/Ketten-Generatoren) offen.
6. **Freie projektbezogene Schemata (abgeschlossen):** Gewerke (Label/Farbe) und Knotentypen (Label, Rolle `distribution`/`field`, `id_prefix`, `en81346_class`) als optionale Top-Level-Felder mit Legacy-Fallback; leeres Startprojekt (`systems: []`, `node_types: []`); Startkatalog mit 15 Vorlagen; Schema-Panel in der Workbench inklusive Farbpalette, Rollenregeln, Materialisierung von Altprojekten und undo-fähigem Beispieldaten-Laden; dynamische Palette/Navigator/Inspector/Berichte/Symbole/Dashboard; gewerksunabhängige Ringe mit Ankerpräferenz über die Rolle `distribution`; Inline-Gewerksfarben; **227 Unit-Tests** in 15 Dateien (inkl. `tests/definitions.test.ts`), Schema-Smoke mit 23 Prüfungen und Legacy-/Routen-Smoke mit 11 Prüfungen.
7. **Schema-Standardsymbol, Attributdefinitionen & Schema-Dateien (abgeschlossen):** `default_symbol` und `attribute_defs` an `node_types`, dreiwertiges `node.symbol` (`undefined`/`null`/String) mit zentraler Auflösung `resolveNodeSymbol`, typbasierte Attributfelder plus „Weitere Attribute“ ohne Wertverlust, Übernahme der Standardsymbole in die Beispieldaten (Overrides nur für `DETECTOR`/`CONTROLLER`), Schema-Vorlage `tga-schema-template` (Export/Import mit atomaren Konfliktfehlern) und „Neues Projekt mit Schema“; Legacy-Fallback ohne neue Standardsymbole/Attributdefinitionen; **245 Unit-Tests** in 16 Dateien (inkl. `tests/schema-template.test.ts`), Schema-Standards-Smoke mit 20 Prüfungen (Dev-Server und statisches `dist/`).
8. **Meilenstein 4:** Import/Export (JSON/YAML im Baustein-Minimum umgesetzt; eigenständiges `SVG` mit eingebetteten Symbolen, `CSV`, `GraphML` offen) und statischer Build (`/dist`, umgesetzt). **Deployment auf GitHub Pages** ist über `.github/workflows/deploy.yml` umgesetzt (Build, Tests, Pages-Artefakt) und unter `https://mstengel.github.io/Elektro-Schema-Editor/` erreichbar; Uberspace bleibt alternative Auslieferung des statischen `dist/`.

## 6. Akzeptanzkriterien

- 300 Knoten und 400 Kanten rendern im Browser in unter 2 Sekunden.
- Räumliche Struktur (`spaces`) und technische Hierarchie (`parent_id`) sind getrennt: In der Technikansicht gibt es keine Gebäude-Container; in der Ortsansicht liegen Geräte in ihrem Raum, Räume im Geschoss und Geschosse im Gebäude (Containment geprüft).
- Gewerke werden getrennt gelayoutet und dargestellt; Geräte anderer Gewerke erscheinen nicht als eingebaute Kinder in fremden Verteilern. Schnittstellen sind als Badges sichtbar, per Klick navigierbar und optional als Overlay mit Geisterkarten einblendbar.
- **Fläche 2D** ist das Standard-Techniklayout; **Klassisch (ELK)** bleibt als Fallback wählbar. In Fläche 2D sind alle Knoten eigenständige Karten in Normalgröße – keine Karten in Karten, keine `.node-container`; Gruppen existieren nur als unsichtbare, überlappungsfreie Bereiche mit Ankerkarte oben links, Nachfahren rechts/darunter. Der Aufbau ist deterministisch (identische Positionen bei gleichen und permutierten Daten), Strukturkarten tragen Badge („N Elemente“), Zuklapp-Schalter und ggf. Schnittstellen-Chips sowie eine 24-px-Portleiste unten (auch zugeklappt). Die Richtungssteuerung erscheint nur im ELK-Fallback.
- Das Abnahme-Szenario **1 HVP + 3 UVs mit je 15–30 Endelementen** rendert vollständig ohne Kartenüberlappung und ohne Kantenquerung fremder Karten mit einem Gesamt-Seitenverhältnis zwischen **1,1 und 2,0** – geprüft für automatisches Ziel sowie Ziel `1.77` (ebenso `1.3` und `1.85`). Kanten laufen orthogonal über das globale Gassenraster und docken mit Lot-Stubs an Ports bzw. Kartenrändern an; die Bounds umfassen Karten, Ports, Kanten, Labels und Gruppen.
- **Routing-Qualität:** Im Flächenlayout gilt für ELT, GMA und GA: keine kollinearen Überlappungen, Parallelenabstand ≥ 6 px, Mindestsegmente 10 px, Lot-Stubs ≥ 8 px, erster/letzter Abschnitt senkrecht, Wandabstand > 1 px außer Lot-Stub, Detour-Faktor ≤ 1,4 gegen den kürzesten hindernisfreien Weg zwischen den Stub-Punkten, durchschnittliche Knickzahl ≤ 1,5, eindeutige Anschlusspunkte, kollisionsfreie Labels und deterministische Routen (Test `tests/routing.test.ts`).
- **Freie Schemata:** Die App startet mit leerem Projekt; Gewerke und Knotentypen lassen sich mit freiem Label, Farbe bzw. Rolle (`distribution`/`field`) anlegen, ändern und nur unbenutzt löschen. Alte Projektdateien ohne `systems`/`node_types` bleiben über den Legacy-Fallback gültig (inkl. bereits als Elternteil genutzter Typen); ein Definitions-Edit materialisiert sie. Beispieldaten laden ist ein undo-fähiger Schritt. Ringe funktionieren in jedem Gewerk und mit jedem Knotentyp, die Ankerpräferenz hängt an der Rolle `distribution` statt an festen Typnamen.
- **Standardsymbole & Attributumfang:** Knotentypen können `default_symbol` und `attribute_defs` tragen; die wirksame Symbolauflösung ist dreiwertig (`undefined` erbt, `null` = keins, String = Override) und wird in Diagramm, Tabellen, Palette, Vorschlägen, Symbolreferenzen, Reports, Validierung und Inspector identisch verwendet. Attributwerte bleiben in `node.attrs`; Typwechsel oder entfernte Definitionen löschen keine Werte, nicht passende/extra Werte bleiben unter „Weitere Attribute“ sichtbar. Legacy-Typen erhalten keine Standardsymbole/Attributdefinitionen.
- **Schema-Dateien:** Export/Import nutzen `kind: "tga-schema-template"`, `version: 1`, `systems`, `node_types` (JSON-Schema-validiert). Importe sind additiv und undo-fähig; gleiche IDs mit abweichender Definition lehnen die gesamte Datei atomar ab. „Neues Projekt mit Schema“ übernimmt die wirksamen Definitionen in ein leeres Projekt. Technischer Elternteil und Kabel-UI bleiben unverändert.
- Geschlossene Ringe werden als Ringkette mit Ankerkarte und umbrochenem Serpentinen-Raster gerendert (in Fläche 2D im unsichtbaren Bereich des Ankers, im ELK-Fallback in einer Platzhalterbox); alle Ringketten-Kanten sind gleichwertige Kanten ohne hervorgehobene Sonderrolle (die schließende Kante wird nur geometrisch außen herumgeführt). Mehrere Ringe können sich einen Anker teilen, 30–50+ Melder pro Ring bleiben als Raster überschaubar; Ringe mit externen Verbindungen oder nicht einfache Zyklen fallen sicher auf das reguläre Routing zurück.
- Technische Kindknoten (`parent_id` auf `HVP`/`UV` usw.) werden räumlich in unsichtbaren Bereichen gruppiert, aber nicht als Karten ineinander verschachtelt; kantenlose sichtbare Blattkinder (z. B. `Z-01` in `HVP-01`) erscheinen als integrierte, auswählbare Zeile in der Elternkarte, statt frei zu schweben. Beim Zuklappen verschwinden der Bereich der Nachfahren, Kinder, integrierte Zeilen und Kanten; die Karte zeigt die Anzahl eingeklappter Elemente.
- Kanten mit `from_port`/`to_port` docken exakt am jeweiligen kompakten Port-Element an (in Fläche 2D unten mittig in der Portleiste). Ein Port darf Gerät und Klemme bündeln (z. B. `F5` mit `attrs.terminal`); die Beispieldaten nutzen ausschließlich gebündelte Abgangsports (26: 25 × `MCB`, 1 × `RCD`, alle mit `attrs.terminal`), getrennte Klemmenports bleiben optional.
- Die Beispieldaten decken ein Bürogebäude mit **40 Räumen auf 2 Geschossen** ab (43 `spaces`, 215 Geräte, 214 Kanten, 26 Ports); Layout, Renderer, Tests und Browser-Smoke belegen, dass Technik- (ELT 148/146, GMA 41/41, GA 26/25) und Ortsansicht (40 Räume, 214 Kabel) in dieser Größe ohne Konsolenfehler, Kartenüberlappung oder unbrauchbare Laufzeit funktionieren.
- Sichtbare Kanten der Technik tragen kompakte, zweizeilige Labels (Tag + Kabeltyp · Länge) für alle Leitungen einschließlich Ringketten-Kanten (GMA: 41 Labels). Volle Labels (`full`) werden nur kollisionsfrei platziert (weder auf Karten noch auf anderen vollen Labels, innerhalb der Layout-Bounds); ist kein voller Platz verfügbar, erscheint eine Tag-Pille (`tag`) mit Tooltip. Nur Overlay- und Ortskabel bleiben unbeschriftet. Umschalten der Kantenbeschriftung relayoutet, Symbol-Ausblenden nicht.
- Die Beispieldaten decken das ELT-Feldszenario ab: gebündelter Abgang `F5` (`MCB B16` mit Klemme `X1:13-15`) an `AD-OG-01`, Steckdosen aus vier 3er-Steckdosen (`S-OG-03-1/2`, `S-OG-04-1/2`), zwei Schalter→Leuchte-Zweige (`SW-OG-03 → L-OG-03`, `SW-OG-04 → L-OG-04`) sowie der Knotentyp `LIGHT` mit den lokalen Symbolen `elt.ad` und `elt.light`.
- Fehlende Symbole führen niemals zu Darstellungsfehlern, sondern zu einem erkennbaren Platzhalter (mit BMK-Kennbuchstaben/Kurztext) und erscheinen im Missing-Symbols-Report.
- Symbole lassen sich global ein-/ausblenden, ohne dass sich Kantenverbindungen verschieben.
- Die Ortsansicht zeigt standardmäßig keine Kabel; mit „Kabel anzeigen“ bleiben alle Kabel innerhalb der Container und werden bei Filterwechsel korrekt aktualisiert.
- Filter- und Collapse-Aktionen aktualisieren Graph und Auswertungen ohne Seiten-Reload; `#technik/<GEWERK>`, `#ort` und `#diagnose` sind direkt aufrufbar.
- Kabelsummen, Stücklisten (inkl. Ports) und Leistungsbilanzen stimmen exakt mit den zugrunde liegenden Daten überein.
- Keine externen Runtime-CDN- oder Cloud-Abhängigkeiten; der Produktionsbuild läuft als statisches Verzeichnis (Uberspace).
