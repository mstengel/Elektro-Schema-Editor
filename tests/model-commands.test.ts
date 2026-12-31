import { describe, expect, it } from 'vitest';
import sampleProjectJson from '../src/data/examples/project.json';
import { ProjectStore, todayIsoDate } from '../src/app-store';
import {
  addEdge,
  addNode,
  addNodeType,
  addPort,
  addSpace,
  addSystem,
  createEmptyProject,
  ModelCommandError,
  nodeDeletionImpact,
  removeEdge,
  removeNode,
  removePort,
  removeSpace,
  removeSpaceCascade,
  spaceDeletionImpact,
  suggestEdgeId,
  suggestNodeId,
  suggestSpaceId,
  updateEdge,
  updateNode,
  updatePort,
  updateProjectMeta,
  updateSpace,
} from '../src/domain/model-commands';
import {
  deriveDeviceSuggestions,
  mostCommonSymbolForType,
  resolveIssueTarget,
  suggestCableTypes,
} from '../src/domain/suggestions';
import { validateSymbolManifest } from '../src/domain/symbols';
import type { Project } from '../src/domain/types';
import { analyzeProjectText, validateProject } from '../src/domain/validation';
import sampleProjectYaml from '../src/data/examples/project.yaml?raw';
import { SymbolAssetStore } from '../src/render/symbols';
import { loadSampleManifest } from './helpers';

function base(): Project {
  return structuredClone(sampleProjectJson as unknown as Project);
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

describe('Modell-Commands: Betriebsmittel', () => {
  it('legt ein Gerät an und vergibt IDs aus erkanntem Projektmuster', () => {
    const project = base();
    expect(suggestNodeId(project, 'SOCKET')).toBe('S-EG-21');
    expect(suggestEdgeId(project)).toBe('K-626');
    expect(suggestSpaceId(project, 'room')).toMatch(/^(EG|OG)-21$/);
    const next = addNode(project, {
      id: suggestNodeId(project, 'SOCKET'),
      type: 'SOCKET',
      system: 'ELT',
      location_id: 'EG-02',
      name: 'Steckdose neu',
      symbol: 'elt.socket',
      parent_id: 'AD-EG-01',
    });
    expect(next.nodes).toHaveLength(216);
    const node = next.nodes.find((entry) => entry.id === 'S-EG-21');
    expect(node).toMatchObject({ location_id: 'EG-02', parent_id: 'AD-EG-01', system: 'ELT' });
    expect(validateProject(next).valid).toBe(true);
  });

  it('verhindert doppelte IDs, unbekannte Räume und Gewerkswechsel im Elternbezug', () => {
    const project = base();
    expectCommandError(
      () => addNode(project, { id: 'S-EG-01', type: 'SOCKET', system: 'ELT', location_id: 'EG-01' }),
      /bereits vergeben/,
    );
    expectCommandError(
      () => addNode(project, { id: 'NEU-1', type: 'SOCKET', system: 'ELT', location_id: 'EG-01', parent_id: 'BMZ-01' }),
      /Gewerk/,
    );
    expectCommandError(
      () => addNode(project, { id: 'NEU-2', type: 'SOCKET', system: 'ELT', location_id: 'EG' }),
      /kein Raum/,
    );
  });

  it('benennt ein Gerät um und zieht Kinder sowie Kabel mit', () => {
    const project = base();
    const next = updateNode(project, 'UV-EG-01', { id: 'UV-EG-NORD', name: 'UV Nord' });
    expect(next.nodes.some((node) => node.id === 'UV-EG-01')).toBe(false);
    expect(next.nodes.find((node) => node.id === 'AD-EG-01')?.parent_id).toBe('UV-EG-NORD');
    expect(next.nodes.filter((node) => node.parent_id === 'UV-EG-NORD').length).toBeGreaterThan(0);
    expect(next.edges.every((edge) => edge.from !== 'UV-EG-01' && edge.to !== 'UV-EG-01')).toBe(true);
    expect(next.edges.filter((edge) => edge.from === 'UV-EG-NORD').length).toBeGreaterThan(0);
    expect(validateProject(next).valid).toBe(true);
  });

  it('verhindert Zyklen in der technischen Hierarchie', () => {
    const project = base();
    expectCommandError(() => updateNode(project, 'UV-EG-01', { parent_id: 'AD-EG-01' }), /Zyklus/);
    expectCommandError(() => updateNode(project, 'UV-EG-01', { parent_id: 'UV-EG-01' }), /eigener Elternteil/);
  });

  it('zieht bei Gewerkwechsel Kanten nach und verweigert ihn bei fremden Kindern', () => {
    const project = base();
    expectCommandError(() => updateNode(project, 'HVP-01', { system: 'GA' }), /Untergeordnetes Betriebsmittel/);

    const detached = updateNode(project, 'L-EG-01', { parent_id: 'AD-EG-01' });
    const next = updateNode(detached, 'SW-EG-01', { system: 'GA', parent_id: undefined });
    const sw = next.nodes.find((node) => node.id === 'SW-EG-01')!;
    expect(sw.system).toBe('GA');
    expect(sw.parent_id).toBeUndefined();
    const outgoing = next.edges.find((edge) => edge.id === 'K-204')!;
    expect(outgoing).toMatchObject({ system: 'GA', role: 'supply' });
    const incoming = next.edges.find((edge) => edge.id === 'K-203')!;
    expect(incoming).toMatchObject({ system: 'ELT', role: 'supply' });
    expect(validateProject(next).issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  });

  it('löscht Geräte samt Nachfahren und betroffenen Kanten', () => {
    const project = base();
    const impact = nodeDeletionImpact(project, 'UV-EG-01');
    expect(impact.nodeIds).toEqual(expect.arrayContaining(['UV-EG-01', 'AD-EG-01', 'AD-EG-02']));
    expect(impact.edgeIds.length).toBeGreaterThan(0);
    const next = removeNode(project, 'UV-EG-01');
    expect(next.nodes).toHaveLength(215 - impact.nodeIds.length);
    expect(next.edges).toHaveLength(214 - impact.edgeIds.length);
    expect(next.edges.some((edge) => edge.id === 'K-401')).toBe(true);
  });
});

describe('Modell-Commands: Leitungen und Ports', () => {
  it('legt Kanten mit Defaults an und entfernt sie wieder', () => {
    const project = base();
    const next = addEdge(project, {
      from: 'HVP-01',
      to: 'BMZ-01',
      from_port: 'F1',
      cable_type: 'NYM-J 3x1,5',
      length_m: 3.5,
    });
    const edge = next.edges[next.edges.length - 1]!;
    expect(edge.id).toBe('K-626');
    expect(edge.system).toBe('ELT');
    expect(edge.role).toBe('supply');
    expect(next.edges).toHaveLength(215);
    expect(validateProject(next).valid).toBe(true);

    const withRing = addEdge(project, {
      id: 'K-NEU',
      from: 'HVP-01',
      to: 'UV-EG-01',
      cable_type: 'NYM-J 5x16',
      length_m: 12,
      role: 'power',
      ring_id: 'R9',
      attrs: { reserve_pct: 20 },
    });
    expect(withRing.edges.find((entry) => entry.id === 'K-NEU')).toMatchObject({
      role: 'power',
      system: 'ELT',
      ring_id: 'R9',
      attrs: { reserve_pct: 20 },
    });
    expect(removeEdge(next, 'K-626').edges).toHaveLength(214);
  });

  it('weist ungültige Kanten ab (Selbstbezug, Port, Kabeltyp, Länge)', () => {
    const project = base();
    expectCommandError(() => addEdge(project, { from: 'HVP-01', to: 'HVP-01', cable_type: 'X', length_m: 1 }), /sich selbst/);
    expectCommandError(
      () => addEdge(project, { from: 'HVP-01', to: 'UV-EG-01', from_port: 'F99', cable_type: 'X', length_m: 1 }),
      /Quellport/,
    );
    expectCommandError(() => addEdge(project, { from: 'HVP-01', to: 'UV-EG-01', cable_type: '  ', length_m: 1 }), /Kabeltyp/);
    expectCommandError(() => addEdge(project, { from: 'HVP-01', to: 'UV-EG-01', cable_type: 'X', length_m: -1 }), /Länge/);
  });

  it('aktualisiert Kanten und Ports inklusive Referenz-Nachführung', () => {
    const project = base();
    const updated = updateEdge(project, 'K-001', { length_m: 99, cable_type: 'NYY-J 5x2,5', ring_id: undefined });
    const edge = updated.edges.find((entry) => entry.id === 'K-001')!;
    expect(edge.length_m).toBe(99);
    expect(edge.cable_type).toBe('NYY-J 5x2,5');
    expect('ring_id' in edge).toBe(false);

    const withPort = addPort(updated, 'HVP-01', {
      id: 'F7',
      direction: 'out',
      device_type: 'MCB',
      label: 'Abgang neu',
      attrs: { terminal: 'X2:1' },
    });
    expect(withPort.nodes.find((node) => node.id === 'HVP-01')?.ports).toHaveLength(7);

    const renamed = updatePort(withPort, 'HVP-01', 'F6', { id: 'F8' });
    expect(renamed.edges.find((entry) => entry.id === 'K-401')?.from_port).toBe('F8');

    const removed = removePort(renamed, 'HVP-01', 'F8');
    expect(removed.edges.find((entry) => entry.id === 'K-401')?.from_port).toBeUndefined();
    expect(removed.nodes.find((node) => node.id === 'HVP-01')?.ports).toHaveLength(6);
  });
});

describe('Modell-Commands: Orte', () => {
  it('legt Gebäude, Geschoss und Raum an und prüft die Elternart', () => {
    const project = base();
    const withFloor = addSpace(project, { id: 'EG-3', kind: 'floor', name: '3. OG', parent_id: 'BLDG-01', code: 'EG.3' });
    expect(withFloor.spaces).toHaveLength(44);
    const withRoom = addSpace(withFloor, { id: 'EG-3-01', kind: 'room', name: 'Neuer Raum', parent_id: 'EG-3', code: 'EG.3.01' });
    expect(validateProject(withRoom).valid).toBe(true);
    expectCommandError(() => addSpace(project, { id: 'R-1', kind: 'room', name: 'X', parent_id: 'BLDG-01' }), /Geschoss/);
    expectCommandError(() => addSpace(project, { id: 'BLDG-01', kind: 'building', name: 'X' }), /bereits vergeben/);
  });

  it('benennt Orte um, verschiebt Geräte mit und verweigert Löschen bei Inhalt', () => {
    const project = base();
    const renamed = updateSpace(project, 'EG-02', { id: 'EG-02-NEU', name: 'Flur neu' });
    expect(renamed.nodes.some((node) => node.location_id === 'EG-02-NEU')).toBe(true);
    expect(renamed.nodes.some((node) => node.location_id === 'EG-02')).toBe(false);
    expectCommandError(() => removeSpace(project, 'EG-02'), /Gerät/);
    expectCommandError(() => removeSpace(project, 'EG'), /untergeordnete/);
    const empty = addSpace(project, { id: 'EG-LEER', kind: 'room', name: 'Leer', parent_id: 'EG' });
    expect(removeSpace(empty, 'EG-LEER').spaces).toHaveLength(43);
  });
});

describe('Projekt-Vorschläge (keine festen Kataloge)', () => {
  it('leitet Geräte-Kombinationen, Kabelsorten und Symbolvorschläge aus dem Projekt ab', () => {
    const project = base();
    const suggestions = deriveDeviceSuggestions(project);
    expect(suggestions.length).toBeGreaterThan(5);
    const socket = suggestions.find((entry) => entry.type === 'SOCKET');
    expect(socket).toMatchObject({ system: 'ELT', symbol: 'elt.socket', count: 42 });
    expect(socket?.sampleName).toBeTruthy();
    expect(mostCommonSymbolForType(project, 'DETECTOR')).toBe('gma.smoke_detector');
    expect(suggestCableTypes(project)[0]).toBe('NYM-J 3x1.5');
    expect(suggestCableTypes(project)).toContain('J-Y(St)Y 2x2x0.8');
  });

  it('ordnet Validierungsbefunde Objekten und Feldern zu', () => {
    const manifest = loadSampleManifest();
    const project = base();
    project.nodes[0] = { ...project.nodes[0]!, symbol: 'gibt.es.nicht' };
    const analysis = validateProject(project, { manifest });
    const issue = analysis.issues.find((entry) => entry.symbolId === 'gibt.es.nicht');
    expect(issue).toBeDefined();
    const target = resolveIssueTarget(issue!, project);
    expect(target).toMatchObject({ kind: 'node', id: project.nodes[0]!.id, field: 'symbol' });
  });
});

describe('ProjectStore: modellzentrischer Kern mit Undo/Redo', () => {
  function createStore() {
    const manifest = loadSampleManifest();
    const analysis = analyzeProjectText(sampleProjectYaml, 'yaml', { manifest });
    expect(validateSymbolManifest({ version: '1.0', symbols: manifest.symbols }).valid).toBe(true);
    const store = new ProjectStore({
      text: sampleProjectYaml,
      format: 'yaml',
      analysis,
      baseManifest: manifest,
      manifestError: null,
      symbolStore: new SymbolAssetStore(),
    });
    return store;
  }

  it('führt Command-Transaktionen aus, aktualisiert Text und erlaubt Undo/Redo', () => {
    const store = createStore();
    expect(store.canUndo).toBe(false);
    const next = store.applyModelChange('Gerät anlegen', (project) =>
      addNode(project, { id: 'S-TEST-1', type: 'SOCKET', system: 'ELT', location_id: 'EG-02', name: 'Test' }),
    );
    expect(next.valid).toBe(true);
    expect(store.model.nodes.some((node) => node.id === 'S-TEST-1')).toBe(true);
    expect(store.text).toContain('S-TEST-1');
    expect(store.draft.valid).toBe(true);
    expect(store.canUndo).toBe(true);
    expect(store.undoLabel).toBe('Gerät anlegen');

    expect(store.undo()).toBe(true);
    expect(store.model.nodes.some((node) => node.id === 'S-TEST-1')).toBe(false);
    expect(store.text).not.toContain('S-TEST-1');
    expect(store.redoLabel).toBe('Gerät anlegen');
    expect(store.canRedo).toBe(true);

    expect(store.redo()).toBe(true);
    expect(store.model.nodes.some((node) => node.id === 'S-TEST-1')).toBe(true);
    expect(store.text).toContain('S-TEST-1');
  });

  it('lässt Modell und letztes gültiges Projekt bei Command-Fehlern unangetastet', () => {
    const store = createStore();
    expect(() =>
      store.applyModelChange('Doppelt', (project) =>
        addNode(project, { id: 'HVP-01', type: 'SOCKET', system: 'ELT', location_id: 'EG-01' }),
      ),
    ).toThrow(ModelCommandError);
    expect(store.model.nodes).toHaveLength(215);
    expect(store.analysis.project?.nodes).toHaveLength(215);
    expect(store.canUndo).toBe(false);
    expect(store.text).toBe(sampleProjectYaml);
  });

  it('behält bei ungültigem Quelltext-Entwurf das Arbeitsmodell und macht Textänderungen rückgängig', () => {
    const store = createStore();
    store.updateSource('meta: [kaputt', 'yaml');
    expect(store.draft.valid).toBe(false);
    expect(store.analysis.valid).toBe(true);
    expect(store.model.nodes).toHaveLength(215);
    expect(store.canUndo).toBe(false);

    // Gültiger Text ersetzt das Modell als ein Undo-Schritt.
    const changed = sampleProjectYaml.replace('project: Beispielgebäude', 'project: Geändertes Büro');
    store.updateSource(changed, 'yaml');
    expect(store.analysis.project?.meta.project).toBe('Geändertes Büro');
    expect(store.canUndo).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.analysis.project?.meta.project).toBe('Beispielgebäude');
    expect(store.analysis.valid).toBe(true);
    expect(store.text).toContain('project: Beispielgebäude');
  });
});

describe('Modell-Commands: Projekt-Metadaten, leeres Projekt & Orts-Kaskade', () => {
  it('legt ein schema-gültiges leeres Projekt an und pflegt Metadaten', () => {
    const empty = createEmptyProject({
      project: '  Neubau  ',
      version: ' 0.1 ',
      updated_at: '2026-12-29',
      description: '  Erstaufbau  ',
    });
    expect(empty).toEqual({
      meta: { project: 'Neubau', version: '0.1', updated_at: '2026-12-29', description: 'Erstaufbau' },
      systems: [],
      node_types: [],
      spaces: [],
      nodes: [],
      edges: [],
    });
    expect(validateProject(empty)).toMatchObject({ valid: true, issues: [] });
    expect(suggestSpaceId(empty, 'building')).toBe('G-01');
    expect(suggestSpaceId(empty, 'floor')).toBe('F-01');
    expect(suggestSpaceId(empty, 'room')).toBe('R-01');
    expect(suggestNodeId(empty, 'HVP')).toBe('HVP-01');
    expect(suggestEdgeId(empty)).toBe('K-01');

    const updated = updateProjectMeta(empty, { version: '0.2', description: '' });
    expect(updated.meta).toEqual({ project: 'Neubau', version: '0.2', updated_at: '2026-12-29' });
    expect('description' in updated.meta).toBe(false);
    expect(empty.meta.version).toBe('0.1');

    expectCommandError(() => updateProjectMeta(empty, { project: '   ' }), /Projektname/);
    expectCommandError(() => updateProjectMeta(empty, { version: '' }), /Version/);
    expectCommandError(() => updateProjectMeta(empty, { updated_at: '29.12.2026' }), /JJJJ-MM-TT/);
    expectCommandError(() => updateProjectMeta(empty, { updated_at: '2026-02-30' }), /Kalenderdatum/);
  });

  it('berechnet den Löschumfang eines Ortes inklusive Geräten, technischen Kindern und Kanten', () => {
    const project = base();
    const buildingImpact = spaceDeletionImpact(project, 'BLDG-01');
    expect(buildingImpact.spaceIds).toHaveLength(43);
    expect(buildingImpact.nodeIds).toHaveLength(215);
    expect(buildingImpact.edgeIds).toHaveLength(214);
    const cleared = removeSpaceCascade(project, 'BLDG-01');
    expect(cleared).toMatchObject({ spaces: [], nodes: [], edges: [] });
    expect(validateProject(cleared).valid).toBe(true);

    const floorImpact = spaceDeletionImpact(project, 'EG');
    const floorRemoved = removeSpaceCascade(project, 'EG');
    expect(floorImpact.spaceIds.length).toBeGreaterThan(1);
    expect(floorImpact.nodeIds.length).toBeGreaterThan(0);
    expect(floorImpact.edgeIds.length).toBeGreaterThan(0);
    expect(floorRemoved.spaces.some((space) => space.id === 'EG' || space.parent_id === 'EG')).toBe(false);
    expect(floorRemoved.nodes.some((node) => floorImpact.nodeIds.includes(node.id))).toBe(false);
    expect(floorRemoved.edges.some((edge) => floorImpact.edgeIds.includes(edge.id))).toBe(false);
    expect(validateProject(floorRemoved).valid).toBe(true);

    let custom = createEmptyProject({
      project: 'Kaskade',
      version: '0.1',
      updated_at: '2026-12-29',
    });
    custom = addSpace(custom, { id: 'G', kind: 'building', name: 'Gebäude' });
    custom = addSpace(custom, { id: 'F', kind: 'floor', name: 'Geschoss', parent_id: 'G' });
    custom = addSpace(custom, { id: 'R1', kind: 'room', name: 'Raum 1', parent_id: 'F' });
    custom = addSpace(custom, { id: 'R2', kind: 'room', name: 'Raum 2', parent_id: 'F' });
    custom = addSystem(custom, { id: 'ELT', label: 'Elektrotechnik', color: '#b45309' });
    custom = addNodeType(custom, { id: 'UV', label: 'Unterverteilung', role: 'distribution' });
    custom = addNodeType(custom, { id: 'SOCKET', label: 'Steckdose', role: 'field' });
    custom = addNode(custom, { id: 'P', type: 'UV', system: 'ELT', location_id: 'R1' });
    custom = addNode(custom, { id: 'C', type: 'SOCKET', system: 'ELT', location_id: 'R2', parent_id: 'P' });
    const impact = spaceDeletionImpact(custom, 'R1');
    expect(impact.spaceIds).toEqual(['R1']);
    expect(impact.nodeIds.sort()).toEqual(['C', 'P']);
    expect(removeSpaceCascade(custom, 'R1').nodes).toHaveLength(0);
  });
});

describe('ProjectStore: neues Projekt, Import und Export', () => {
  function createStore() {
    const manifest = loadSampleManifest();
    const analysis = analyzeProjectText(sampleProjectYaml, 'yaml', { manifest });
    return new ProjectStore({
      text: sampleProjectYaml,
      format: 'yaml',
      analysis,
      baseManifest: manifest,
      manifestError: null,
      symbolStore: new SymbolAssetStore(),
    });
  }

  it('legt ein leeres Projekt als Undo-Schritt an und synchronisiert den Quelltext', () => {
    const store = createStore();
    const analysis = store.newProject();
    expect(analysis.valid).toBe(true);
    expect(store.model).toEqual({
      meta: { project: 'Neues Projekt', version: '0.1', updated_at: todayIsoDate() },
      systems: [],
      node_types: [],
      spaces: [],
      nodes: [],
      edges: [],
    });
    expect(store.analysis.valid).toBe(true);
    expect(store.text).toContain('project: Neues Projekt');
    expect(store.canUndo).toBe(true);
    expect(store.undoLabel).toBe('Neues Projekt anlegen');

    expect(store.undo()).toBe(true);
    expect(store.model.meta.project).toBe('Beispielgebäude');
    expect(store.model.nodes).toHaveLength(215);
    expect(store.analysis.project?.nodes).toHaveLength(215);
    expect(store.redo()).toBe(true);
    expect(store.model.spaces).toHaveLength(0);
  });

  it('importiert nur gültige YAML-/JSON-Dateien und macht den Import rückgängig', () => {
    const store = createStore();
    const broken = store.importProject('meta: [kaputt', 'yaml');
    expect(broken.valid).toBe(false);
    expect(store.model.nodes).toHaveLength(215);
    expect(store.canUndo).toBe(false);

    const imported = structuredClone(sampleProjectJson as unknown as Project);
    imported.meta.project = 'Importiertes Büro';
    const jsonText = JSON.stringify(imported);
    const analysis = store.importProject(jsonText, 'json');
    expect(analysis.valid).toBe(true);
    expect(store.format).toBe('json');
    expect(store.model.meta.project).toBe('Importiertes Büro');
    expect(store.model.nodes).toHaveLength(215);
    expect(store.text).toBe(`${JSON.stringify(imported, null, 2)}\n`);
    expect(store.canUndo).toBe(true);
    expect(store.undoLabel).toBe('Projekt importieren');

    expect(store.undo()).toBe(true);
    expect(store.model.meta.project).toBe('Beispielgebäude');
    expect(store.model.nodes).toHaveLength(215);
    expect(analyzeProjectText(store.text, store.format).valid).toBe(true);
  });

  it('stellt nach einem ungültigen Quelltext-Entwurf über einen gültigen Import den Arbeitsstand wieder her', () => {
    const store = createStore();
    store.updateSource('kein: [gültiger entwurf', 'yaml');
    expect(store.draft.valid).toBe(false);
    store.updateSource('noch: [kaputt', 'yaml');
    expect(store.analysis.valid).toBe(true);
    const jsonText = JSON.stringify(sampleProjectJson);
    const analysis = store.importProject(jsonText, 'json');
    expect(analysis.valid).toBe(true);
    expect(store.hasTextDraft).toBe(false);
    expect(store.draft.valid).toBe(true);
    expect(store.model.meta.project).toBe('Beispielgebäude');
    expect(store.analysis.valid).toBe(true);
    expect(store.format).toBe('json');
  });

  it('serialisiert das Arbeitsmodell kanonisch in beide Formate', () => {
    const store = createStore();
    store.newProject();
    const yamlText = store.serializeProject('yaml');
    const jsonText = store.serializeProject('json');
    expect(analyzeProjectText(yamlText, 'yaml').valid).toBe(true);
    expect(JSON.parse(jsonText)).toEqual(store.model);
    expect(store.serializeProject()).toContain('Neues Projekt');
  });
});
