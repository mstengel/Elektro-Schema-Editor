import { readFileSync } from 'node:fs';
import { validateSymbolManifest, type SymbolManifest } from '../src/domain/symbols';
import type { Project } from '../src/domain/types';

export function readSampleManifestJson(): string {
  return readFileSync(new URL('../public/symbols/manifest.json', import.meta.url), 'utf8');
}

export function loadSampleManifest(): SymbolManifest {
  const result = validateSymbolManifest(JSON.parse(readSampleManifestJson()) as unknown);
  if (!result.manifest) {
    throw new Error(`Beispiel-Manifest ist ungültig: ${JSON.stringify(result.issues)}`);
  }
  return result.manifest;
}

export function minimalProject(): Project {
  return {
    meta: {
      project: 'Testprojekt',
      version: '2.0',
      updated_at: '2026-12-25',
    },
    spaces: [
      { id: 'BLDG', kind: 'building', name: 'Testgebäude' },
      { id: 'EG', kind: 'floor', parent_id: 'BLDG', name: 'Erdgeschoss' },
      { id: 'R1', kind: 'room', parent_id: 'EG', name: 'Raum 1', code: 'EG-0.01' },
    ],
    nodes: [
      {
        id: 'A',
        type: 'HVP',
        system: 'ELT',
        location_id: 'R1',
        tag: '=ELT+EG-0.01-A',
        symbol: 'elt.hvp',
      },
      {
        id: 'B',
        parent_id: 'A',
        type: 'UV',
        system: 'ELT',
        location_id: 'R1',
        tag: '=ELT+EG-0.01-B',
        symbol: 'elt.uv',
      },
      {
        id: 'C',
        parent_id: 'B',
        type: 'SOCKET',
        system: 'ELT',
        location_id: 'R1',
        tag: '=ELT+EG-0.01-C',
        symbol: 'elt.socket',
      },
    ],
    edges: [
      {
        id: 'E1',
        from: 'A',
        to: 'B',
        system: 'ELT',
        cable_type: 'NYM-J 5x16',
        length_m: 10,
      },
    ],
  };
}
