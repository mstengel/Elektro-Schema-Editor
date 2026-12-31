import { describe, expect, it } from 'vitest';
import projectJson from '../src/data/examples/project.json';
import manifestJson from '../public/symbols/manifest.json';
import {
  buildBillOfMaterials,
  buildCableList,
  buildIdsLightChecks,
  buildMissingSymbolsReport,
  buildPowerBalance,
  serializeManifest,
} from '../src/domain/reports';
import { validateSymbolManifest } from '../src/domain/symbols';
import type { Project } from '../src/domain/types';

const project = projectJson as unknown as Project;
const manifest = validateSymbolManifest(manifestJson).manifest!;

describe('M3-Auswertungen: Beispieldaten', () => {
  it('erstellt die Kabelliste nach Gewerk und Kabeltyp inkl. Reserve, Ringen und Schnittstellen', () => {
    const report = buildCableList(project);
    expect(report.rows.map((row) => [row.system, row.cableType, row.count, row.ringEdgeCount, row.interfaceEdgeCount])).toEqual([
      ['ELT', 'NYM-J 3x1.5', 144, 0, 2],
      ['ELT', 'NYM-J 5x16', 4, 0, 0],
      ['GMA', 'J-Y(St)Y 2x2x0.8', 41, 41, 0],
      ['GA', 'Cat.7 S/FTP', 9, 0, 0],
      ['GA', 'LiYCY 2x2x0.8', 16, 0, 0],
    ]);
    const first = report.rows[0]!;
    expect(first.netLengthM).toBeCloseTo(1253, 6);
    expect(first.reserveLengthM).toBeCloseTo(186.225, 6);
    expect(first.grossLengthM).toBeCloseTo(1439.225, 6);
    expect(first.edgeIds).toHaveLength(144);
    expect(first.edgeIds).toContain('K-401');
    expect(first.edgeIds).toContain('K-402');
    expect(report.totals.count).toBe(214);
    expect(report.totals.netLengthM).toBeCloseTo(2395.5, 6);
    expect(report.totals.reserveLengthM).toBeCloseTo(197.625, 6);
    expect(report.totals.grossLengthM).toBeCloseTo(2593.125, 6);
    expect(report.totals.ringEdgeCount).toBe(41);
    expect(report.totals.interfaceEdgeCount).toBe(2);
  });

  it('summiert die Leistung rekursiv über Versorgungsbäume inkl. Schnittstellenversorgung', () => {
    const report = buildPowerBalance(project);
    expect(report.totalPowerW).toBe(36000);
    expect(report.rootCount).toBe(1);
    // Alle verteilenden Knotentypen (Rolle distribution) erscheinen als
    // Kandidaten: HVP, 4 UV und 20 AD in ELT, BMZ in GMA, SMGW/Controller/DDC in GA.
    expect(report.rows).toHaveLength(36);
    const row = (id: string) => {
      const found = report.rows.find((entry) => entry.nodeId === id);
      expect(found, id).toBeDefined();
      return [found!.ownPowerW, found!.aggregatePowerW];
    };
    expect(row('HVP-01')).toEqual([0, 36000]);
    for (const uvId of ['UV-EG-01', 'UV-EG-02', 'UV-OG-01', 'UV-OG-02']) {
      expect(row(uvId)).toEqual([9000, 9000]);
    }
    expect(row('BMZ-01')).toEqual([0, 0]);
    expect(row('DDC-01')).toEqual([0, 0]);
    expect(report.rows[0]!.nodeId).toBe('HVP-01');
    expect(report.rows[0]!.isSupplyRoot).toBe(true);
    expect(report.rows[1]!.suppliedViaEdgeId).toBe('K-001');
    const bmz = report.rows.find((row) => row.nodeId === 'BMZ-01')!;
    expect(bmz.isInterfaceFeed).toBe(true);
    expect(bmz.suppliedViaEdgeId).toBe('K-401');
    expect(bmz.sourceNodeId).toBe('HVP-01');
    expect(bmz.sourceSystem).toBe('ELT');
  });

  it('erstellt die Stückliste für Knoten und Ports gruppiert nach Gewerk, Raum und Typ', () => {
    const report = buildBillOfMaterials(project);
    expect(report.nodeTotal).toBe(215);
    expect(report.portTotal).toBe(26);
    expect(report.nodes.reduce((sum, row) => sum + row.count, 0)).toBe(215);
    expect(report.ports.reduce((sum, row) => sum + row.count, 0)).toBe(26);
    const adRow = report.nodes.find((row) => row.type === 'AD' && row.locationId === 'EG-01')!;
    expect(adRow).toMatchObject({ system: 'ELT', count: 1 });
    expect(adRow.roomPath).toContain('Bürogebäude');
    expect(report.ports.every((row) => row.system === 'ELT')).toBe(true);
    expect(report.ports.reduce((sum, row) => sum + (row.deviceType === 'MCB' ? row.count : 0), 0)).toBe(25);
    expect(report.ports.reduce((sum, row) => sum + (row.deviceType === 'RCD' ? row.count : 0), 0)).toBe(1);
  });

  it('listet fehlende Symbole mit Klasse, Norm-Referenz und Verwendungszähler', () => {
    const report = buildMissingSymbolsReport(project, manifest);
    expect(report.totalUsages).toBe(52);
    expect(
      report.rows.map((row) => [row.symbolId, row.reason, row.label, row.en81346Class, row.normRef, row.usageCount]),
    ).toEqual([
      ['ga.sensor', 'manifest-missing', 'Raum-/CO2-Sensor', 'B', null, 16],
      ['gma.smoke_detector', 'manifest-missing', 'Rauchmelder', 'B', null, 36],
    ]);
    const smoke = report.rows[1]!;
    expect(smoke.usages).toHaveLength(36);
    expect(smoke.usages[0]).toMatchObject({ kind: 'node', system: 'GMA' });
    expect(smoke.key).toContain('gma.smoke_detector');

    const loaded = new Set(
      manifest.symbols
        .filter((entry) => entry.status === 'present')
        .map((entry) => entry.id),
    );
    const loadedReport = buildMissingSymbolsReport(project, manifest, { loadedSymbolIds: loaded });
    expect(loadedReport.totalUsages).toBe(52);
    expect(loadedReport.rows.every((row) => row.reason === 'manifest-missing')).toBe(true);

    const unloadedReport = buildMissingSymbolsReport(project, manifest, { loadedSymbolIds: new Set() });
    expect(unloadedReport.rows.some((row) => row.reason === 'file-not-loaded')).toBe(true);
  });

  it('prüft IDS-light-Kategorien: Beispieldaten bestehen alle Prüfungen', () => {
    const report = buildIdsLightChecks(project, { manifest });
    expect(report.totalIssues).toBe(0);
    expect(report.categories).toHaveLength(8);
    expect(report.categories.every((category) => category.passed)).toBe(true);
  });
});

describe('M3-Auswertungen: synthetische Sonderfälle', () => {
  const mini: Project = {
    meta: { project: 'Mini', version: '2.0', updated_at: '2026-12-28' },
    spaces: [
      { id: 'B', kind: 'building', name: 'Gebäude' },
      { id: 'F', kind: 'floor', name: 'Geschoss', parent_id: 'B' },
      { id: 'R1', kind: 'room', name: 'Raum 1', parent_id: 'F', code: 'F.01' },
      { id: 'R2', kind: 'room', name: 'Raum 2', parent_id: 'F', code: 'F.02' },
    ],
    nodes: [
      { id: 'HVP', type: 'HVP', system: 'ELT', location_id: 'R1', tag: 'T-1', symbol: 'elt.hvp' },
      { id: 'UV1', type: 'UV', system: 'ELT', location_id: 'R1', tag: 'T-2', power_w: 500, symbol: 'elt.uv' },
      { id: 'L1', type: 'LIGHT', system: 'ELT', location_id: 'R2', power_w: 60, tag: 'T-3', symbol: 'elt.light' },
      { id: 'BMZ', type: 'BMZ', system: 'GMA', location_id: 'R1', tag: 'T-4', symbol: 'gma.bmz' },
      { id: 'M1', type: 'DETECTOR', system: 'GMA', location_id: 'R2', power_w: 5, tag: 'T-5', symbol: 'gma.smoke_detector' },
      {
        id: 'P1',
        type: 'AD',
        system: 'ELT',
        location_id: 'R1',
        tag: 'T-6',
        symbol: 'elt.ad',
        ports: [{ id: 'F1', direction: 'out', device_type: 'MCB', label: 'B16', symbol: 'elt.mcb' }],
      },
    ],
    edges: [
      { id: 'E1', from: 'HVP', to: 'UV1', system: 'ELT', role: 'power', cable_type: 'NYY', length_m: 10, attrs: { reserve_pct: 10 } },
      { id: 'E2', from: 'UV1', to: 'L1', system: 'ELT', role: 'power', cable_type: 'NYM', length_m: 20, attrs: { reserve_pct: 20 } },
      { id: 'E3', from: 'HVP', to: 'BMZ', system: 'ELT', role: 'supply', cable_type: 'NYY', length_m: 5 },
      { id: 'E4', from: 'BMZ', to: 'M1', system: 'GMA', role: 'power', cable_type: 'JY', length_m: 7 },
      { id: 'E5', from: 'L1', to: 'P1', system: 'ELT', role: 'power', cable_type: 'NYM', length_m: 3, from_port: 'F1' },
    ],
  };

  it('weist die Schnittstellenversorgung dem aufnehmenden Gewerk zu und summiert rekursiv', () => {
    const report = buildPowerBalance(mini);
    const byId = new Map(report.rows.map((row) => [row.nodeId, row]));
    expect(byId.get('HVP')!.aggregatePowerW).toBe(565);
    expect(byId.get('UV1')!.aggregatePowerW).toBe(560);
    expect(byId.get('L1')!.aggregatePowerW).toBe(60);
    expect(byId.get('BMZ')!.aggregatePowerW).toBe(5);
    expect(byId.get('BMZ')!.isInterfaceFeed).toBe(true);
    expect(byId.get('M1')!.aggregatePowerW).toBe(5);
    expect(byId.get('M1')!.isSupplyRoot).toBe(false);
    expect(report.totalPowerW).toBe(565);
    expect(report.rootCount).toBe(1);
  });

  it('erkennt fehlende Symbole, unzugeordnete Knoten und nicht geladene Dateien', () => {
    const report = buildMissingSymbolsReport(mini, manifest);
    expect(report.rows.map((row) => [row.symbolId, row.reason, row.usageCount])).toEqual([
      ['gma.smoke_detector', 'manifest-missing', 1],
    ]);
    const withLoaded = buildMissingSymbolsReport(mini, manifest, {
      loadedSymbolIds: new Set(['elt.hvp', 'elt.uv', 'elt.light', 'elt.ad', 'gma.bmz', 'elt.mcb']),
    });
    expect(withLoaded.rows.map((row) => [row.symbolId, row.reason, row.usageCount])).toEqual([
      ['gma.smoke_detector', 'manifest-missing', 1],
    ]);
    const unassignedProject: Project = {
      ...mini,
      nodes: [
        ...mini.nodes,
        { id: 'X1', type: 'SOCKET', system: 'ELT', location_id: 'R2', tag: 'T-7' },
        {
          id: 'P2',
          type: 'AD',
          system: 'ELT',
          location_id: 'R2',
          tag: 'T-8',
          symbol: 'elt.ad',
          ports: [{ id: 'F1', direction: 'out', device_type: 'MCB', label: 'B16' }],
        },
      ],
    };
    const unassigned = buildMissingSymbolsReport(unassignedProject, manifest);
    const unassignedRow = unassigned.rows.find((row) => row.reason === 'unassigned' && row.en81346Class === 'X')!;
    expect(unassignedRow).toMatchObject({ symbolId: null, en81346Class: 'X', usageCount: 1 });
    expect(unassignedRow.usages[0]).toMatchObject({ kind: 'node', nodeId: 'X1', system: 'ELT' });
    const portRow = unassigned.rows.find((row) => row.usages.some((usage) => usage.portId === 'F1'))!;
    expect(portRow).toMatchObject({ symbolId: null, reason: 'unassigned', en81346Class: 'F', usageCount: 1 });
    expect(portRow.usages[0]).toMatchObject({ kind: 'port', nodeId: 'P2', portId: 'F1', system: 'ELT' });
  });

  it('ordnet Qualitätsbefunde den IDS-light-Kategorien zu', () => {
    const broken: Project = {
      ...mini,
      nodes: [
        ...mini.nodes.map((node) => (node.id === 'L1' ? { ...node, tag: 'T-2' } : node)),
        { id: 'X1', type: 'SOCKET', system: 'ELT', location_id: 'R2', tag: 'T-7', symbol: 'unbekannt' },
      ],
      edges: [
        ...mini.edges,
        { id: 'E6', from: 'HVP', to: 'FEHLT', system: 'ELT', cable_type: 'X', length_m: 1 },
        { id: 'E7', from: 'HVP', to: 'UV1', system: 'ELT', cable_type: 'X', length_m: 1 },
        { id: 'E8', from: 'UV1', to: 'HVP', system: 'ELT', role: 'power', cable_type: 'X', length_m: 1 },
        { id: 'E9', from: 'UV1', to: 'L1', system: 'ELT', ring_id: 'RING', cable_type: 'X', length_m: 1 },
      ],
    };
    const report = buildIdsLightChecks(broken, { manifest });
    const byId = new Map(report.categories.map((category) => [category.id, category]));
    expect(byId.get('duplicates')!.issues.map((issue) => issue.code)).toContain('W_DUPLICATE_TAG');
    expect(byId.get('orphan-edges')!.issues.map((issue) => issue.code)).toContain('E_UNKNOWN_EDGE_NODE');
    expect(byId.get('cycles')!.issues.map((issue) => issue.code)).toContain('W_UNMARKED_CYCLE');
    expect(byId.get('rings')!.issues.map((issue) => issue.code)).toContain('E_RING_NOT_CLOSED');
    expect(byId.get('other')!.issues.map((issue) => issue.code)).toContain('W_SYMBOL_UNKNOWN');
    expect(report.totalIssues).toBe(report.issues.length);
    expect(report.totalIssues).toBe(report.categories.reduce((sum, category) => sum + category.issues.length, 0));
  });
});

describe('Manifest-Serialisierung', () => {
  it('liefert deterministisches JSON mit abschließendem Zeilenumbruch', () => {
    const text = serializeManifest(manifest);
    expect(text.endsWith('\n')).toBe(true);
    expect(JSON.parse(text).symbols).toHaveLength(manifest.symbols.length);
    expect(serializeManifest(manifest)).toBe(text);
  });
});
