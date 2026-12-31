import { describe, expect, it } from 'vitest';
import { validateProject } from '../src/domain/validation';
import type { Edge, Project, ProjectNode, Space } from '../src/domain/types';
import { loadSampleManifest, minimalProject } from './helpers';

function issueCodes(issues: Array<{ code: string }>): string[] {
  return issues.map((issue) => issue.code);
}

function addNode(project: Project, overrides: Partial<ProjectNode> = {}): ProjectNode {
  const node: ProjectNode = {
    id: 'N',
    type: 'SOCKET',
    system: 'ELT',
    location_id: 'R1',
    ...overrides,
  };
  project.nodes.push(node);
  return node;
}

function addEdge(project: Project, overrides: Partial<Edge> = {}): Edge {
  const edge: Edge = {
    id: 'E',
    from: 'A',
    to: 'B',
    system: 'ELT',
    cable_type: 'NYM-J 3x1,5',
    length_m: 5,
    ...overrides,
  };
  project.edges.push(edge);
  return edge;
}

describe('Schema-Validierung', () => {
  it('erkennt fehlende Pflichtfelder mit Pfad', () => {
    const project = minimalProject();
    delete (project.nodes[0] as unknown as Record<string, unknown>).location_id;
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(result.project).toBeNull();
    expect(result.issues.some(
      (issue) => issue.code === 'SCHEMA_REQUIRED' && issue.path === 'nodes[0]',
    )).toBe(true);
  });

  it('verlangt das Pflichtfeld spaces auf Wurzelebene', () => {
    const project = minimalProject() as unknown as Record<string, unknown>;
    delete project.spaces;
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(result.issues.some(
      (issue) => issue.code === 'SCHEMA_REQUIRED' && issue.path === undefined,
    )).toBe(true);
  });

  it('erkennt unerlaubte Zusatzfelder', () => {
    const project = minimalProject() as unknown as { nodes: Array<Record<string, unknown>> };
    project.nodes[0]!.foo = 'bar';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('SCHEMA_ADDITIONAL_PROPERTIES');
  });

  it('erkennt das alte freie Feld room als unerlaubtes Zusatzfeld', () => {
    const project = minimalProject() as unknown as { nodes: Array<Record<string, unknown>> };
    project.nodes[0]!.room = 'EG-0.01';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('SCHEMA_ADDITIONAL_PROPERTIES');
  });

  it('erkennt ungültige Mindestwerte im Schema', () => {
    const project = minimalProject();
    project.edges[0]!.length_m = -1;
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('SCHEMA_MINIMUM');
  });

  it('erkennt unbekannte Gewerke und Knotentypen semantisch', () => {
    const project = minimalProject();
    (project.nodes[0] as unknown as Record<string, unknown>).system = 'XYZ';
    (project.nodes[0] as unknown as Record<string, unknown>).type = 'UNBEKANNT';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_UNKNOWN_SYSTEM');
    expect(issueCodes(result.issues)).toContain('E_UNKNOWN_NODE_TYPE');
  });

  it('prüft das Datumsformat von meta.updated_at', () => {
    const project = minimalProject();
    project.meta.updated_at = '25.12.2026';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('SCHEMA_FORMAT');
  });

  it('liefert bei leerem Text einen Parse-Fehler', () => {
    const result = validateProject(null);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('SCHEMA_TYPE');
  });
});

describe('Semantische Validierung: Betriebsmittel', () => {
  it('akzeptiert ein minimales gültiges Projekt', () => {
    const result = validateProject(minimalProject());
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.project).not.toBeNull();
    expect(result.resolved).not.toBeNull();
  });

  it('meldet doppelte Knoten-IDs', () => {
    const project = minimalProject();
    project.nodes.push({ ...project.nodes[0]! });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_DUPLICATE_NODE_ID');
  });

  it('meldet doppelte Port-IDs innerhalb eines Knotens', () => {
    const project = minimalProject();
    project.nodes[0]!.ports = [
      { id: 'F1', direction: 'out', device_type: 'MCB', label: 'B16' },
      { id: 'F1', direction: 'out', device_type: 'MCB', label: 'B16' },
    ];
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_DUPLICATE_PORT_ID');
  });

  it('meldet unbekannte Elternknoten', () => {
    const project = minimalProject();
    project.nodes[1]!.parent_id = 'NOPE';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_UNKNOWN_PARENT');
  });

  it('meldet Zyklen in der parent_id-Hierarchie', () => {
    const project = minimalProject();
    project.nodes[0]!.parent_id = 'B';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_PARENT_CYCLE');
  });

  it('meldet Selbstreferenz als Hierarchie-Zyklus', () => {
    const project = minimalProject();
    project.nodes[0]!.parent_id = 'A';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(result.issues.filter((issue) => issue.code === 'E_PARENT_CYCLE')).toHaveLength(1);
  });

  it('verbietet technische Elternbeziehungen über Gewerkgrenzen', () => {
    const project = minimalProject();
    addNode(project, { id: 'G1', parent_id: 'A', type: 'BMZ', system: 'GMA' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_PARENT_SYSTEM_MISMATCH');
  });

  it('meldet unbekannte Orte und Nicht-Räume als location_id', () => {
    const project = minimalProject();
    project.nodes[0]!.location_id = 'NOPE';
    project.nodes[1]!.location_id = 'EG';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_UNKNOWN_LOCATION');
    expect(issueCodes(result.issues)).toContain('E_LOCATION_NOT_ROOM');
  });
});

describe('Semantische Validierung: Räumliche Struktur (spaces)', () => {
  it('meldet doppelte Raum-IDs', () => {
    const project = minimalProject();
    project.spaces.push({ id: 'R1', kind: 'room', parent_id: 'EG', name: 'Raum 1' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_DUPLICATE_SPACE_ID');
  });

  it('meldet unbekannte übergeordnete Strukturen', () => {
    const project = minimalProject();
    project.spaces.push({ id: 'R2', kind: 'room', parent_id: 'NOPE', name: 'Raum 2' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_UNKNOWN_SPACE_PARENT');
  });

  it('meldet fehlende Eltern bei Geschoss und Raum', () => {
    const project = minimalProject();
    project.spaces.push({ id: 'R2', kind: 'room', name: 'Raum 2' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_SPACE_PARENT_MISSING');
  });

  it('achtet auf die erlaubte Raumart des Elternknotens', () => {
    const project = minimalProject();
    project.spaces.push({ id: 'R2', kind: 'room', parent_id: 'BLDG', name: 'Falsch' });
    project.spaces.push({ id: 'EG2', kind: 'floor', parent_id: 'EG', name: 'Falsch' });
    project.spaces.push({ id: 'W', kind: 'building', parent_id: 'EG', name: 'Gebäude mit Eltern' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues).filter((code) => code === 'E_SPACE_PARENT_KIND')).toHaveLength(3);
  });

  it('meldet Zyklen in der Raumhierarchie', () => {
    const project = minimalProject();
    project.spaces.push({ id: 'R2', kind: 'room', parent_id: 'R3', name: 'Raum 2' });
    project.spaces.push({ id: 'R3', kind: 'room', parent_id: 'R2', name: 'Raum 3' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_SPACE_CYCLE');
  });
});

describe('Semantische Validierung: Kanten, Schnittstellen und Ringe', () => {
  it('meldet unbekannte Kantenendpunkte und Ports', () => {
    const project = minimalProject();
    project.edges.push(
      { id: 'E2', from: 'NOPE', to: 'B', system: 'ELT', cable_type: 'X', length_m: 1 },
      { id: 'E3', from: 'A', from_port: 'F9', to: 'B', system: 'ELT', cable_type: 'X', length_m: 1 },
    );
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues).filter((c) => c === 'E_UNKNOWN_EDGE_NODE')).toHaveLength(1);
    expect(issueCodes(result.issues).filter((c) => c === 'E_UNKNOWN_EDGE_PORT')).toHaveLength(1);
  });

  it('meldet doppelte Kanten-IDs und Selbstschleifen', () => {
    const project = minimalProject();
    project.edges.push({ ...project.edges[0]! });
    addEdge(project, { id: 'SELF', from: 'A', to: 'A' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_DUPLICATE_EDGE_ID');
    expect(issueCodes(result.issues)).toContain('E_EDGE_SELF_LOOP');
  });

  it('verlangt, dass das Kantensystem dem abgehenden Knoten entspricht', () => {
    const project = minimalProject();
    project.edges[0]!.system = 'GA';
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_EDGE_SYSTEM_MISMATCH');
  });

  it('akzeptiert Schnittstellenkanten mit Rolle als Versorgung eines anderen Gewerkes', () => {
    const project = minimalProject();
    addNode(project, { id: 'G1', type: 'BMZ', system: 'GMA' });
    addEdge(project, { id: 'IF1', from: 'A', to: 'G1', system: 'ELT', role: 'supply' });
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(issueCodes(result.issues)).not.toContain('W_INTERFACE_ROLE_MISSING');
    expect(issueCodes(result.issues)).not.toContain('E_EDGE_SYSTEM_MISMATCH');
  });

  it('warnt bei Schnittstellenkanten ohne Rolle', () => {
    const project = minimalProject();
    addNode(project, { id: 'G1', type: 'BMZ', system: 'GMA' });
    addEdge(project, { id: 'IF1', from: 'A', to: 'G1', system: 'ELT' });
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(issueCodes(result.issues)).toContain('W_INTERFACE_ROLE_MISSING');
  });

  it('erkennt einen geschlossenen Ring als Info-Befund', () => {
    const project = minimalProject();
    addNode(project, { id: 'G1', type: 'DETECTOR', system: 'GMA' });
    addNode(project, { id: 'G2', type: 'DETECTOR', system: 'GMA' });
    addNode(project, { id: 'G3', type: 'DETECTOR', system: 'GMA' });
    addEdge(project, { id: 'R1', from: 'G1', to: 'G2', system: 'GMA', ring_id: 'L1' });
    addEdge(project, { id: 'R2', from: 'G2', to: 'G3', system: 'GMA', ring_id: 'L1' });
    addEdge(project, { id: 'R3', from: 'G3', to: 'G1', system: 'GMA', ring_id: 'L1' });
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(issueCodes(result.issues)).toContain('I_RING_VALID');
    expect(result.issues.find((issue) => issue.code === 'I_RING_VALID')).toMatchObject({
      severity: 'info',
      ringId: 'L1',
    });
    expect(issueCodes(result.issues)).not.toContain('W_UNMARKED_CYCLE');
  });

  it('meldet einen nicht geschlossenen Ring als Fehler', () => {
    const project = minimalProject();
    addNode(project, { id: 'G1', type: 'DETECTOR', system: 'GMA' });
    addNode(project, { id: 'G2', type: 'DETECTOR', system: 'GMA' });
    addNode(project, { id: 'G3', type: 'DETECTOR', system: 'GMA' });
    addEdge(project, { id: 'R1', from: 'G1', to: 'G2', system: 'GMA', ring_id: 'L1' });
    addEdge(project, { id: 'R2', from: 'G2', to: 'G3', system: 'GMA', ring_id: 'L1' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_RING_NOT_CLOSED');
  });

  it('meldet einen Ring mit Kanten unterschiedlicher Gewerke', () => {
    const project = minimalProject();
    addNode(project, { id: 'G1', type: 'DETECTOR', system: 'GMA' });
    addNode(project, { id: 'G2', type: 'DETECTOR', system: 'GMA' });
    addEdge(project, { id: 'R1', from: 'G1', to: 'G2', system: 'GMA', ring_id: 'L1' });
    addEdge(project, { id: 'R2', from: 'A', to: 'G1', system: 'ELT', ring_id: 'L1' });
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(issueCodes(result.issues)).toContain('E_RING_SYSTEM_MISMATCH');
  });

  it('warnt vor unmarkierten Versorgungszyklen, nicht aber vor Daten-Meshes', () => {
    const project = minimalProject();
    addEdge(project, { id: 'BACK', from: 'B', to: 'A', system: 'ELT', role: 'power' });
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(issueCodes(result.issues)).toContain('W_UNMARKED_CYCLE');

    const dataProject = minimalProject();
    addEdge(dataProject, { id: 'BACK', from: 'B', to: 'A', system: 'ELT', role: 'data' });
    const dataResult = validateProject(dataProject);
    expect(dataResult.valid).toBe(true);
    expect(issueCodes(dataResult.issues)).not.toContain('W_UNMARKED_CYCLE');
  });

  it('meldet doppelte Tags als Warnung, blockiert aber nicht', () => {
    const project = minimalProject();
    project.nodes[2]!.tag = project.nodes[0]!.tag;
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(result.project).not.toBeNull();
    expect(issueCodes(result.issues)).toContain('W_DUPLICATE_TAG');
    expect(result.issues.every((issue) => issue.severity !== 'error')).toBe(true);
  });

  it('meldet doppelte BMKs auch bei unterschiedlichen Tags', () => {
    const project = minimalProject();
    const bmk = { function: 'ELT', location: 'R1', product: 'DEV1' };
    project.nodes[0]!.bmk = bmk;
    project.nodes[1]!.bmk = bmk;
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(issueCodes(result.issues)).toContain('W_DUPLICATE_BMK');
    expect(issueCodes(result.issues)).not.toContain('W_DUPLICATE_TAG');
  });

  it('erkennt BMK-Kennbuchstaben-Konflikte über das Symbol', () => {
    const project = minimalProject();
    project.nodes[0]!.type = 'METER';
    project.nodes[0]!.symbol = 'elt.mcb';
    const result = validateProject(project, { manifest: loadSampleManifest() });
    expect(result.valid).toBe(true);
    expect(issueCodes(result.issues)).toContain('W_BMK_CLASS_MISMATCH');
  });

  it('erkennt BMK-Kennbuchstaben-Konflikte über das Produktpräfix', () => {
    const project = minimalProject();
    project.nodes[0]!.bmk = { product: 'F1' };
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(issueCodes(result.issues)).toContain('W_BMK_CLASS_MISMATCH');
  });

  it('meldet Port-Klassenkonflikte am Port', () => {
    const project = minimalProject();
    project.nodes[0]!.ports = [
      {
        id: 'F1',
        direction: 'out',
        device_type: 'MCB',
        label: 'B16',
        symbol: 'elt.terminal',
        bmk_product: 'F1',
      },
    ];
    const result = validateProject(project, { manifest: loadSampleManifest() });
    expect(result.valid).toBe(true);
    expect(result.issues.some(
      (issue) => issue.code === 'W_BMK_CLASS_MISMATCH' && issue.path === 'nodes[0].ports[0]',
    )).toBe(true);
  });

  it('warnt bei Symbol-IDs, die nicht im Manifest vorkommen', () => {
    const project = minimalProject();
    project.nodes[0]!.symbol = 'unbekannt.symbol';
    const result = validateProject(project, { manifest: loadSampleManifest() });
    expect(result.valid).toBe(true);
    expect(issueCodes(result.issues)).toContain('W_SYMBOL_UNKNOWN');
  });

  it('verknüpft Normalisierungsfehler mit der Validierung', () => {
    const project = minimalProject() as unknown as {
      nodes: unknown[];
      edges: unknown[];
    };
    project.nodes = [
      {
        id: 'P',
        type: 'HVP',
        system: 'ELT',
        location_id: 'R1',
        children: [{ id: 'C', type: 'UV', system: 'ELT', location_id: 'R1', parent_id: 'P' }],
      },
    ];
    project.edges = [];
    const result = validateProject(project);
    expect(result.valid).toBe(false);
    expect(result.project).toBeNull();
    expect(issueCodes(result.issues)).toContain('E_PARENT_CONFLICT');
  });
});

describe('Ortsauflösung in der Analyse', () => {
  it('löst die BMK-Ortskennung aus dem Raumcode auf', () => {
    const project = minimalProject();
    project.nodes[2] = {
      id: 'C',
      parent_id: 'B',
      type: 'SOCKET',
      system: 'ELT',
      location_id: 'R1',
      // kein expliziter Tag → aus BMK abgeleitet
    };
    const result = validateProject(project);
    expect(result.resolved?.['C']).toMatchObject({
      tag: '=ELT+EG-0.01-C',
      tagSource: 'derived',
      bmkSource: 'derived',
      expectedClass: 'X',
    });
  });

  it('erlaubt einen Raum ohne Code (Fallback auf die Raum-ID)', () => {
    const project = minimalProject();
    const space: Space = { id: 'R9', kind: 'room', parent_id: 'EG', name: 'Flur' };
    project.spaces.push(space);
    project.nodes[0]!.location_id = 'R9';
    project.nodes[0]!.tag = undefined;
    const result = validateProject(project);
    expect(result.valid).toBe(true);
    expect(result.resolved?.['A']?.bmk.location).toBe('R9');
  });
});
