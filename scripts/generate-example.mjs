#!/usr/bin/env node
/**
 * Erzeugt die Beispieldaten (`project.yaml` im Outliner-Format und
 * `project.json` im kanonischen flachen Format) für das Bürogebäude mit
 * 40 Räumen auf zwei Geschossen.
 *
 * Aufruf im Projektverzeichnis:
 *   node scripts/generate-example.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import YAML from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(ROOT, 'src/data/examples');
const UPDATED_AT = '2026-12-26';

const meta = {
  project: 'Beispielgebäude',
  version: '2.0',
  updated_at: UPDATED_AT,
  description:
    'Beispieldaten: Bürogebäude mit 40 Räumen auf zwei Geschossen. ELT: HVP mit ' +
    'Drehstromzähler, vier Unterverteilern, 20 Abzweigdosen und je Raum Steckdose, ' +
    'Schalter und Leuchte (inkl. Feldszenario mit vier 3er-Steckdosen und zwei ' +
    'Leuchtenzweigen). GMA: BMZ mit geschlossenem Melderring aus 40 Meldern. ' +
    'GA: DDC-Station mit SMGW, acht Raumcontrollern und 16 Sensoren. ' +
    'Versorgungsschnittstellen ELT → GMA und ELT → GA.',
};

const catalog = JSON.parse(
  readFileSync(resolve(ROOT, 'src/data/node-type-catalog.json'), 'utf8'),
);
const nodeType = (id) => {
  const entry = catalog.types.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`Knotentyp-Vorlage ${id} fehlt`);
  return structuredClone(entry);
};

const systems = [
  { id: 'ELT', label: 'Elektrotechnik', color: '#b45309' },
  { id: 'GMA', label: 'Gefahrenmeldeanlage', color: '#b91c1c' },
  { id: 'GA', label: 'Gebäudeautomation', color: '#0f766e' },
  { id: 'BRAND', label: 'Brandschutz', color: '#6d28d9' },
  { id: 'COMMON', label: 'Allgemein', color: '#475569' },
];
const nodeTypes = [
  'HVP', 'UV', 'METER', 'SMGW', 'AD', 'SOCKET',
  'SWITCH', 'LIGHT', 'SENSOR', 'CONTROLLER', 'DETECTOR', 'BMZ',
].map(nodeType);

// ---------------------------------------------------------------------------
// Räume: 2 Geschosse × 20 Räume = 40 Räume
// ---------------------------------------------------------------------------
const FLOOR_DEFS = [
  {
    id: 'EG',
    name: 'Erdgeschoss',
    rooms: [
      ['EG-01', 'Technikraum EG'],
      ['EG-02', 'Flur EG Nord'],
      ['EG-03', 'Büro EG 01'],
      ['EG-04', 'Flur EG Süd'],
      ['EG-05', 'Teeküche EG'],
      ['EG-06', 'Empfang'],
      ['EG-07', 'Kopierraum EG'],
      ['EG-08', 'Besprechung EG A'],
      ['EG-09', 'Besprechung EG B'],
      ['EG-10', 'Büro EG 02'],
      ['EG-11', 'Büro EG 03'],
      ['EG-12', 'Büro EG 04'],
      ['EG-13', 'Büro EG 05'],
      ['EG-14', 'Büro EG 06'],
      ['EG-15', 'Büro EG 07'],
      ['EG-16', 'Büro EG 08'],
      ['EG-17', 'Büro EG 09'],
      ['EG-18', 'Büro EG 10'],
      ['EG-19', 'Büro EG 11'],
      ['EG-20', 'Büro EG 12'],
    ],
  },
  {
    id: 'OG',
    name: 'Obergeschoss',
    rooms: [
      ['OG-01', 'Technikraum OG'],
      ['OG-02', 'Flur OG Nord'],
      ['OG-03', 'Büro OG'],
      ['OG-04', 'Besprechung OG'],
      ['OG-05', 'Flur OG Süd'],
      ['OG-06', 'Teeküche OG'],
      ['OG-07', 'Besprechung OG 2'],
      ['OG-08', 'Besprechung OG 3'],
      ['OG-09', 'Büro OG 02'],
      ['OG-10', 'Büro OG 03'],
      ['OG-11', 'Büro OG 04'],
      ['OG-12', 'Büro OG 05'],
      ['OG-13', 'Büro OG 06'],
      ['OG-14', 'Büro OG 07'],
      ['OG-15', 'Büro OG 08'],
      ['OG-16', 'Büro OG 09'],
      ['OG-17', 'Büro OG 10'],
      ['OG-18', 'Büro OG 11'],
      ['OG-19', 'Büro OG 12'],
      ['OG-20', 'Büro OG 13'],
    ],
  },
];

const rooms = new Map();
for (const floor of FLOOR_DEFS) {
  for (const [id, name] of floor.rooms) {
    rooms.set(id, {
      id,
      floor: floor.id,
      number: Number(id.slice(-2)),
      name,
      code: `${floor.id}.${id.slice(-2)}`,
    });
  }
}
const room = (id) => {
  const value = rooms.get(id);
  if (!value) throw new Error(`Unbekannter Raum ${id}`);
  return value;
};

// ---------------------------------------------------------------------------
// Kanten-/Tag-Zähler
// ---------------------------------------------------------------------------
let edgeSerial = { power: 200, data: 500, ga: 600, supply: 400 };
const edges = [];
const usedEdgeIds = new Set();
const usedEdgeTags = new Set();

function addEdge({ id, from, to, from_port, system, role, ring_id, tag, cable_type, length_m, attrs }) {
  if (usedEdgeIds.has(id)) throw new Error(`Doppelte Kanten-ID ${id}`);
  if (usedEdgeTags.has(tag)) throw new Error(`Doppelter Kanten-Tag ${tag}`);
  usedEdgeIds.add(id);
  usedEdgeTags.add(tag);
  const edge = { id, from };
  if (from_port) edge.from_port = from_port;
  edge.to = to;
  edge.system = system;
  if (role) edge.role = role;
  if (ring_id) edge.ring_id = ring_id;
  edge.tag = tag;
  edge.cable_type = cable_type;
  edge.length_m = Math.round(length_m * 10) / 10;
  if (attrs) edge.attrs = attrs;
  edges.push(edge);
}

function nextPowerEdge() {
  edgeSerial.power += 1;
  const n = edgeSerial.power;
  return { id: `K-${n}`, tag: `W-${n + 100}` };
}

// ---------------------------------------------------------------------------
// ELT: HVP, Zähler, 4 UV, 20 Abzweigdosen, Raumgeräte
// ---------------------------------------------------------------------------
function mcbPort(id, label, rated, terminal) {
  return {
    id,
    direction: 'out',
    device_type: 'MCB',
    label,
    bmk_product: id,
    symbol: 'elt.mcb',
    attrs: { characteristic: 'B', rated_current_a: rated, poles: 3, terminal },
  };
}

const hvpPorts = [
  mcbPort('F1', 'B25', 25, 'X1:1-3'),
  mcbPort('F2', 'B25', 25, 'X1:4-6'),
  mcbPort('F3', 'B25', 25, 'X1:7-9'),
  mcbPort('F4', 'B25', 25, 'X1:10-12'),
  {
    id: 'F5',
    direction: 'out',
    device_type: 'RCD',
    label: '40A/0.03A',
    bmk_product: 'F5',
    symbol: 'elt.rcd',
    attrs: { rated_current_a: 40, residual_current_ma: 30, poles: 4, terminal: 'X1:13-16' },
  },
  mcbPort('F6', 'B10', 10, 'X1:17-19'),
];

const uvPortLabels = [
  ['F1', 'B16', 16],
  ['F2', 'B16', 16],
  ['F3', 'B13', 13],
  ['F4', 'B16', 16],
  ['F5', 'B16', 16],
];
function uvPorts() {
  return uvPortLabels.map(([id, label, rated], index) =>
    mcbPort(id, label, rated, `X1:${index * 3 + 1}-${index * 3 + 3}`),
  );
}

const UV_DEFS = [
  { id: 'UV-EG-01', floor: 'EG', part: 1, location: 'EG-02', name: 'Unterverteiler EG Nord', product: 'UV01' },
  { id: 'UV-EG-02', floor: 'EG', part: 2, location: 'EG-04', name: 'Unterverteiler EG Süd', product: 'UV02' },
  { id: 'UV-OG-01', floor: 'OG', part: 1, location: 'OG-02', name: 'Unterverteiler OG Nord', product: 'UV03' },
  { id: 'UV-OG-02', floor: 'OG', part: 2, location: 'OG-05', name: 'Unterverteiler OG Süd', product: 'UV04' },
];

const embedded = (node) => node;

function deviceNode({ id, type, system, location, name, symbol, attrs, children }) {
  const node = { id, type, system, location_id: location, name };
  if (symbol) node.symbol = symbol;
  if (attrs) node.attrs = attrs;
  if (children && children.length > 0) node.children = children;
  return node;
}

const SPECIAL = { floor: 'OG', rooms: [3, 4] };
function isSpecialRoom(floorId, number) {
  return floorId === SPECIAL.floor && SPECIAL.rooms.includes(number);
}

/** Erzeugt die Geräte eines normalen Raums (S, SW mit Kind L) unter einer Abzweigdose. */
function normalRoomChildren(floorId, number) {
  const r = room(`${floorId}-${String(number).padStart(2, '0')}`);
  const suffix = String(number).padStart(2, '0');
  return [
    deviceNode({
      id: `S-${floorId}-${suffix}`,
      type: 'SOCKET',
      system: 'ELT',
      location: r.id,
      name: `Steckdose ${r.name}`,
    }),
    deviceNode({
      id: `SW-${floorId}-${suffix}`,
      type: 'SWITCH',
      system: 'ELT',
      location: r.id,
      name: `Lichtschalter ${r.name}`,
    }),
    deviceNode({
      id: `L-${floorId}-${suffix}`,
      type: 'LIGHT',
      system: 'ELT',
      location: r.id,
      name: `Leuchte ${r.name}`,
    }),
  ];
}

/** Feldszenario: vier 3er-Steckdosen in Reihe und zwei Schalter→Leuchte-Zweige. */
function specialRoomChildren() {
  const buero = room('OG-03');
  const besprechung = room('OG-04');
  const socket = (id, r, label) =>
    deviceNode({
      id,
      type: 'SOCKET',
      system: 'ELT',
      location: r.id,
      name: `3er-Steckdose ${r.name} ${label}`,
      attrs: { gangs: 3 },
    });
  const switchWithLight = (id, lightId, r) => [
    deviceNode({
      id,
      type: 'SWITCH',
      system: 'ELT',
      location: r.id,
      name: `Lichtschalter ${r.name}`,
    }),
    deviceNode({
      id: lightId,
      type: 'LIGHT',
      system: 'ELT',
      location: r.id,
      name: `Leuchte ${r.name}`,
    }),
  ];
  return {
    buero,
    besprechung,
    children: [
      socket('S-OG-03-1', buero, '1'),
      socket('S-OG-03-2', buero, '2'),
      socket('S-OG-04-1', besprechung, '1'),
      socket('S-OG-04-2', besprechung, '2'),
      ...switchWithLight('SW-OG-03', 'L-OG-03', buero),
      ...switchWithLight('SW-OG-04', 'L-OG-04', besprechung),
    ],
  };
}

// Abzweigdosen-Zuordnung: je UV fünf Abzweigdosen, jede versorgt zwei Räume.
const AD_LAYOUT = {
  'UV-EG-01': [
    ['AD-EG-01', 'EG-01', [1, 2]],
    ['AD-EG-02', 'EG-03', [3, 4]],
    ['AD-EG-03', 'EG-05', [5, 6]],
    ['AD-EG-04', 'EG-07', [7, 8]],
    ['AD-EG-05', 'EG-09', [9, 10]],
  ],
  'UV-EG-02': [
    ['AD-EG-06', 'EG-11', [11, 12]],
    ['AD-EG-07', 'EG-13', [13, 14]],
    ['AD-EG-08', 'EG-15', [15, 16]],
    ['AD-EG-09', 'EG-17', [17, 18]],
    ['AD-EG-10', 'EG-19', [19, 20]],
  ],
  'UV-OG-01': [
    ['AD-OG-02', 'OG-01', [1, 2]],
    ['AD-OG-03', 'OG-05', [5, 6]],
    ['AD-OG-04', 'OG-07', [7, 8]],
    ['AD-OG-05', 'OG-09', [9, 10]],
    // Das Feldszenario hängt bewusst am kombinierten F5-Abgang.
    ['AD-OG-01', 'OG-02', [3, 4]],
  ],
  'UV-OG-02': [
    ['AD-OG-06', 'OG-11', [11, 12]],
    ['AD-OG-07', 'OG-13', [13, 14]],
    ['AD-OG-08', 'OG-15', [15, 16]],
    ['AD-OG-09', 'OG-17', [17, 18]],
    ['AD-OG-10', 'OG-19', [19, 20]],
  ],
};

let powerLengthIndex = 0;
function nextPowerLength() {
  const values = [4.0, 5.5, 6.5, 7.0, 8.5, 9.5, 10.5, 11.0, 12.5, 13.0];
  const value = values[powerLengthIndex % values.length];
  powerLengthIndex += 1;
  return value;
}

function addPowerEdge(from, to, fromPort, attrs = { reserve_pct: 15 }) {
  const serial = nextPowerEdge();
  addEdge({
    id: serial.id,
    from,
    to,
    from_port: fromPort,
    system: 'ELT',
    role: 'power',
    tag: serial.tag,
    cable_type: 'NYM-J 3x1.5',
    length_m: nextPowerLength(),
    attrs,
  });
}

const uvNodes = [];
const uvByFloor = { EG: [], OG: [] };
for (const def of UV_DEFS) {
  const adNodes = [];
  const ads = AD_LAYOUT[def.id];
  ads.forEach(([adId, adLocation, roomNumbers], index) => {
    let children;
    if (adId === 'AD-OG-01') {
      children = specialRoomChildren().children;
    } else {
      children = roomNumbers.flatMap((number) => normalRoomChildren(def.floor, number));
    }
    const adName =
      adId === 'AD-OG-01'
        ? 'Abzweigdose Feldverteilung OG'
        : `Abzweigdose ${def.floor} ${String(roomNumbers[0]).padStart(2, '0')}/${String(roomNumbers[1]).padStart(2, '0')}`;
    const adNode = deviceNode({
      id: adId,
      type: 'AD',
      system: 'ELT',
      location: adLocation,
      name: adName,
      attrs: { enclosure: 'IP54' },
      children,
    });
    adNodes.push(adNode);

    // UV → AD (Port F1…F5)
    addPowerEdge(def.id, adId, `F${index + 1}`, { reserve_pct: 15 });

    // AD → Raumgeräte
    if (adId === 'AD-OG-01') {
      addPowerEdge(adId, 'S-OG-03-1');
      addPowerEdge('S-OG-03-1', 'S-OG-03-2');
      addPowerEdge('S-OG-03-2', 'S-OG-04-1');
      addPowerEdge('S-OG-04-1', 'S-OG-04-2');
      addPowerEdge(adId, 'SW-OG-03');
      addPowerEdge('SW-OG-03', 'L-OG-03');
      addPowerEdge(adId, 'SW-OG-04');
      addPowerEdge('SW-OG-04', 'L-OG-04');
    } else {
      for (const number of roomNumbers) {
        const suffix = String(number).padStart(2, '0');
        addPowerEdge(adId, `S-${def.floor}-${suffix}`);
        addPowerEdge(adId, `SW-${def.floor}-${suffix}`);
        addPowerEdge(`SW-${def.floor}-${suffix}`, `L-${def.floor}-${suffix}`);
      }
    }
  });

  const roomZero = def.part === 1 ? 1 : 11;
  const uvNode = {
    id: def.id,
    type: 'UV',
    system: 'ELT',
    location_id: def.location,
    name: def.name,
    tag: `=ELT+${room(def.location).code}-${def.product}`,
    bmk: { function: 'ELT', location: room(def.location).code, product: def.product },
    power_w: 9000,
    attrs: { voltage_v: 400, ip_rating: 'IP54' },
    bim_ref: { ifc_pset: 'Pset_DistributionBoardCommon' },
    ports: uvPorts(),
    children: adNodes,
  };
  void roomZero;
  uvNodes.push(uvNode);
  uvByFloor[def.floor].push(uvNode);
}

const hvpNode = {
  id: 'HVP-01',
  type: 'HVP',
  system: 'ELT',
  location_id: 'EG-01',
  name: 'Hauptverteilung',
  tag: '=ELT+EG.01-HVP01',
  bmk: { function: 'ELT', location: 'EG.01', product: 'HVP01' },
  ports: hvpPorts,
  children: [
    {
      id: 'Z-01',
      type: 'METER',
      system: 'ELT',
      location_id: 'EG-01',
      name: 'Drehstromzähler',
      tag: '=ELT+EG.01-P1',
      bmk: { function: 'ELT', location: 'EG.01', product: 'P1' },
      attrs: { meter_type: 'Drehstrom' },
    },
    ...uvNodes,
  ],
};

// HVP → UV (F1…F4). F5 (RCD) und F6 (MCB B10) sind Versorgungsschnittstellen.
addEdge({
  id: 'K-001', from: 'HVP-01', from_port: 'F1', to: 'UV-EG-01', system: 'ELT', role: 'power',
  tag: 'W-101', cable_type: 'NYM-J 5x16', length_m: 14.5, attrs: { reserve_pct: 10 },
});
addEdge({
  id: 'K-002', from: 'HVP-01', from_port: 'F2', to: 'UV-EG-02', system: 'ELT', role: 'power',
  tag: 'W-102', cable_type: 'NYM-J 5x16', length_m: 19.0, attrs: { reserve_pct: 10 },
});
addEdge({
  id: 'K-003', from: 'HVP-01', from_port: 'F3', to: 'UV-OG-01', system: 'ELT', role: 'power',
  tag: 'W-103', cable_type: 'NYM-J 5x16', length_m: 38.0, attrs: { reserve_pct: 10 },
});
addEdge({
  id: 'K-004', from: 'HVP-01', from_port: 'F4', to: 'UV-OG-02', system: 'ELT', role: 'power',
  tag: 'W-104', cable_type: 'NYM-J 5x16', length_m: 42.5, attrs: { reserve_pct: 10 },
});

// ---------------------------------------------------------------------------
// GMA: BMZ + geschlossener Ring aus 40 Meldern (einer je Raum)
// ---------------------------------------------------------------------------
const HEAT_ROOMS = new Set(['EG-01', 'EG-05', 'OG-01', 'OG-06']);
const detectorNodes = [];
for (const floor of FLOOR_DEFS) {
  for (const [roomId, roomName] of floor.rooms) {
    const suffix = roomId.slice(-2);
    const isHeat = HEAT_ROOMS.has(roomId);
    detectorNodes.push({
      id: `DET-${floor.id}-${suffix}`,
      type: 'DETECTOR',
      system: 'GMA',
      location_id: roomId,
      name: `${isHeat ? 'Wärmemelder' : 'Rauchmelder'} ${roomName}`,
      symbol: isHeat ? 'gma.heat_detector' : 'gma.smoke_detector',
    });
  }
}

const bmzNode = {
  id: 'BMZ-01',
  type: 'BMZ',
  system: 'GMA',
  location_id: 'EG-01',
  name: 'Brandmeldezentrale',
  tag: '=GMA+EG.01-Z01',
  bmk: { function: 'GMA', location: 'EG.01', product: 'Z01' },
  children: detectorNodes,
};

const ringOrder = ['BMZ-01', ...detectorNodes.map((node) => node.id)];
const ringLengths = [18.0, 12.5, 9.0, 21.0, 11.5, 13.0, 19.5, 10.0, 14.5, 16.0];
for (let index = 0; index < ringOrder.length; index += 1) {
  const from = ringOrder[index];
  const to = ringOrder[(index + 1) % ringOrder.length];
  const serial = 501 + index;
  addEdge({
    id: `K-${serial}`,
    from,
    to,
    system: 'GMA',
    role: 'data',
    ring_id: 'L1',
    tag: `W-${serial}`,
    cable_type: 'J-Y(St)Y 2x2x0.8',
    length_m: ringLengths[index % ringLengths.length] + (index >= 20 ? 2.5 : 0),
  });
}

// ---------------------------------------------------------------------------
// GA: DDC, SMGW, 8 Raumcontroller, 16 Sensoren
// ---------------------------------------------------------------------------
const controllerNodes = [];
const controllerDefs = [];
for (const floor of FLOOR_DEFS) {
  for (let zone = 1; zone <= 4; zone += 1) {
    const start = (zone - 1) * 5 + 1;
    const roomIds = Array.from({ length: 5 }, (_, offset) =>
      `${floor.id}-${String(start + offset).padStart(2, '0')}`,
    );
    const ctrlId = `CTRL-${floor.id}-${String(zone).padStart(2, '0')}`;
    const sensorStart = (zone - 1) * 2 + 1;
    const sensorTempId = `SENSOR-${floor.id}-${String(sensorStart).padStart(2, '0')}`;
    const sensorCo2Id = `SENSOR-${floor.id}-${String(sensorStart + 1).padStart(2, '0')}`;
    const tempRoom = room(roomIds[1]);
    const co2Room = room(roomIds[4]);
    const ctrl = deviceNode({
      id: ctrlId,
      type: 'CONTROLLER',
      system: 'GA',
      location: roomIds[0],
      name: `Raumcontroller ${floor.id} Zone ${zone}`,
      symbol: 'ga.controller',
      children: [
        deviceNode({
          id: sensorTempId,
          type: 'SENSOR',
          system: 'GA',
          location: tempRoom.id,
          name: `Raumtemperatursensor ${tempRoom.name}`,
        }),
        deviceNode({
          id: sensorCo2Id,
          type: 'SENSOR',
          system: 'GA',
          location: co2Room.id,
          name: `CO2-Sensor ${co2Room.name}`,
        }),
      ],
    });
    controllerNodes.push(ctrl);
    controllerDefs.push({ floor: floor.id, zone, ctrlId, sensorTempId, sensorCo2Id });
  }
}

const ddcNode = {
  id: 'DDC-01',
  type: 'CONTROLLER',
  system: 'GA',
  location_id: 'EG-01',
  name: 'Gebäudeleittechnik-Station (DDC)',
  tag: '=GA+EG.01-DDC01',
  bmk: { function: 'GA', location: 'EG.01', product: 'DDC01' },
  symbol: 'ga.ddc',
  children: [
    {
      id: 'SMGW-01',
      type: 'SMGW',
      system: 'GA',
      location_id: 'EG-01',
      name: 'Smart-Meter-Gateway',
      tag: '=GA+EG.01-GW1',
      bmk: { function: 'GA', location: 'EG.01', product: 'GW1' },
    },
    ...controllerNodes,
  ],
};

// GA-Kanten: DDC → SMGW/CTRL, CTRL → Sensoren.
addEdge({
  id: 'K-601', from: 'DDC-01', to: 'SMGW-01', system: 'GA', role: 'data',
  tag: 'W-601', cable_type: 'Cat.7 S/FTP', length_m: 3.0,
});
const ctrlDistances = [8.0, 14.5, 22.0, 27.5, 31.0, 36.5, 41.0, 46.5];
controllerDefs.forEach((def, index) => {
  addEdge({
    id: `K-${602 + index}`,
    from: 'DDC-01',
    to: def.ctrlId,
    system: 'GA',
    role: 'data',
    tag: `W-${602 + index}`,
    cable_type: 'Cat.7 S/FTP',
    length_m: ctrlDistances[index],
  });
});
let sensorEdge = 610;
const sensorLengths = [6.5, 7.0, 8.0, 9.5, 5.5, 6.0, 7.5, 8.5, 10.0, 11.0, 12.5, 13.0, 9.0, 10.5, 11.5, 12.0];
let sensorLengthIndex = 0;
for (const def of controllerDefs) {
  for (const sensorId of [def.sensorTempId, def.sensorCo2Id]) {
    addEdge({
      id: `K-${sensorEdge}`,
      from: def.ctrlId,
      to: sensorId,
      system: 'GA',
      role: 'data',
      tag: `W-${sensorEdge}`,
      cable_type: 'LiYCY 2x2x0.8',
      length_m: sensorLengths[sensorLengthIndex % sensorLengths.length],
    });
    sensorEdge += 1;
    sensorLengthIndex += 1;
  }
}

// ---------------------------------------------------------------------------
// Versorgungsschnittstellen ELT → GMA/GA (Kabel gehören zum abgehenden ELT)
// ---------------------------------------------------------------------------
addEdge({
  id: 'K-401', from: 'HVP-01', from_port: 'F6', to: 'BMZ-01', system: 'ELT', role: 'supply',
  tag: 'W-901', cable_type: 'NYM-J 3x1.5', length_m: 6.5,
});
addEdge({
  id: 'K-402', from: 'HVP-01', from_port: 'F5', to: 'DDC-01', system: 'ELT', role: 'supply',
  tag: 'W-902', cable_type: 'NYM-J 3x1.5', length_m: 5.0,
});

// ---------------------------------------------------------------------------
// Räumliche Hierarchie (Outliner) und kanonisches flaches Projekt
// ---------------------------------------------------------------------------
const roomsByFloor = new Map(FLOOR_DEFS.map((floor) => [floor.id, []]));
for (const floor of FLOOR_DEFS) {
  for (const [id, name] of floor.rooms) {
    roomsByFloor.get(floor.id).push({ id, kind: 'room', name, code: room(id).code });
  }
}
const nestedSpaces = [
  {
    id: 'BLDG-01',
    kind: 'building',
    name: 'Bürogebäude',
    children: FLOOR_DEFS.map((floor) => ({
      id: floor.id,
      kind: 'floor',
      name: floor.name,
      code: floor.id,
      children: roomsByFloor.get(floor.id),
    })),
  },
];

const nestedNodes = [hvpNode, bmzNode, ddcNode];

function flattenSpaces(items) {
  const flat = [];
  const visit = (item, parentId) => {
    const { children, ...rest } = item;
    const next = { ...rest };
    if (parentId !== undefined) next.parent_id = parentId;
    flat.push(next);
    for (const child of children ?? []) visit(child, item.id);
  };
  for (const item of items) visit(item, undefined);
  return flat;
}

function flattenNodes(items) {
  const flat = [];
  const visit = (item, parentId) => {
    const { children, ...rest } = item;
    const next = { ...rest };
    if (parentId !== undefined) next.parent_id = parentId;
    flat.push(next);
    for (const child of children ?? []) visit(child, item.id);
  };
  for (const item of items) visit(item, undefined);
  return flat;
}

const flatNodes = flattenNodes(nestedNodes);

const flatProject = {
  meta,
  systems,
  node_types: nodeTypes,
  spaces: flattenSpaces(nestedSpaces),
  nodes: flatNodes,
  edges,
};

const yamlDocument = { meta, systems, node_types: nodeTypes, spaces: nestedSpaces, nodes: nestedNodes, edges };
const yamlText = YAML.stringify(yamlDocument, {
  lineWidth: 0,
  indent: 2,
  blockQuote: false,
});
const jsonText = `${JSON.stringify(flatProject, null, 2)}\n`;

writeFileSync(resolve(OUT_DIR, 'project.yaml'), yamlText);
writeFileSync(resolve(OUT_DIR, 'project.json'), jsonText);

console.log(
  `Beispieldaten erzeugt: ${flatProject.spaces.length} Spaces, ${flatProject.nodes.length} Knoten, ` +
    `${flatProject.edges.length} Kanten, ` +
    `${flatProject.nodes.reduce((sum, node) => sum + (node.ports?.length ?? 0), 0)} Ports.`,
);
