import { describe, expect, it } from 'vitest';
import { normalizeProjectDocument } from '../src/domain/normalize';

describe('Normalisierung Outliner-YAML → flaches Modell', () => {
  it('wandelt children in parent_id um und behält die Präorder-Reihenfolge', () => {
    const result = normalizeProjectDocument({
      meta: { project: 'P', version: '2.0', updated_at: '2026-12-25' },
      spaces: [{ id: 'BLDG', kind: 'building', name: 'Gebäude' }],
      nodes: [
        {
          id: 'ROOT',
          type: 'HVP',
          system: 'ELT',
          location_id: 'R1',
          children: [
            { id: 'L1', type: 'UV', system: 'ELT', location_id: 'R1', children: [
              { id: 'D1', type: 'SOCKET', system: 'ELT', location_id: 'R1' },
            ] },
            { id: 'L2', type: 'UV', system: 'ELT', location_id: 'R1' },
          ],
        },
      ],
      edges: [],
    });
    expect(result.issues).toEqual([]);
    const project = result.project as { nodes: Array<Record<string, unknown>> };
    expect(project.nodes.map((n) => n.id)).toEqual(['ROOT', 'L1', 'D1', 'L2']);
    expect(project.nodes.map((n) => n.parent_id)).toEqual([undefined, 'ROOT', 'L1', 'ROOT']);
    expect(project.nodes.every((n) => !('children' in n))).toBe(true);
  });

  it('flacht auch die Raumhierarchie (spaces) zu parent_id ab', () => {
    const result = normalizeProjectDocument({
      spaces: [
        {
          id: 'BLDG',
          kind: 'building',
          name: 'Gebäude',
          children: [
            {
              id: 'EG',
              kind: 'floor',
              name: 'EG',
              children: [{ id: 'R1', kind: 'room', name: 'Wohnen' }],
            },
          ],
        },
      ],
      nodes: [],
      edges: [],
    });
    expect(result.issues).toEqual([]);
    const project = result.project as { spaces: Array<Record<string, unknown>> };
    expect(project.spaces.map((s) => s.id)).toEqual(['BLDG', 'EG', 'R1']);
    expect(project.spaces.map((s) => s.parent_id)).toEqual([undefined, 'BLDG', 'EG']);
    expect(project.spaces.every((s) => !('children' in s))).toBe(true);
  });

  it('meldet einen Raum-Konflikt bei verschachteltem parent_id', () => {
    const result = normalizeProjectDocument({
      spaces: [
        { id: 'BLDG', kind: 'building', name: 'G', children: [{ id: 'EG', kind: 'floor', parent_id: 'BLDG', name: 'EG' }] },
      ],
      nodes: [],
      edges: [],
    });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ severity: 'error', code: 'E_PARENT_CONFLICT' });
  });

  it('lässt die flache kanonische Form mit parent_id unverändert', () => {
    const flat = {
      spaces: [{ id: 'BLDG', kind: 'building', name: 'G' }],
      nodes: [{ id: 'A', parent_id: 'ROOT' }, { id: 'ROOT' }],
      edges: [],
    };
    const result = normalizeProjectDocument(flat);
    expect(result.issues).toEqual([]);
    expect(result.project).toEqual(flat);
  });

  it('meldet einen Konflikt, wenn ein verschachtelter Knoten zusätzlich parent_id trägt', () => {
    const result = normalizeProjectDocument({
      nodes: [
        {
          id: 'P',
          children: [{ id: 'C', parent_id: 'P' }],
        },
      ],
      edges: [],
    });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({
      severity: 'error',
      code: 'E_PARENT_CONFLICT',
      nodeId: 'C',
    });
    const project = result.project as { nodes: Array<Record<string, unknown>> };
    expect(project.nodes[1]?.parent_id).toBe('P');
    expect(project.nodes[1]).not.toHaveProperty('children');
  });

  it('meldet children, das keine Liste ist', () => {
    const result = normalizeProjectDocument({
      nodes: [{ id: 'P', children: { id: 'C' } }],
      edges: [],
    });
    expect(result.issues[0]).toMatchObject({
      severity: 'error',
      code: 'E_INVALID_CHILDREN',
    });
  });

  it('ist bei nicht-objektartiger Eingabe defensiv', () => {
    expect(normalizeProjectDocument(null)).toEqual({ project: null, issues: [] });
    expect(normalizeProjectDocument('text')).toEqual({ project: 'text', issues: [] });
    expect(normalizeProjectDocument({ nodes: 'keine-liste' }).issues).toEqual([]);
  });

  it('erkennt zyklische Objektverschachtelung', () => {
    const cyclic: Record<string, unknown> = { id: 'A' };
    cyclic.children = [cyclic];
    const result = normalizeProjectDocument({ nodes: [cyclic], edges: [] });
    expect(result.issues.some((issue) => issue.code === 'E_NESTING_CYCLE')).toBe(true);
  });
});
