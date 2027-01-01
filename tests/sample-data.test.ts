import { describe, expect, it } from 'vitest';
import projectYaml from '../src/data/examples/project.yaml?raw';
import projectJson from '../src/data/examples/project.json';
import { buildNodeTree, buildSpaceTree } from '../src/domain/hierarchy';
import { computeProjectStats } from '../src/domain/stats';
import { buildSymbolTable } from '../src/domain/symbols';
import { analyzeProjectText, validateProject } from '../src/domain/validation';
import { loadSampleManifest } from './helpers';

const MANIFEST = loadSampleManifest();
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);
const pad2 = (value: number): string => String(value).padStart(2, '0');

describe('Beispieldatensatz (Schema v2, 40 Räume)', () => {
  it('validiert das kanonische JSON ohne Befunde', () => {
    const analysis = validateProject(projectJson, { manifest: MANIFEST });
    expect(analysis.issues).toHaveLength(1);
    expect(analysis.issues[0]).toMatchObject({ severity: 'info', code: 'I_RING_VALID', ringId: 'L1' });
    expect(analysis.issues[0]!.message).toContain('41 Betriebsmittel, 41 Kanten');
    expect(analysis.valid).toBe(true);
    expect(analysis.project).not.toBeNull();
    expect(analysis.resolved).not.toBeNull();
  });

  it('validiert das Outliner-YAML ohne Befunde', () => {
    const analysis = analyzeProjectText(projectYaml, 'yaml', { manifest: MANIFEST });
    expect(analysis.issues).toHaveLength(1);
    expect(analysis.issues[0]).toMatchObject({ severity: 'info', code: 'I_RING_VALID', ringId: 'L1' });
    expect(analysis.valid).toBe(true);
  });

  it('normalisiert YAML und JSON zum identischen Projekt', () => {
    const fromYaml = analyzeProjectText(projectYaml, 'yaml', { manifest: MANIFEST });
    const fromJson = validateProject(projectJson, { manifest: MANIFEST });
    expect(fromYaml.project).toEqual(fromJson.project);
  });

  it('enthält die geforderten Strukturdaten und Kennzahlen', () => {
    const analysis = validateProject(projectJson, { manifest: MANIFEST });
    const project = analysis.project!;
    const stats = computeProjectStats(project);

    expect(stats).toEqual({
      nodeCount: 215,
      edgeCount: 214,
      portCount: 26,
      spaceCount: 43,
      roomCount: 40,
      rootCount: 3,
      ringCount: 1,
      interfaceEdgeCount: 2,
      nodesBySystem: { ELT: 148, GMA: 41, GA: 26, BRAND: 0, COMMON: 0 },
      edgesBySystem: { ELT: 148, GMA: 41, GA: 25, BRAND: 0, COMMON: 0 },
    });

    const typeCounts = new Map<string, number>();
    for (const node of project.nodes) {
      typeCounts.set(node.type, (typeCounts.get(node.type) ?? 0) + 1);
    }
    expect(Object.fromEntries(typeCounts)).toEqual({
      HVP: 1,
      METER: 1,
      UV: 4,
      AD: 20,
      SOCKET: 42,
      SWITCH: 40,
      LIGHT: 40,
      BMZ: 1,
      DETECTOR: 40,
      SMGW: 1,
      CONTROLLER: 9,
      SENSOR: 16,
    });
  });

  it('verteilt 40 Räume auf zwei Geschosse und trennt Raum- und technische Hierarchie', () => {
    const project = validateProject(projectJson, { manifest: MANIFEST }).project!;

    const spaceTree = buildSpaceTree(project.spaces);
    expect(spaceTree).toHaveLength(1);
    const building = spaceTree[0]!;
    expect(building.space.id).toBe('BLDG-01');
    expect(building.space.kind).toBe('building');
    expect(building.children.map((child) => child.space.id)).toEqual(['EG', 'OG']);
    const egRoomIds = range(1, 20).map((number) => `EG-${pad2(number)}`);
    const ogRoomIds = range(1, 20).map((number) => `OG-${pad2(number)}`);
    expect(building.children[0]!.children.map((child) => child.space.id)).toEqual(egRoomIds);
    expect(building.children[1]!.children.map((child) => child.space.id)).toEqual(ogRoomIds);
    expect(
      [...building.children[0]!.children, ...building.children[1]!.children].every(
        (room) => room.space.kind === 'room' && room.children.length === 0,
      ),
    ).toBe(true);
    expect(building.children[0]!.children[0]!.space).toMatchObject({
      name: 'Technikraum EG',
      code: 'EG.01',
      parent_id: 'EG',
    });
    expect(building.children[1]!.children[19]!.space).toMatchObject({
      name: 'Büro OG 13',
      code: 'OG.20',
      parent_id: 'OG',
    });

    const eltTree = buildNodeTree(project, 'ELT');
    expect(eltTree).toHaveLength(1);
    const hvp = eltTree[0]!;
    expect(hvp.node.id).toBe('HVP-01');
    expect(hvp.children.map((child) => child.node.id)).toEqual([
      'Z-01',
      'UV-EG-01',
      'UV-EG-02',
      'UV-OG-01',
      'UV-OG-02',
    ]);
    expect(hvp.children[0]!.node.type).toBe('METER');
    const hvpChildren = new Map(hvp.children.map((child) => [child.node.id, child]));
    const uvEg1 = hvpChildren.get('UV-EG-01')!;
    expect(uvEg1.children.map((child) => child.node.id)).toEqual([
      'AD-EG-01',
      'AD-EG-02',
      'AD-EG-03',
      'AD-EG-04',
      'AD-EG-05',
    ]);
    expect(hvpChildren.get('UV-EG-02')!.children.map((child) => child.node.id)).toEqual([
      'AD-EG-06',
      'AD-EG-07',
      'AD-EG-08',
      'AD-EG-09',
      'AD-EG-10',
    ]);
    const uvOg1 = hvpChildren.get('UV-OG-01')!;
    expect(uvOg1.children.map((child) => child.node.id)).toEqual([
      'AD-OG-02',
      'AD-OG-03',
      'AD-OG-04',
      'AD-OG-05',
      'AD-OG-01',
    ]);
    expect(hvpChildren.get('UV-OG-02')!.children.map((child) => child.node.id)).toEqual([
      'AD-OG-06',
      'AD-OG-07',
      'AD-OG-08',
      'AD-OG-09',
      'AD-OG-10',
    ]);

    const adEg1 = uvEg1.children[0]!;
    expect(adEg1.node).toMatchObject({ id: 'AD-EG-01', type: 'AD' });
    expect(adEg1.children.map((child) => child.node.id)).toEqual([
      'S-EG-01',
      'SW-EG-01',
      'L-EG-01',
      'S-EG-02',
      'SW-EG-02',
      'L-EG-02',
    ]);
    // Schalter sind Feldgeräte (Rolle field) und tragen keine technischen Kinder.
    expect(adEg1.children[1]!.children).toEqual([]);
    expect(adEg1.children[2]!.node).toMatchObject({ id: 'L-EG-01', type: 'LIGHT', parent_id: 'AD-EG-01' });
    const specialAd = uvOg1.children[4]!;
    expect(specialAd.node).toMatchObject({ id: 'AD-OG-01', type: 'AD' });
    expect(specialAd.children.map((child) => child.node.id)).toEqual([
      'S-OG-03-1',
      'S-OG-03-2',
      'S-OG-04-1',
      'S-OG-04-2',
      'SW-OG-03',
      'L-OG-03',
      'SW-OG-04',
      'L-OG-04',
    ]);
    expect(specialAd.children.slice(4).every((child) => child.children.length === 0)).toBe(true);
    expect(
      [...hvp.children, ...uvEg1.children, ...specialAd.children].every(
        (child) => child.node.system === 'ELT',
      ),
    ).toBe(true);

    const gmaTree = buildNodeTree(project, 'GMA');
    expect(gmaTree).toHaveLength(1);
    expect(gmaTree[0]!.node).toMatchObject({ id: 'BMZ-01', type: 'BMZ', system: 'GMA' });
    expect(gmaTree[0]!.children.map((child) => child.node.id)).toEqual([
      ...range(1, 20).map((number) => `DET-EG-${pad2(number)}`),
      ...range(1, 20).map((number) => `DET-OG-${pad2(number)}`),
    ]);

    const gaTree = buildNodeTree(project, 'GA');
    expect(gaTree).toHaveLength(1);
    expect(gaTree[0]!.node).toMatchObject({ id: 'DDC-01', type: 'CONTROLLER', system: 'GA' });
    expect(gaTree[0]!.children.map((child) => child.node.id)).toEqual([
      'SMGW-01',
      ...range(1, 4).map((zone) => `CTRL-EG-${pad2(zone)}`),
      ...range(1, 4).map((zone) => `CTRL-OG-${pad2(zone)}`),
    ]);
    const gaChildren = new Map(gaTree[0]!.children.map((child) => [child.node.id, child]));
    for (const floor of ['EG', 'OG']) {
      for (const zone of range(1, 4)) {
        const controller = gaChildren.get(`CTRL-${floor}-${pad2(zone)}`)!;
        expect(controller.children.map((child) => child.node.id)).toEqual([
          `SENSOR-${floor}-${pad2(zone * 2 - 1)}`,
          `SENSOR-${floor}-${pad2(zone * 2)}`,
        ]);
      }
    }
    expect(buildNodeTree(project, 'BRAND')).toEqual([]);
  });

  it('stattet jeden der 40 Räume mit ELT, GMA und GA aus', () => {
    const project = validateProject(projectJson, { manifest: MANIFEST }).project!;
    const rooms = project.spaces.filter((space) => space.kind === 'room');
    expect(rooms).toHaveLength(40);
    const nodesByRoom = new Map<string, typeof project.nodes>();
    for (const node of project.nodes) {
      const list = nodesByRoom.get(node.location_id) ?? [];
      list.push(node);
      nodesByRoom.set(node.location_id, list);
      expect(rooms.some((room) => room.id === node.location_id), `${node.id} hat einen Raum`).toBe(true);
    }
    for (const room of rooms) {
      const nodes = nodesByRoom.get(room.id) ?? [];
      const types = nodes.map((node) => node.type);
      expect(types, `${room.id} ELT`).toEqual(
        expect.arrayContaining(['SOCKET', 'SWITCH', 'LIGHT']),
      );
      expect(types, `${room.id} GMA`).toContain('DETECTOR');
      const detectors = nodes.filter((node) => node.type === 'DETECTOR');
      expect(detectors, `${room.id} genau ein Melder`).toHaveLength(1);
      // Die BMZ steht im Technikraum EG-01 beim Melder DET-EG-01.
      const gmaNodes = nodes.filter((node) => node.system === 'GMA');
      expect(gmaNodes).toHaveLength(room.id === 'EG-01' ? 2 : 1);
      if (room.id === 'EG-01') {
        expect(gmaNodes.map((node) => node.id).sort()).toEqual(['BMZ-01', 'DET-EG-01']);
      }
    }
    const gaRooms = new Set(
      project.nodes
        .filter((node) => ['CONTROLLER', 'SENSOR', 'SMGW'].includes(node.type))
        .map((node) => node.location_id),
    );
    // 8 Raumcontroller + 16 Sensoren decken 24 der 40 Räume ab; die übrigen
    // 16 Räume sind reine ELT/GMA-Räume.
    expect(gaRooms.size).toBe(24);
    expect([...nodesByRoom.keys()]).toHaveLength(40);
  });

  it('löst explizite und aus dem Raum abgeleitete BMK/Tags korrekt auf', () => {
    const analysis = validateProject(projectJson, { manifest: MANIFEST });
    const resolved = analysis.resolved!;

    expect(resolved['HVP-01']).toMatchObject({
      tag: '=ELT+EG.01-HVP01',
      tagSource: 'explicit',
      bmkSource: 'explicit',
      expectedClass: 'A',
    });
    expect(resolved['S-EG-05']).toMatchObject({
      tag: '=ELT+EG.05-S-EG-05',
      tagSource: 'derived',
      bmkSource: 'derived',
      bmk: { function: 'ELT', location: 'EG.05', product: 'S-EG-05' },
      expectedClass: 'X',
    });
    expect(resolved['S-OG-03-1']).toMatchObject({
      tag: '=ELT+OG.03-S-OG-03-1',
      tagSource: 'derived',
      expectedClass: 'X',
    });
    expect(resolved['SMGW-01']).toMatchObject({
      tag: '=GA+EG.01-GW1',
      tagSource: 'explicit',
      expectedClass: 'A',
    });
    expect(resolved['DET-OG-03']).toMatchObject({
      tag: '=GMA+OG.03-DET-OG-03',
      bmk: { function: 'GMA', location: 'OG.03', product: 'DET-OG-03' },
      expectedClass: 'B',
    });
    expect(resolved['CTRL-EG-01']).toMatchObject({
      tag: '=GA+EG.01-CTRL-EG-01',
      bmkSource: 'derived',
      expectedClass: 'A',
    });
    expect(resolved['DDC-01']).toMatchObject({
      tag: '=GA+EG.01-DDC01',
      tagSource: 'explicit',
      expectedClass: 'A',
    });
    expect(resolved['BMZ-01']).toMatchObject({
      tag: '=GMA+EG.01-Z01',
      expectedClass: 'A',
    });
  });

  it('hat Abgangs-Ports und passende Kanten am HVP', () => {
    const project = validateProject(projectJson, { manifest: MANIFEST }).project!;
    const hvp = project.nodes.find((node) => node.id === 'HVP-01')!;
    expect(hvp.ports?.map((port) => port.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6']);
    expect(project.edges.find((edge) => edge.id === 'K-001')).toMatchObject({
      from: 'HVP-01',
      from_port: 'F1',
      to: 'UV-EG-01',
      system: 'ELT',
    });
    expect(project.edges.find((edge) => edge.id === 'K-002')).toMatchObject({
      from: 'HVP-01',
      from_port: 'F2',
      to: 'UV-EG-02',
    });
    expect(project.edges.find((edge) => edge.id === 'K-003')).toMatchObject({
      from: 'HVP-01',
      from_port: 'F3',
      to: 'UV-OG-01',
    });
    expect(project.edges.find((edge) => edge.id === 'K-004')).toMatchObject({
      from: 'HVP-01',
      from_port: 'F4',
      to: 'UV-OG-02',
    });
    expect(project.edges.find((edge) => edge.id === 'K-401')).toMatchObject({
      from: 'HVP-01',
      from_port: 'F6',
      to: 'BMZ-01',
      role: 'supply',
    });
    expect(project.edges.find((edge) => edge.id === 'K-402')).toMatchObject({
      from: 'HVP-01',
      from_port: 'F5',
      to: 'DDC-01',
      role: 'supply',
    });
  });

  it('führt nur gebündelte Abgangsports ohne Klemmen- oder Sicherungsgeräte', () => {
    const project = validateProject(projectJson, { manifest: MANIFEST }).project!;
    const allPorts = project.nodes.flatMap((node) => (node.ports ?? []).map((port) => ({ nodeId: node.id, port })));
    expect(allPorts).toHaveLength(26);
    for (const { nodeId, port } of allPorts) {
      expect(['MCB', 'RCD'], `${nodeId}:${port.id}`).toContain(port.device_type);
      expect(port.attrs?.terminal, `${nodeId}:${port.id} bündelt Gerät und Klemme`).toMatch(/^X\d+:\d+/);
      expect(port.attrs?.poles, `${nodeId}:${port.id} nennt die Polzahl`).toBeGreaterThanOrEqual(1);
    }
    expect(allPorts.filter(({ port }) => port.device_type === 'MCB')).toHaveLength(25);
    expect(allPorts.filter(({ port }) => port.device_type === 'RCD')).toHaveLength(1);
    const byNode = (id: string) => project.nodes.find((node) => node.id === id)!.ports!.map((port) => port.id);
    expect(byNode('HVP-01')).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6']);
    for (const uvId of ['UV-EG-01', 'UV-EG-02', 'UV-OG-01', 'UV-OG-02']) {
      expect(byNode(uvId), uvId).toEqual(['F1', 'F2', 'F3', 'F4', 'F5']);
    }
    const hvpPorts = project.nodes.find((node) => node.id === 'HVP-01')!.ports!;
    expect(hvpPorts.find((port) => port.id === 'F4')).toMatchObject({
      device_type: 'MCB',
      label: 'B25',
      symbol: 'elt.mcb',
      attrs: { characteristic: 'B', rated_current_a: 25, poles: 3, terminal: 'X1:10-12' },
    });
    expect(hvpPorts.find((port) => port.id === 'F5')).toMatchObject({
      direction: 'out',
      device_type: 'RCD',
      label: '40A/0.03A',
      symbol: 'elt.rcd',
      attrs: { rated_current_a: 40, residual_current_ma: 30, poles: 4, terminal: 'X1:13-16' },
    });
    expect(hvpPorts.find((port) => port.id === 'F6')).toMatchObject({
      device_type: 'MCB',
      label: 'B10',
      symbol: 'elt.mcb',
      attrs: { characteristic: 'B', rated_current_a: 10, poles: 3, terminal: 'X1:17-19' },
    });
  });

  it('modelliert das Feldszenario: kombinierter F5-Port, Abzweigdose, Steckdosenkette und Leuchtenzweige', () => {
    const project = validateProject(projectJson, { manifest: MANIFEST }).project!;
    const uvOg1 = project.nodes.find((node) => node.id === 'UV-OG-01')!;
    const f5 = uvOg1.ports?.find((port) => port.id === 'F5')!;
    // Ein Port bündelt Gerät (MCB B16) und Klemme (X1:13-15) – kein Doppelport-Zwang.
    expect(f5).toMatchObject({
      id: 'F5',
      direction: 'out',
      device_type: 'MCB',
      label: 'B16',
      bmk_product: 'F5',
      symbol: 'elt.mcb',
      attrs: { characteristic: 'B', rated_current_a: 16, poles: 3, terminal: 'X1:13-15' },
    });
    expect(uvOg1.ports?.map((port) => port.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5']);

    const ad = project.nodes.find((node) => node.id === 'AD-OG-01')!;
    expect(ad).toMatchObject({
      type: 'AD',
      system: 'ELT',
      parent_id: 'UV-OG-01',
      location_id: 'OG-02',
    });
    expect(ad.symbol).toBeUndefined();
    expect(project.node_types?.find((entry) => entry.id === 'AD')?.default_symbol).toBe('elt.ad');
    const sockets = project.nodes.filter((node) =>
      ['S-OG-03-1', 'S-OG-03-2', 'S-OG-04-1', 'S-OG-04-2'].includes(node.id),
    );
    expect(sockets).toHaveLength(4);
    for (const socket of sockets) {
      expect(socket).toMatchObject({
        type: 'SOCKET',
        parent_id: 'AD-OG-01',
        attrs: { gangs: 3 },
      });
      expect(socket.symbol).toBeUndefined();
    }
    expect(sockets.map((node) => node.location_id)).toEqual(['OG-03', 'OG-03', 'OG-04', 'OG-04']);
    const lights = project.nodes.filter((node) => ['L-OG-03', 'L-OG-04'].includes(node.id));
    expect(lights.map((node) => node.id)).toEqual(['L-OG-03', 'L-OG-04']);
    expect(lights.every((node) => node.symbol === undefined && node.location_id === 'OG-03' || node.location_id === 'OG-04')).toBe(true);
    expect(project.nodes.filter((node) => node.type === 'LIGHT')).toHaveLength(40);

    const edges = project.edges.filter((edge) => edge.id >= 'K-299' && edge.id <= 'K-307');
    expect(edges.map((edge) => `${edge.id}:${edge.from}${edge.from_port ? `:${edge.from_port}` : ''}->${edge.to}`)).toEqual([
      'K-299:UV-OG-01:F5->AD-OG-01',
      'K-300:AD-OG-01->S-OG-03-1',
      'K-301:S-OG-03-1->S-OG-03-2',
      'K-302:S-OG-03-2->S-OG-04-1',
      'K-303:S-OG-04-1->S-OG-04-2',
      'K-304:AD-OG-01->SW-OG-03',
      'K-305:SW-OG-03->L-OG-03',
      'K-306:AD-OG-01->SW-OG-04',
      'K-307:SW-OG-04->L-OG-04',
    ]);
    expect(edges.map((edge) => edge.tag)).toEqual([
      'W-399', 'W-400', 'W-401', 'W-402', 'W-403', 'W-404', 'W-405', 'W-406', 'W-407',
    ]);
    expect(edges.every((edge) => edge.system === 'ELT' && edge.role === 'power')).toBe(true);
    expect(edges.every((edge) => edge.cable_type === 'NYM-J 3x1.5')).toBe(true);
  });

  it('modelliert Versorgungsschnittstellen zwischen den Gewerken', () => {
    const project = validateProject(projectJson, { manifest: MANIFEST }).project!;
    const supplyToGma = project.edges.find((edge) => edge.id === 'K-401')!;
    const supplyToGa = project.edges.find((edge) => edge.id === 'K-402')!;
    expect(supplyToGma).toMatchObject({
      from: 'HVP-01',
      from_port: 'F6',
      to: 'BMZ-01',
      system: 'ELT',
      role: 'supply',
      tag: 'W-901',
    });
    expect(supplyToGa).toMatchObject({
      from: 'HVP-01',
      from_port: 'F5',
      to: 'DDC-01',
      system: 'ELT',
      role: 'supply',
      tag: 'W-902',
    });
    const byId = new Map(project.nodes.map((node) => [node.id, node]));
    expect(byId.get('HVP-01')!.system).toBe('ELT');
    expect(byId.get('BMZ-01')!.system).toBe('GMA');
    expect(byId.get('DDC-01')!.system).toBe('GA');
    // Keine gemischte Verschachtelung: Eltern liegen im selben Gewerk.
    for (const node of project.nodes) {
      if (node.parent_id) {
        expect(byId.get(node.parent_id)!.system).toBe(node.system);
      }
    }
  });

  it('enthält einen geschlossenen GMA-Ring aus 41 gleichwertigen Ringkanten', () => {
    const project = validateProject(projectJson, { manifest: MANIFEST }).project!;
    const ringEdges = project.edges.filter((edge) => edge.ring_id === 'L1');
    expect(ringEdges.map((edge) => edge.id)).toEqual(range(501, 541).map((serial) => `K-${serial}`));
    expect(ringEdges.every((edge) => edge.system === 'GMA')).toBe(true);
    expect(ringEdges[0]).toMatchObject({ from: 'BMZ-01', to: 'DET-EG-01' });
    expect(ringEdges[ringEdges.length - 1]).toMatchObject({ from: 'DET-OG-20', to: 'BMZ-01' });
    expect(ringEdges.every((edge) => edge.tag === `W-${Number(edge.id.slice(2))}`)).toBe(true);
    const degree = new Map<string, number>();
    for (const edge of ringEdges) {
      degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
      degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
    }
    expect([...degree.values()].every((count) => count === 2)).toBe(true);
    expect(degree.size).toBe(41);
  });

  it('weist Symbole den Status ok, unused und missing zu', () => {
    const project = validateProject(projectJson, { manifest: MANIFEST }).project!;
    const rows = buildSymbolTable(project, MANIFEST);
    expect(rows).toHaveLength(19);

    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get('elt.hvp')).toMatchObject({ tableStatus: 'ok', usageCount: 1 });
    expect(byId.get('elt.uv')).toMatchObject({ tableStatus: 'ok', usageCount: 4 });
    expect(byId.get('elt.meter')).toMatchObject({ tableStatus: 'ok', usageCount: 1 });
    expect(byId.get('elt.mcb')).toMatchObject({ tableStatus: 'ok', usageCount: 25 });
    expect(byId.get('elt.rcd')).toMatchObject({ tableStatus: 'ok', usageCount: 1 });
    expect(byId.get('elt.socket')).toMatchObject({ tableStatus: 'ok', usageCount: 42 });
    expect(byId.get('elt.switch')).toMatchObject({ tableStatus: 'ok', usageCount: 40 });
    expect(byId.get('elt.ad')).toMatchObject({ tableStatus: 'ok', usageCount: 20, label: 'Abzweigdose' });
    expect(byId.get('elt.light')).toMatchObject({ tableStatus: 'ok', usageCount: 40, label: 'Leuchte' });
    expect(byId.get('elt.terminal')).toMatchObject({ tableStatus: 'unused', usageCount: 0 });
    expect(byId.get('elt.fuse')).toMatchObject({ tableStatus: 'unused', usageCount: 0 });
    expect(byId.get('gma.bmz')).toMatchObject({ tableStatus: 'ok', usageCount: 1 });
    expect(byId.get('ga.ddc')).toMatchObject({ tableStatus: 'ok', usageCount: 1 });
    expect(byId.get('ga.smgw')).toMatchObject({ tableStatus: 'ok', usageCount: 1 });
    expect(byId.get('ga.controller')).toMatchObject({ tableStatus: 'ok', usageCount: 8 });
    expect(byId.get('gma.smoke_detector')).toMatchObject({
      tableStatus: 'missing',
      usageCount: 36,
    });
    expect(byId.get('gma.heat_detector')).toMatchObject({ tableStatus: 'ok', usageCount: 4 });
    expect(byId.get('ga.sensor')).toMatchObject({ tableStatus: 'missing', usageCount: 16 });
    expect(byId.get('elt.mccb')).toMatchObject({
      tableStatus: 'unused',
      usageCount: 0,
      source: 'manifest',
    });

    expect(rows.filter((row) => row.tableStatus === 'missing').map((row) => row.id).sort()).toEqual([
      'ga.sensor',
      'gma.smoke_detector',
    ]);
    expect(rows.filter((row) => row.source === 'project')).toEqual([]);
  });
});
