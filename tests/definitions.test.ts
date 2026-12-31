import { describe, expect, it } from 'vitest';
import sampleProjectYaml from '../src/data/examples/project.yaml?raw';
import sampleProjectJson from '../src/data/examples/project.json';
import { formatProjectSource, ProjectStore } from '../src/app-store';
import {
  LEGACY_NODE_TYPES,
  LEGACY_SYSTEMS,
  NODE_TYPE_CATALOG,
  expectedNodeClass,
  isDistributionType,
  nodeTypeLabel,
  normalizeHexColor,
  resolveProjectDefinitions,
} from '../src/domain/definitions';
import {
  addNode,
  addNodeType,
  addSystem,
  createEmptyProject,
  ModelCommandError,
  nodeTypeUsage,
  removeNodeType,
  removeSystem,
  suggestNodeId,
  systemUsage,
  updateNodeType,
  updateSystem,
} from '../src/domain/model-commands';
import { buildPowerBalance } from '../src/domain/reports';
import { computeProjectStats } from '../src/domain/stats';
import type { Edge, Project } from '../src/domain/types';
import { analyzeProjectText, validateProject } from '../src/domain/validation';
import { detectRings } from '../src/render/layout-ring';
import { SYSTEM_COLOR_PRESETS, deriveSystemPalette, systemCssStyle, systemStyleFor } from '../src/render/palette';
import { SymbolAssetStore } from '../src/render/symbols';
import { systemCssClass, systemPillHtml } from '../src/ui/system-pill';
import { loadSampleManifest, minimalProject } from './helpers';

function issueCodes(issues: Array<{ code: string }>): string[] {
  return issues.map((issue) => issue.code);
}

function expectCommandError(fn: () => unknown, pattern: RegExp): void {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ModelCommandError);
  expect((thrown as Error).message).toMatch(pattern);
}

/** Freies Projekt ohne jede Altbeziehung: eigenes Gewerk, eigene Typen/Rollen. */
function customProject(): Project {
  return {
    meta: { project: 'Fernwärme', version: '0.1', updated_at: '2026-12-31' },
    systems: [{ id: 'HLK', label: 'Heizung / Lüftung / Klima', color: '#0e7490' }],
    node_types: [
      { id: 'ZENTRALE', label: 'Heizungszentrale', role: 'distribution', id_prefix: 'HZ', en81346_class: 'A' },
      { id: 'VENTIL', label: 'Stellventil', role: 'field', id_prefix: 'VEN', en81346_class: 'B' },
    ],
    spaces: [
      { id: 'G', kind: 'building', name: 'Gebäude' },
      { id: 'F', kind: 'floor', name: 'Geschoss', parent_id: 'G' },
      { id: 'R1', kind: 'room', name: 'Heizraum', parent_id: 'F', code: 'F.01' },
      { id: 'R2', kind: 'room', name: 'Flur', parent_id: 'F', code: 'F.02' },
    ],
    nodes: [
      { id: 'HZ-01', type: 'ZENTRALE', system: 'HLK', location_id: 'R1', name: 'Zentrale' },
      { id: 'VEN-01', type: 'VENTIL', system: 'HLK', location_id: 'R1', parent_id: 'HZ-01', name: 'Vorlauf' },
      { id: 'VEN-02', type: 'VENTIL', system: 'HLK', location_id: 'R2', name: 'Rücklauf' },
    ],
    edges: [
      { id: 'K-01', from: 'HZ-01', to: 'VEN-01', system: 'HLK', role: 'power', cable_type: 'NYM-J 3x1,5', length_m: 5 },
      { id: 'K-02', from: 'HZ-01', to: 'VEN-02', system: 'HLK', role: 'power', cable_type: 'NYM-J 3x1,5', length_m: 7 },
    ],
  };
}

describe('Projektbezogene Definitionen: Altfall und freie Schemata', () => {
  it('löst fehlende Felder als bisherigen Standardsatz auf, explizit leere Arrays bleiben leer', () => {
    const legacy = minimalProject();
    const defs = resolveProjectDefinitions(legacy);
    expect(defs.systemsExplicit).toBe(false);
    expect(defs.nodeTypesExplicit).toBe(false);
    expect(defs.systems).toEqual(LEGACY_SYSTEMS);
    expect(defs.nodeTypes.map((entry) => entry.id)).toEqual(LEGACY_NODE_TYPES.map((entry) => entry.id));
    expect(defs.systems.map((entry) => entry.label)).toEqual([
      'Elektrotechnik',
      'Gefahrenmeldeanlage',
      'Gebäudeautomation',
      'Brandschutz',
      'Allgemein',
    ]);

    const empty = createEmptyProject({ project: 'Leer', version: '0.1', updated_at: '2026-12-31' });
    expect(empty.systems).toEqual([]);
    expect(empty.node_types).toEqual([]);
    const emptyDefs = resolveProjectDefinitions(empty);
    expect(emptyDefs.systemsExplicit).toBe(true);
    expect(emptyDefs.nodeTypesExplicit).toBe(true);
    expect(emptyDefs.systems).toEqual([]);
    expect(emptyDefs.nodeTypes).toEqual([]);
    expect(validateProject(empty)).toMatchObject({ valid: true, issues: [] });
  });

  it('hält Altprojekte mit Feldgeräten als Elternteile gültig und materialisiert sie beim ersten Definitions-Edit', () => {
    const legacy = minimalProject();
    // Altstruktur: SWITCH trägt LIGHT (früher ohne Rollenregel erlaubt).
    legacy.nodes[2] = { ...legacy.nodes[2]!, id: 'SW', type: 'SWITCH', parent_id: 'B' };
    legacy.edges[0] = { ...legacy.edges[0]!, to: 'SW' };
    legacy.nodes.push({ id: 'L', type: 'LIGHT', system: 'ELT', location_id: 'R1', parent_id: 'SW' });
    const defs = resolveProjectDefinitions(legacy);
    expect(defs.nodeTypeById.get('SWITCH')?.role).toBe('distribution');
    expect(defs.nodeTypeById.get('LIGHT')?.role).toBe('field');
    expect(validateProject(legacy).valid).toBe(true);

    const edited = updateSystem(legacy, 'ELT', { color: '#0369a1' });
    expect(edited.systems).toHaveLength(5);
    expect(edited.node_types).toHaveLength(12);
    expect(edited.node_types?.find((entry) => entry.id === 'SWITCH')?.role).toBe('distribution');
    expect(validateProject(edited).valid).toBe(true);

    // Ein neuer Knoten unter einem Alt-Feldgerät bleibt möglich, weil der Typ im Bestand Elternteil ist.
    const added = addNode(legacy, { id: 'L2', type: 'LIGHT', system: 'ELT', location_id: 'R1', parent_id: 'SW' });
    expect(validateProject(added).valid).toBe(true);
  });

  it('validiert freie Gewerke, Labels, Farben und Knotentypen ohne Festkatalog', () => {
    const project = customProject();
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
    const defs = resolveProjectDefinitions(project);
    expect(nodeTypeLabel(defs, 'ZENTRALE')).toBe('Heizungszentrale');
    expect(expectedNodeClass(defs, 'VENTIL')).toBe('B');
    expect(isDistributionType(defs, 'ZENTRALE')).toBe(true);
    expect(isDistributionType(defs, 'VENTIL')).toBe(false);

    const stats = computeProjectStats(project);
    expect(stats.nodesBySystem).toEqual({ HLK: 3 });
    expect(stats.edgesBySystem).toEqual({ HLK: 2 });

    const power = buildPowerBalance(project);
    expect(power.rows.map((row) => row.nodeId)).toEqual(['HZ-01']);
    expect(power.rootCount).toBe(1);
  });

  it('meldet Definitionsfehler und unbekannte Referenzen', () => {
    const project = customProject() as Project & { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
    project.systems!.push({ ...project.systems![0]! });
    project.node_types!.push({ ...project.node_types![0]! });
    project.node_types![1]!.en81346_class = 'Z';
    project.nodes[1]!.system = 'GAS';
    project.nodes[2]!.type = 'PUMPE';
    project.edges[0]!.system = 'STROM';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    const codes = issueCodes(result.issues);
    expect(codes).toContain('E_DUPLICATE_SYSTEM_ID');
    expect(codes).toContain('E_DUPLICATE_NODE_TYPE_ID');
    expect(codes).toContain('E_UNKNOWN_EN_CLASS');
    expect(codes).toContain('E_UNKNOWN_SYSTEM');
    expect(codes).toContain('E_UNKNOWN_NODE_TYPE');
  });

  it('verbietet Feldgeräte als Elternteile bei ausdrücklich definierten Rollen', () => {
    const project = customProject();
    project.nodes[1] = { ...project.nodes[1]!, parent_id: 'VEN-02' };
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_PARENT_ROLE');
    expectCommandError(
      () => addNode(project, { id: 'VEN-03', type: 'VENTIL', system: 'HLK', location_id: 'R1', parent_id: 'VEN-02' }),
      /Rolle field/,
    );
    const relaxed = updateNodeType(project, 'VENTIL', { role: 'distribution' });
    expect(validateProject(relaxed).valid).toBe(true);
  });
});

describe('Definitionen verwalten: Gewerke und Knotentypen', () => {
  it('legt Gewerke an, ändert Label/Farbe, normalisiert Hex und schützt benutzte Gewerke', () => {
    let project = createEmptyProject({ project: 'Test', version: '0.1', updated_at: '2026-12-31' });
    project = addSystem(project, { id: ' HLK ', label: ' Heizung ', color: '#0E7490' });
    expect(project.systems).toEqual([{ id: 'HLK', label: 'Heizung', color: '#0e7490' }]);
    expect(normalizeHexColor(' #ABCDEF ')).toBe('#abcdef');

    expectCommandError(() => addSystem(project, { id: 'HLK', label: 'Doppelt', color: '#123456' }), /bereits/);
    expectCommandError(() => addSystem(project, { id: '1HLK', label: 'Ungültig', color: '#123456' }), /beginnen/);
    expectCommandError(() => addSystem(project, { id: 'GAS', label: 'Gas', color: 'rot' }), /Hex-Wert/);
    expectCommandError(() => addSystem(project, { id: 'GAS', label: '   ', color: '#123456' }), /Bezeichnung/);

    project = addSpaceTree(project);
    project = addNodeType(project, { id: 'ZENTRALE', label: 'Zentrale', role: 'distribution', id_prefix: 'HZ' });
    project = addNode(project, { id: 'HZ-01', type: 'ZENTRALE', system: 'HLK', location_id: 'R1' });
    project = addSystem(project, { id: 'LEER', label: 'Ungesetzt', color: '#123456' });

    expect(systemUsage(project, 'HLK')).toEqual({ nodes: 1, edges: 0 });
    expect(systemUsage(project, 'LEER')).toEqual({ nodes: 0, edges: 0 });
    expectCommandError(() => removeSystem(project, 'HLK'), /noch verwendet/);
    const withoutLeer = removeSystem(project, 'LEER');
    expect(withoutLeer.systems?.map((entry) => entry.id)).toEqual(['HLK']);

    const recolored = updateSystem(project, 'HLK', { label: 'Wärme', color: '#0369A1' });
    expect(recolored.systems?.[0]).toEqual({ id: 'HLK', label: 'Wärme', color: '#0369a1' });
    expectCommandError(() => updateSystem(project, 'HLK', { color: 'blau' }), /Hex-Wert/);
    expectCommandError(() => updateSystem(project, 'FEHLT', { label: 'X' }), /existiert nicht/);
    expectCommandError(() => removeSystem(project, 'FEHLT'), /existiert nicht/);
  });

  it('legt Knotentypen an, erzwingt Rollenregeln und schützt benutzte Typen', () => {
    let project = createEmptyProject({ project: 'Test', version: '0.1', updated_at: '2026-12-31' });
    project = addSystem(project, { id: 'HLK', label: 'Heizung', color: '#0e7490' });
    project = addSpaceTree(project);
    project = addNodeType(project, {
      id: ' ZENTRALE ',
      label: ' Zentrale ',
      role: 'distribution',
      id_prefix: ' HZ ',
      en81346_class: 'A',
    });
    project = addNodeType(project, { id: 'VENTIL', label: 'Ventil', role: 'field', id_prefix: 'VEN', en81346_class: '' });
    expect(project.node_types).toEqual([
      { id: 'ZENTRALE', label: 'Zentrale', role: 'distribution', id_prefix: 'HZ', en81346_class: 'A' },
      { id: 'VENTIL', label: 'Ventil', role: 'field', id_prefix: 'VEN' },
    ]);
    expect(suggestNodeId(project, 'ZENTRALE')).toBe('HZ-01');

    expectCommandError(() => addNodeType(project, { id: 'ZENTRALE', label: 'Doppelt', role: 'field' }), /bereits/);
    expectCommandError(() => addNodeType(project, { id: 'X1', label: 'X', role: 'unbekannt' }), /Rolle/);
    expectCommandError(() => addNodeType(project, { id: 'X1', label: 'X', role: 'field', en81346_class: 'Z' }), /EN-81346/);
    expectCommandError(() => addNodeType(project, { id: 'bad id', label: 'X', role: 'field' }), /beginnen/);

    // Feldgerät kann keine Kinder tragen; Wechsel auf field mit Kindern wird gesperrt.
    project = addNode(project, { id: 'HZ-01', type: 'ZENTRALE', system: 'HLK', location_id: 'R1' });
    project = addNode(project, { id: 'VEN-01', type: 'VENTIL', system: 'HLK', location_id: 'R1', parent_id: 'HZ-01' });
    expect(suggestNodeId(project, 'VENTIL')).toBe('VEN-02');
    expect(nodeTypeUsage(project, 'ZENTRALE')).toBe(1);
    expectCommandError(() => updateNodeType(project, 'ZENTRALE', { role: 'field' }), /untergeordnete/);

    // Typwechsel eines Knotens mit Kindern auf field wird verweigert.
    expectCommandError(
      () =>
        addNode(project, {
          id: 'HZ-02',
          type: 'ZENTRALE',
          system: 'HLK',
          location_id: 'R1',
          parent_id: 'VEN-01',
        }),
      /Rolle field/,
    );
    expectCommandError(() => removeNodeType(project, 'ZENTRALE'), /noch von 1/);

    // Unbenutzter Typ bleibt löschbar; Labels/Präfix/Klasse bleiben frei änderbar.
    const withExtra = addNodeType(project, { id: 'PUMPE', label: 'Pumpe', role: 'field' });
    const withoutPumpe = removeNodeType(withExtra, 'PUMPE');
    expect(withoutPumpe.node_types?.map((entry) => entry.id)).toEqual(['ZENTRALE', 'VENTIL']);
    const edited = updateNodeType(withExtra, 'VENTIL', {
      label: 'Regelventil',
      id_prefix: 'RV',
      en81346_class: 'B',
    });
    expect(edited.node_types?.find((entry) => entry.id === 'VENTIL')).toEqual({
      id: 'VENTIL',
      label: 'Regelventil',
      role: 'field',
      id_prefix: 'RV',
      en81346_class: 'B',
    });
    expectCommandError(() => updateNodeType(withExtra, 'VENTIL', { en81346_class: 'Z' }), /EN-81346/);
    expectCommandError(() => updateNodeType(withoutPumpe, 'PUMPE', { label: 'X' }), /existiert nicht/);
    expect(validateProject(edited).valid).toBe(true);
  });

  it('vergibt Ringanker-Präferenz über die Rolle distribution statt über feste Typnamen', () => {
    const project = customProject();
    const defs = resolveProjectDefinitions(project);
    const visible = new Map(project.nodes.map((node) => [node.id, node]));
    for (const [id, type] of [
      ['A-VENTIL', 'VENTIL'],
      ['B-VENTIL', 'VENTIL'],
      ['C-ZENTRALE', 'ZENTRALE'],
      ['D-VENTIL', 'VENTIL'],
    ] as const) {
      visible.set(id, { id, type, system: 'HLK', location_id: 'R1' });
    }
    const ringEdges: Edge[] = [
      ['K-10', 'A-VENTIL', 'B-VENTIL'],
      ['K-11', 'B-VENTIL', 'C-ZENTRALE'],
      ['K-12', 'C-ZENTRALE', 'D-VENTIL'],
      ['K-13', 'D-VENTIL', 'A-VENTIL'],
    ].map(([id, from, to]) => ({
      id: id!,
      from: from!,
      to: to!,
      system: 'HLK',
      role: 'data',
      cable_type: 'J-Y(ST)Y 2x2x0,8',
      length_m: 5,
      ring_id: 'R1',
    }));
    const withRole = detectRings(ringEdges, 'HLK', visible, (node) => isDistributionType(defs, node.type));
    expect(withRole).toHaveLength(1);
    expect(withRole[0]!.order[0]).toBe('C-ZENTRALE');
    expect(withRole[0]!.edges).toHaveLength(4);

    const withoutRole = detectRings(ringEdges, 'HLK', visible);
    expect(withoutRole[0]!.order[0]).toBe('A-VENTIL');
  });

  it('liefert Startkatalog mit 15 Vorlagen inklusive neuer Verteil-/Feldtypen', () => {
    expect(NODE_TYPE_CATALOG).toHaveLength(15);
    expect(NODE_TYPE_CATALOG.find((entry) => entry.id === 'VERTEILER')).toMatchObject({ role: 'distribution' });
    expect(NODE_TYPE_CATALOG.find((entry) => entry.id === 'STEUERUNG')).toMatchObject({ role: 'distribution' });
    expect(NODE_TYPE_CATALOG.find((entry) => entry.id === 'FELDGERAET')).toMatchObject({ role: 'field' });
  });
});

describe('Farbdarstellung und Pills aus Projektdefinitionen', () => {
  it('leitet CSS-Variablen aus dem Hex-Wert ab und fällt bei ungültiger Farbe zurück', () => {
    expect(SYSTEM_COLOR_PRESETS.length).toBeGreaterThanOrEqual(10);
    expect(systemCssStyle('#0e7490')).toContain('--sys:#0e7490');
    expect(systemCssStyle('#0e7490')).toContain('--sys-bg:#');
    expect(deriveSystemPalette('#0E7490').accent).toBe('#0e7490');
    expect(systemStyleFor({ color: '#123456' })).toContain('--sys:#123456');
    expect(systemStyleFor(undefined)).toContain('--sys:#475569');
    expect(systemCssClass('HLK')).toBe('sys-HLK');
    expect(systemCssClass('bad id')).toBe('sys-unknown');
  });

  it('zeigt im Pill das freie Label mit ID im title/data-Attribut', () => {
    const project = customProject();
    const html = systemPillHtml(project, 'HLK');
    expect(html).toContain('>Heizung / Lüftung / Klima</span>');
    expect(html).toContain('data-system="HLK"');
    expect(html).toContain('title="HLK · Heizung / Lüftung / Klima"');
    expect(html).toContain('class="pill system-pill sys-HLK"');
    expect(html).toContain('--sys:#0e7490');
    expect(systemPillHtml(project, 'UNBEKANNT')).toContain('data-system="UNBEKANNT"');
    expect(systemPillHtml(null, null)).toContain('pill-neutral');
  });
});

describe('Beispieldaten als undo-fähiger Schritt', () => {
  it('startet leer und lädt den Beispieldatensatz über den Store widerrufbar', () => {
    const manifest = loadSampleManifest();
    const empty = createEmptyProject({ project: 'Neues Projekt', version: '0.1', updated_at: '2026-12-31' });
    const text = formatProjectSource(empty, 'yaml');
    const store = new ProjectStore({
      text,
      format: 'yaml',
      analysis: analyzeProjectText(text, 'yaml', { manifest }),
      baseManifest: manifest,
      manifestError: null,
      symbolStore: new SymbolAssetStore(),
      example: { text: sampleProjectYaml, format: 'yaml' },
    });
    expect(store.hasExample).toBe(true);
    expect(store.model.nodes).toHaveLength(0);
    expect(store.model.systems).toEqual([]);

    const loaded = store.loadExample();
    expect(loaded.valid).toBe(true);
    expect(store.model.meta.project).toBe('Beispielgebäude');
    expect(store.model.nodes).toHaveLength(215);
    expect(store.model.systems).toHaveLength(5);
    expect(store.model.node_types).toHaveLength(12);
    expect(store.canUndo).toBe(true);
    expect(store.undoLabel).toBe('Beispieldaten laden');
    expect(validateProject(sampleProjectJson).valid).toBe(true);

    expect(store.undo()).toBe(true);
    expect(store.model.meta.project).toBe('Neues Projekt');
    expect(store.model.nodes).toHaveLength(0);
    expect(store.model.systems).toEqual([]);
    expect(store.model.node_types).toEqual([]);
  });
});

function addSpaceTree(project: Project): Project {
  // Rohe Raumhierarchie reicht für addNode-Tests; ohne technische Knoten.
  return {
    ...project,
    spaces: [
      { id: 'G', kind: 'building', name: 'Gebäude' },
      { id: 'F', kind: 'floor', name: 'Geschoss', parent_id: 'G' },
      { id: 'R1', kind: 'room', name: 'Raum 1', parent_id: 'F', code: 'F.01' },
    ],
  };
}
