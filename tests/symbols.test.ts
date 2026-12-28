import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildSymbolTable,
  isSafeSymbolPath,
  validateSymbolManifest,
  type SymbolManifest,
} from '../src/domain/symbols';
import { loadSampleManifest, minimalProject, readSampleManifestJson } from './helpers';

function cloneManifest(): SymbolManifest {
  return structuredClone(loadSampleManifest());
}

describe('Symbol-Manifest', () => {
  it('validiert das mitgelieferte Manifest', () => {
    const result = validateSymbolManifest(JSON.parse(readSampleManifestJson()) as unknown);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.manifest?.symbols.length).toBeGreaterThan(0);
  });

  it('stellt sicher, dass alle present-Symbole als SVG-Dateien existieren', () => {
    const manifest = loadSampleManifest();
    for (const symbol of manifest.symbols.filter((entry) => entry.status === 'present')) {
      expect(symbol.file).not.toBeNull();
      const svg = readFileSync(
        new URL(`../public/symbols/${symbol.file ?? ''}`, import.meta.url),
        'utf8',
      );
      expect(svg).toContain('<svg');
      expect(svg).toContain('currentColor');
    }
  });

  it('meldet Schemafehler im Manifest', () => {
    const result = validateSymbolManifest({ symbols: [] });
    expect(result.valid).toBe(false);
    expect(result.manifest).toBeNull();
    expect(result.issues.some((issue) => issue.code === 'SCHEMA_REQUIRED')).toBe(true);
  });

  it('meldet doppelte Symbol-IDs', () => {
    const manifest = cloneManifest();
    manifest.symbols.push({ ...manifest.symbols[0]! });
    const result = validateSymbolManifest(manifest);
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'E_DUPLICATE_SYMBOL_ID')).toBe(true);
  });

  it('verlangt eine Datei für present-Symbole', () => {
    const manifest = cloneManifest();
    manifest.symbols[0]!.file = null;
    const result = validateSymbolManifest(manifest);
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'E_SYMBOL_FILE_REQUIRED')).toBe(true);
  });

  it('warnt bei missing-Symbol mit Datei, bleibt aber gültig', () => {
    const manifest = cloneManifest();
    const entry = manifest.symbols.find((symbol) => symbol.status === 'missing')!;
    entry.file = 'en60617/foo.svg';
    const result = validateSymbolManifest(manifest);
    expect(result.valid).toBe(true);
    expect(result.issues.some((issue) => issue.code === 'W_SYMBOL_STATUS_FILE')).toBe(true);
  });

  it('prüft Dateipfade auf Pfadausbrüche', () => {
    expect(isSafeSymbolPath('en60617/elt.mcb.svg')).toBe(true);
    expect(isSafeSymbolPath('custom/uploaded/foo.png')).toBe(true);
    expect(isSafeSymbolPath('../secret.svg')).toBe(false);
    expect(isSafeSymbolPath('a/../../b.svg')).toBe(false);
    expect(isSafeSymbolPath('/absolute.svg')).toBe(false);
    expect(isSafeSymbolPath('C:\\temp\\x.svg')).toBe(false);
    expect(isSafeSymbolPath('a\\b.svg')).toBe(false);
    expect(isSafeSymbolPath('a//b.svg')).toBe(false);
    expect(isSafeSymbolPath('a/./b.svg')).toBe(false);
    expect(isSafeSymbolPath('a/b.svg?x=1')).toBe(false);
    expect(isSafeSymbolPath('   ')).toBe(false);
  });

  it('bestimmt Tabellenstatus ok, unused und missing', () => {
    const project = minimalProject();
    project.nodes[0]!.symbol = 'elt.mcb';
    const manifest = loadSampleManifest();
    const rows = buildSymbolTable(project, manifest);

    const socket = rows.find((row) => row.id === 'elt.socket');
    expect(socket).toMatchObject({ tableStatus: 'ok', usageCount: 1, source: 'manifest' });

    const mccb = rows.find((row) => row.id === 'elt.mccb');
    expect(mccb).toMatchObject({ tableStatus: 'unused', usageCount: 0 });

    const smoke = rows.find((row) => row.id === 'gma.smoke_detector');
    expect(smoke).toMatchObject({ tableStatus: 'missing', usageCount: 0 });
  });

  it('ergänzt projektseitig referenzierte unbekannte Symbole als missing-Zeile', () => {
    const project = minimalProject();
    project.nodes[0]!.symbol = 'nicht.im.manifest';
    const rows = buildSymbolTable(project, loadSampleManifest());
    const row = rows.find((entry) => entry.id === 'nicht.im.manifest');
    expect(row).toMatchObject({
      source: 'project',
      tableStatus: 'missing',
      status: 'missing',
      usageCount: 1,
    });
  });
});
