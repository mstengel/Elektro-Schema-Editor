import { describe, expect, it } from 'vitest';
import sampleProjectYaml from '../src/data/examples/project.yaml?raw';
import { formatProjectSource, ProjectStore } from '../src/app-store';
import {
  attributeDefsForType,
  LEGACY_NODE_TYPES,
  LEGACY_SYSTEMS,
  resolveNodeSymbol,
  resolveProjectDefinitions,
} from '../src/domain/definitions';
import {
  addNode,
  addNodeType,
  createEmptyProject,
  ModelCommandError,
  mergeSchemaDefinitions,
  updateNode,
  updateNodeType,
} from '../src/domain/model-commands';
import {
  buildSchemaTemplate,
  parseSchemaTemplate,
  serializeSchemaTemplate,
  validateSchemaTemplate,
} from '../src/domain/schema-template';
import { collectSymbolReferences } from '../src/domain/symbols';
import { deriveDeviceSuggestions } from '../src/domain/suggestions';
import { buildMissingSymbolsReport } from '../src/domain/reports';
import type { NodeTypeDefinition, Project } from '../src/domain/types';
import { analyzeProjectText, validateProject } from '../src/domain/validation';
import { SymbolAssetStore } from '../src/render/symbols';
import { buildProjectTables } from '../src/ui/table-model';
import { loadSampleManifest, minimalProject } from './helpers';

function schemaProject(): Project {
  return {
    meta: { project: 'Fernwärme', version: '0.1', updated_at: '2026-12-31' },
    systems: [{ id: 'HLK', label: 'Heizung / Lüftung / Klima', color: '#0e7490' }],
    node_types: [
      {
        id: 'ZENTRALE',
        label: 'Heizungszentrale',
        role: 'distribution',
        id_prefix: 'HZ',
        en81346_class: 'A',
        default_symbol: 'elt.hvp',
        attribute_defs: [
          { key: 'supply_temp', label: 'Vorlauftemperatur', type: 'number', unit: '°C' },
          { key: 'mode', label: 'Betriebsart', type: 'choice', choices: ['Heizen', 'Kühlen'] },
        ],
      },
      {
        id: 'VENTIL',
        label: 'Stellventil',
        role: 'field',
        id_prefix: 'VEN',
        en81346_class: 'Q',
        default_symbol: 'elt.switch',
        attribute_defs: [{ key: 'normally_open', label: 'Normal offen', type: 'boolean' }],
      },
    ],
    spaces: [
      { id: 'G', kind: 'building', name: 'Gebäude' },
      { id: 'F', kind: 'floor', name: 'Geschoss', parent_id: 'G' },
      { id: 'R1', kind: 'room', name: 'Heizraum', parent_id: 'F', code: 'F.01' },
    ],
    nodes: [
      {
        id: 'HZ-01',
        type: 'ZENTRALE',
        system: 'HLK',
        location_id: 'R1',
        attrs: { supply_temp: 70, mode: 'Heizen', legacy_note: 'frei' },
      },
      {
        id: 'VEN-01',
        parent_id: 'HZ-01',
        type: 'VENTIL',
        system: 'HLK',
        location_id: 'R1',
        symbol: null,
        attrs: { normally_open: true },
      },
    ],
    edges: [],
  };
}

function templateFor(project: Project): string {
  return serializeSchemaTemplate(project);
}

function storeFor(project: Project): ProjectStore {
  const manifest = loadSampleManifest();
  const text = formatProjectSource(project, 'json');
  return new ProjectStore({
    text,
    format: 'json',
    analysis: analyzeProjectText(text, 'json', { manifest }),
    baseManifest: manifest,
    manifestError: null,
    symbolStore: new SymbolAssetStore(),
  });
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

describe('Standardsymbol und Attributdefinitionen an Knotentypen', () => {
  it('löst das wirksame Symbol dreiwertig auf', () => {
    const project = schemaProject();
    const defs = resolveProjectDefinitions(project);
    expect(resolveNodeSymbol(project.nodes[0]!, defs)).toEqual({ symbol: 'elt.hvp', source: 'default' });
    expect(resolveNodeSymbol(project.nodes[1]!, defs)).toEqual({ symbol: null, source: 'none' });

    const override = updateNode(project, 'HZ-01', { symbol: 'elt.meter' });
    expect(resolveNodeSymbol(override.nodes[0]!, resolveProjectDefinitions(override))).toEqual({
      symbol: 'elt.meter',
      source: 'override',
    });

    const explicitNone = updateNode(project, 'HZ-01', { symbol: null });
    expect(resolveNodeSymbol(explicitNone.nodes[0]!, resolveProjectDefinitions(explicitNone))).toEqual({
      symbol: null,
      source: 'none',
    });

    const cleared = updateNode(explicitNone, 'HZ-01', { symbol: undefined });
    expect(cleared.nodes[0]!.symbol).toBeUndefined();
    expect(resolveNodeSymbol(cleared.nodes[0]!, resolveProjectDefinitions(cleared)).source).toBe('default');
  });

  it('übernimmt Standardsymbole und Attributdefinitionen aus dem Typ', () => {
    const project = schemaProject();
    const defs = resolveProjectDefinitions(project);
    expect(attributeDefsForType(defs, 'ZENTRALE').map((entry) => entry.key)).toEqual(['supply_temp', 'mode']);
    expect(attributeDefsForType(defs, 'UNBEKANNT')).toEqual([]);
  });

  it('lässt Legacy-Typen ohne neue Standardsymbole und Attributdefinitionen', () => {
    expect(LEGACY_NODE_TYPES.every((entry) => entry.default_symbol === undefined)).toBe(true);
    expect(LEGACY_NODE_TYPES.every((entry) => entry.attribute_defs === undefined)).toBe(true);
    const legacy = minimalProject();
    const defs = resolveProjectDefinitions(legacy);
    expect(defs.systems).toEqual(LEGACY_SYSTEMS);
    expect(defs.nodeTypeById.get('SOCKET')?.default_symbol).toBeUndefined();
    expect(defs.nodeTypeById.get('SOCKET')?.attribute_defs).toBeUndefined();
  });

  it('klont Attributdefinitionen tief und isoliert Änderungen', () => {
    const project = schemaProject();
    const defs = resolveProjectDefinitions(project);
    defs.nodeTypeById.get('ZENTRALE')!.attribute_defs![1]!.choices!.push('Test');
    expect(project.node_types![0]!.attribute_defs![1]!.choices).toEqual(['Heizen', 'Kühlen']);
  });

  it('prüft Attributdefinitionen beim Anlegen und Aktualisieren', () => {
    const project = schemaProject();
    expectCommandError(
      () =>
        addNodeType(project, {
          id: 'NEU',
          label: 'Neu',
          role: 'field',
          attribute_defs: [
            { key: 'wert', label: 'Wert', type: 'text' },
            { key: 'wert', label: 'Nochmal', type: 'number' },
          ],
        }),
      /mehrfach vergeben/,
    );
    expectCommandError(
      () =>
        addNodeType(project, {
          id: 'NEU',
          label: 'Neu',
          role: 'field',
          attribute_defs: [{ key: 'art', label: 'Art', type: 'choice' }],
        }),
      /mindestens eine Auswahlmöglichkeit/,
    );
    expectCommandError(
      () =>
        addNodeType(project, {
          id: 'NEU',
          label: 'Neu',
          role: 'field',
          attribute_defs: [{ key: '1falsch', label: 'Art', type: 'text' }],
        }),
      /muss mit einem Buchstaben beginnen/,
    );

    const added = addNodeType(project, {
      id: 'NEU',
      label: 'Neu',
      role: 'field',
      default_symbol: ' elt.light ',
      attribute_defs: [{ key: 'art', label: 'Art', type: 'text', choices: ['ignoriert'] }],
    });
    const addedDef = added.node_types!.find((entry) => entry.id === 'NEU')!;
    expect(addedDef.default_symbol).toBe('elt.light');
    expect(addedDef.attribute_defs).toEqual([{ key: 'art', label: 'Art', type: 'text' }]);

    const withChoice = addNodeType(project, {
      id: 'WAHL',
      label: 'Wahl',
      role: 'field',
      attribute_defs: [{ key: 'wahl', label: 'Wahl', type: 'choice', choices: ['A', 'B'] }],
    });
    expect(withChoice.node_types!.find((entry) => entry.id === 'WAHL')?.attribute_defs?.[0]).toEqual({
      key: 'wahl',
      label: 'Wahl',
      type: 'choice',
      choices: ['A', 'B'],
    });
    expectCommandError(
      () =>
        addNodeType(project, {
          id: 'DOPPELT',
          label: 'Doppelt',
          role: 'field',
          attribute_defs: [{ key: 'wahl', label: 'Wahl', type: 'choice', choices: ['A', 'A'] }],
        }),
      /doppelte Auswahlmöglichkeiten/,
    );
  });

  it('entfernt Attributdefinitionen und Standardsymbole ohne Knotenwerte zu löschen', () => {
    const project = schemaProject();
    const type = project.node_types![0]!;
    const updated = updateNodeType(project, 'ZENTRALE', {
      attribute_defs: type.attribute_defs!.filter((entry) => entry.key !== 'supply_temp'),
      default_symbol: '',
    });
    const updatedType = updated.node_types!.find((entry) => entry.id === 'ZENTRALE')!;
    expect(updatedType.default_symbol).toBeUndefined();
    expect(updatedType.attribute_defs?.map((entry) => entry.key)).toEqual(['mode']);
    expect(updated.nodes[0]!.attrs).toEqual({ supply_temp: 70, mode: 'Heizen', legacy_note: 'frei' });
    expect(resolveNodeSymbol(updated.nodes[0]!, resolveProjectDefinitions(updated)).symbol).toBeNull();
    const validation = validateProject(updated);
    expect(validation.valid).toBe(true);
  });

  it('akzeptiert abweichende oder zusätzliche Attributwerte ohne Befund', () => {
    const project = schemaProject();
    project.nodes[0]!.attrs = { supply_temp: 'warm', mode: 'Unbekannt', legacy_note: 12 };
    project.nodes[1]!.attrs = { normally_open: 'ja' };
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  });
});

describe('Validierung von Standardsymbolen und Attributen', () => {
  it('nutzt das Typ-Standardsymbol für Klassen- und Manifestprüfungen', () => {
    const manifest = loadSampleManifest();
    const project = schemaProject();
    const definition = project.node_types![1]!;
    definition.default_symbol = 'elt.light';
    const result = validateProject(project, { manifest });
    expect(result.valid).toBe(true);
    // VEN-01 hat symbol:null und erbt daher nicht das fehlerhafte Typ-Standardsymbol.
    expect(result.issues.filter((issue) => issue.code === 'W_BMK_CLASS_MISMATCH')).toEqual([]);

    const inherited = updateNode(project, 'VEN-01', { symbol: undefined });
    const inheritedResult = validateProject(inherited, { manifest });
    expect(
      inheritedResult.issues.some(
        (issue) => issue.code === 'W_BMK_CLASS_MISMATCH' && issue.nodeId === 'VEN-01',
      ),
    ).toBe(true);
  });

  it('warnt bei unbekanntem Standardsymbol des Typs', () => {
    const project = schemaProject();
    project.node_types![0]!.default_symbol = 'gibt.es.nicht';
    const result = validateProject(project, { manifest: loadSampleManifest() });
    expect(result.valid).toBe(true);
    expect(
      result.issues.some(
        (issue) => issue.code === 'W_SYMBOL_UNKNOWN' && issue.path === 'node_types[0].default_symbol',
      ),
    ).toBe(true);
  });

  it('meldet doppelte Attributschlüssel und ungültige Auswahlattribute', () => {
    const project = schemaProject();
    project.node_types![0]!.attribute_defs = [
      { key: 'doppelt', label: 'Eins', type: 'text' },
      { key: 'doppelt', label: 'Zwei', type: 'text' },
    ];
    const duplicate = validateProject(project);
    expect(duplicate.valid).toBe(false);
    expect(duplicate.issues.some((issue) => issue.code === 'E_DUPLICATE_ATTRIBUTE_KEY')).toBe(true);

    const missingChoices = JSON.parse(JSON.stringify(schemaProject())) as Project;
    missingChoices.node_types![0]!.attribute_defs = [
      { key: 'art', label: 'Art', type: 'choice' },
    ];
    const invalid = validateProject(missingChoices);
    expect(invalid.valid).toBe(false);
    expect(invalid.issues.some((issue) => issue.code.startsWith('SCHEMA_'))).toBe(true);
  });
});

describe('Schema-Vorlage exportieren, prüfen und importieren', () => {
  it('exportiert nur Gewerke und Knotentypen mit Defaults und Attributen', () => {
    const project = schemaProject();
    const template = buildSchemaTemplate(project);
    expect(Object.keys(template).sort()).toEqual(['kind', 'node_types', 'systems', 'version']);
    expect(template.kind).toBe('tga-schema-template');
    expect(template.version).toBe(1);
    expect(template.systems).toEqual(project.systems);
    expect(template.node_types).toEqual(project.node_types);
    const parsed = parseSchemaTemplate(serializeSchemaTemplate(project));
    expect(parsed.valid).toBe(true);
    expect(parsed.template).toEqual(template);
    expect(serializeSchemaTemplate(project)).not.toContain('HZ-01');
  });

  it('weist ungültige Schema-Dateien vollständig ab', () => {
    const project = schemaProject();
    const base = buildSchemaTemplate(project);
    expect(validateSchemaTemplate(base).valid).toBe(true);
    expect(parseSchemaTemplate('{ kaputt').valid).toBe(false);
    expect(validateSchemaTemplate({ ...base, kind: 'falsch' }).valid).toBe(false);
    expect(validateSchemaTemplate({ ...base, version: 2 }).valid).toBe(false);
    expect(validateSchemaTemplate({ ...base, nodes: [] }).valid).toBe(false);
    expect(
      validateSchemaTemplate({ ...base, systems: [base.systems[0], base.systems[0]] }).valid,
    ).toBe(false);

    const duplicateAttr = structuredClone(base) as unknown as {
      node_types: NodeTypeDefinition[];
    };
    duplicateAttr.node_types[0]!.attribute_defs = [
      { key: 'x', label: 'X', type: 'text' },
      { key: 'x', label: 'Y', type: 'number' },
    ];
    expect(validateSchemaTemplate(duplicateAttr).valid).toBe(false);

    const missingChoices = structuredClone(base) as unknown as {
      node_types: NodeTypeDefinition[];
    };
    missingChoices.node_types[0]!.attribute_defs = [
      { key: 'x', label: 'X', type: 'choice' },
    ];
    expect(validateSchemaTemplate(missingChoices).valid).toBe(false);
  });

  it('ergänzt Definitionen additiv und lehnt Konflikte atomar ab', () => {
    const project = schemaProject();
    const incomingSystem = { id: 'GA', label: 'Gebäudeautomation', color: '#0f766e' };
    const incomingType: NodeTypeDefinition = {
      id: 'SENSOR',
      label: 'Sensor',
      role: 'field',
      default_symbol: 'ga.sensor',
      attribute_defs: [{ key: 'range', label: 'Messbereich', type: 'text' }],
    };
    const merged = mergeSchemaDefinitions(project, [incomingSystem], [incomingType]);
    expect(merged.systems?.map((entry) => entry.id)).toEqual(['HLK', 'GA']);
    expect(merged.node_types?.map((entry) => entry.id)).toEqual(['ZENTRALE', 'VENTIL', 'SENSOR']);

    expectCommandError(
      () =>
        mergeSchemaDefinitions(
          merged,
          [{ id: 'HLK', label: 'Abweichend', color: '#0e7490' }],
          [{ id: 'NEU', label: 'Neu', role: 'field' }],
        ),
      /Schema-Konflikt/,
    );
    expectCommandError(
      () =>
        mergeSchemaDefinitions(merged, [], [
          { id: 'ZENTRALE', label: 'Heizungszentrale', role: 'distribution', default_symbol: 'elt.meter' },
        ]),
      /Schema-Konflikt/,
    );

    const identical = mergeSchemaDefinitions(project, project.systems!, [project.node_types![0]!]);
    expect(identical.systems).toEqual(project.systems);
  });

  it('legt über den Store ein neues Projekt mit materialisiertem Schema an', () => {
    const store = storeFor(minimalProject());
    expect(store.model.node_types).toBeUndefined();
    const analysis = store.newProjectWithSchema({ project: 'Kopie' });
    expect(analysis.valid).toBe(true);
    const model = store.model;
    expect(model.meta.project).toBe('Kopie');
    expect(model.systems).toEqual(LEGACY_SYSTEMS);
    expect(model.node_types?.map((entry) => entry.id)).toEqual(LEGACY_NODE_TYPES.map((entry) => entry.id));
    expect(model.node_types?.every((entry) => entry.default_symbol === undefined)).toBe(true);
    expect(model.node_types?.every((entry) => entry.attribute_defs === undefined)).toBe(true);
    expect(model.spaces).toEqual([]);
    expect(model.nodes).toEqual([]);
    expect(model.edges).toEqual([]);

    expect(store.undo()).toBe(true);
    expect(store.model.nodes).toHaveLength(3);
  });

  it('übernimmt im Store auch Standardsymbole und Attributdefinitionen', () => {
    const manifest = loadSampleManifest();
    const analysis = analyzeProjectText(sampleProjectYaml, 'yaml', { manifest });
    const store = new ProjectStore({
      text: sampleProjectYaml,
      format: 'yaml',
      analysis,
      baseManifest: manifest,
      manifestError: null,
      symbolStore: new SymbolAssetStore(),
    });
    store.newProjectWithSchema();
    const uv = store.model.node_types?.find((entry) => entry.id === 'UV');
    expect(uv?.default_symbol).toBe('elt.uv');
    expect(uv?.attribute_defs).toHaveLength(2);
    expect(store.model.nodes).toEqual([]);
    expect(store.model.spaces).toEqual([]);
    expect(store.model.edges).toEqual([]);
    expect(store.exportSchema()).toContain('"tga-schema-template"');
  });

  it('importiert eine Schema-Datei undo-fähig und lehnt Konflikte ohne Änderung ab', () => {
    const store = storeFor(minimalProject());
    const before = structuredClone(store.model);
    const template = templateFor(schemaProject());
    const imported = store.importSchema(template);
    expect(imported.valid).toBe(true);
    expect(store.model.systems?.some((entry) => entry.id === 'HLK')).toBe(true);
    expect(store.model.node_types?.find((entry) => entry.id === 'ZENTRALE')).toMatchObject({
      default_symbol: 'elt.hvp',
      attribute_defs: expect.arrayContaining([
        expect.objectContaining({ key: 'supply_temp', type: 'number', unit: '°C' }),
      ]),
    });
    expect(store.model.nodes).toEqual(before.nodes);

    expect(store.undo()).toBe(true);
    expect(store.model.systems).toBeUndefined();
    expect(store.model.node_types).toBeUndefined();
    expect(store.model.nodes).toEqual(before.nodes);

    const conflict = JSON.stringify({
      kind: 'tga-schema-template',
      version: 1,
      systems: [{ id: 'ELT', label: 'Anders', color: '#123456' }],
      node_types: [],
    });
    const rejected = store.importSchema(conflict);
    expect(rejected.valid).toBe(false);
    expect(rejected.issues[0]?.message).toMatch(/Schema-Konflikt|ELT/);
    expect(store.model).toEqual(before);

    const invalid = store.importSchema('{"kind":"tga-schema-template"}');
    expect(invalid.valid).toBe(false);
    expect(store.model).toEqual(before);
  });

  it('nutzt das wirksame Symbol in Vorschlägen, Referenzen, Report und Tabelle', () => {
    const project = schemaProject();
    project.nodes.push(
      addNode(project, {
        id: 'VEN-02',
        parent_id: 'HZ-01',
        type: 'VENTIL',
        system: 'HLK',
        location_id: 'R1',
      }).nodes.find((entry) => entry.id === 'VEN-02')!,
    );
    const defs = resolveProjectDefinitions(project);
    expect(resolveNodeSymbol(project.nodes[2]!, defs)).toEqual({ symbol: 'elt.switch', source: 'default' });

    const refs = collectSymbolReferences(project);
    expect(refs).toEqual(
      expect.arrayContaining([
        { symbolId: 'elt.hvp', kind: 'node', nodeId: 'HZ-01' },
        { symbolId: 'elt.switch', kind: 'node', nodeId: 'VEN-02' },
      ]),
    );
    expect(refs.some((entry) => entry.nodeId === 'VEN-01')).toBe(false);

    const suggestions = deriveDeviceSuggestions(project);
    expect(suggestions.some((entry) => entry.type === 'ZENTRALE' && entry.symbol === 'elt.hvp')).toBe(true);
    expect(suggestions.some((entry) => entry.type === 'VENTIL' && entry.symbol === 'elt.switch')).toBe(true);
    expect(suggestions.some((entry) => entry.type === 'VENTIL' && entry.symbol === undefined)).toBe(true);

    const tables = buildProjectTables(project);
    const symbolIndex = tables.nodes.columns.findIndex((column) => column.key === 'symbol');
    const row = (id: string) => tables.nodes.rows.find((candidate) => candidate.cells[0] === id)!;
    expect(row('HZ-01').cells[symbolIndex]).toBe('elt.hvp');
    expect(row('VEN-02').cells[symbolIndex]).toBe('elt.switch');
    expect(row('VEN-01').cells[symbolIndex]).toBe('—');

    const missingProject = schemaProject();
    missingProject.node_types![0]!.default_symbol = 'unbekannt.default';
    const missing = buildMissingSymbolsReport(missingProject, loadSampleManifest());
    expect(
      missing.rows.some((entry) => entry.symbolId === 'unbekannt.default' && entry.usageCount === 1),
    ).toBe(true);
  });

  it('erstellt ein leeres Projekt optional direkt mit Schema', () => {
    const project = createEmptyProject(
      { project: 'Leer', version: '0.1', updated_at: '2026-12-31' },
      {
        systems: [{ id: 'HLK', label: 'HLK', color: '#0e7490' }],
        node_types: [{ id: 'VENTIL', label: 'Ventil', role: 'field', default_symbol: 'elt.light' }],
      },
    );
    expect(project.systems).toHaveLength(1);
    expect(project.node_types).toHaveLength(1);
    expect(project.nodes).toEqual([]);
  });
});
