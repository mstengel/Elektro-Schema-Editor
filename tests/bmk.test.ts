import { describe, expect, it } from 'vitest';
import {
  deriveBmk,
  formatBmkTag,
  resolveNodeBmk,
  resolveProjectBmks,
} from '../src/domain/bmk';
import type { ProjectNode, Space } from '../src/domain/types';

function node(overrides: Partial<ProjectNode> = {}): ProjectNode {
  return {
    id: 'N-01',
    type: 'SOCKET',
    system: 'ELT',
    location_id: 'EG-0.01',
    ...overrides,
  };
}

const RAUM_EG: Space = {
  id: 'EG-0.01',
  kind: 'room',
  parent_id: 'EG',
  name: 'Wohnzimmer',
  code: 'EG.01',
};

describe('BMK- und Tag-Ableitung', () => {
  it('nutzt deterministische Fallbacks, wenn keine BMK angegeben ist', () => {
    const resolved = resolveNodeBmk(node(), 'EG-0.01');
    expect(resolved.bmk).toEqual({
      function: 'ELT',
      location: 'EG-0.01',
      product: 'N-01',
    });
    expect(resolved.tag).toBe('=ELT+EG-0.01-N-01');
    expect(resolved.tagSource).toBe('derived');
    expect(resolved.bmkSource).toBe('derived');
  });

  it('nutzt den Raumcode des zugeordneten Raums als Ortskennung', () => {
    const resolved = resolveNodeBmk(node({ location_id: RAUM_EG.id }), RAUM_EG);
    expect(resolved.bmk.location).toBe('EG.01');
    expect(resolved.tag).toBe('=ELT+EG.01-N-01');
  });

  it('fällt auf die Raum-ID zurück, wenn der Raum keinen Code hat', () => {
    const resolved = resolveNodeBmk(
      node(),
      { id: 'R-9', kind: 'room', parent_id: 'EG', name: 'Flur' },
    );
    expect(resolved.bmk.location).toBe('R-9');
  });

  it('ergänzt nur fehlende BMK-Teile aus System, Raum und ID', () => {
    const resolved = resolveNodeBmk(
      node({ bmk: { function: 'GA', product: 'S1' }, location_id: 'OG-0.02' }),
      'OG-0.02',
    );
    expect(resolved.bmk).toEqual({ function: 'GA', location: 'OG-0.02', product: 'S1' });
    expect(resolved.tag).toBe('=GA+OG-0.02-S1');
    expect(resolved.bmkSource).toBe('mixed');
  });

  it('leitet den Tag aus vollständiger BMK ab, wenn tag fehlt', () => {
    const resolved = resolveNodeBmk(
      node({ bmk: { function: 'ELT', location: 'EG.01', product: 'HVP01' } }),
      RAUM_EG,
    );
    expect(resolved.tag).toBe('=ELT+EG.01-HVP01');
    expect(resolved.tagSource).toBe('derived');
    expect(resolved.bmkSource).toBe('explicit');
  });

  it('bevorzugt expliziten tag gegenüber der BMK-Ableitung', () => {
    const resolved = resolveNodeBmk(
      node({
        tag: '=CUSTOM+ORT-GERÄT',
        bmk: { function: 'ELT', location: 'EG.01', product: 'HVP01' },
      }),
      RAUM_EG,
    );
    expect(resolved.tag).toBe('=CUSTOM+ORT-GERÄT');
    expect(resolved.tagSource).toBe('explicit');
    expect(formatBmkTag(resolved.bmk)).toBe('=ELT+EG.01-HVP01');
  });

  it('trimmt BMK-Teile und ignoriert leere Ersatzwerte', () => {
    const bmk = deriveBmk(
      node({ bmk: { function: '  GA  ', location: '   ', product: '' } }),
      RAUM_EG,
    );
    expect(bmk).toEqual({ function: 'GA', location: 'EG.01', product: 'N-01' });
  });

  it('fällt ohne Raum auf "-" als Ortskennung zurück', () => {
    const bmk = deriveBmk(node(), undefined);
    expect(bmk.location).toBe('-');
  });

  it('erstellt eine Zuordnung pro Knoten-ID, ohne Duplikate zu überschreiben', () => {
    const nodes = [
      node({ id: 'N-01', bmk: { product: 'FIRST' } }),
      node({ id: 'N-01', bmk: { product: 'SECOND' } }),
      node({ id: 'N-02' }),
    ];
    const spaces = new Map<string, Space>([['EG-0.01', RAUM_EG]]);
    const resolved = resolveProjectBmks(nodes, spaces);
    expect(resolved['N-01']?.bmk.product).toBe('FIRST');
    expect(resolved['N-01']?.bmk.location).toBe('EG.01');
    expect(resolved['N-02']?.bmk.product).toBe('N-02');
  });
});
