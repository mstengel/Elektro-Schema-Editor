import { describe, expect, it } from 'vitest';
import sampleProjectYaml from '../src/data/examples/project.yaml?raw';
import { formatProjectSource, ProjectStore } from '../src/app-store';
import { validateSymbolManifest } from '../src/domain/symbols';
import { analyzeProjectText } from '../src/domain/validation';
import { SymbolAssetStore, type LoadedSymbolAsset } from '../src/render/symbols';
import { loadSampleManifest, minimalProject } from './helpers';

function createStore() {
  const manifest = loadSampleManifest();
  const analysis = analyzeProjectText(sampleProjectYaml, 'yaml', { manifest });
  const symbolStore = new SymbolAssetStore();
  const store = new ProjectStore({
    text: sampleProjectYaml,
    format: 'yaml',
    analysis,
    baseManifest: manifest,
    manifestError: null,
    symbolStore,
  });
  return { store, manifest, symbolStore, analysis };
}

const FAKE_SVG: LoadedSymbolAsset = {
  format: 'svg',
  viewBox: '0 0 32 32',
  inner: '<rect x="2" y="2" width="28" height="28"/>',
};

describe('ProjectStore (M3-Sitzungszustand)', () => {
  it('startet mit dem gültigen Beispielprojekt und unverändertem Manifest', () => {
    const { store, manifest } = createStore();
    expect(store.format).toBe('yaml');
    expect(store.text).toBe(sampleProjectYaml);
    expect(store.analysis.valid).toBe(true);
    expect(store.analysis.project?.meta.project).toBe('Beispielgebäude');
    expect(store.draft).toBe(store.analysis);
    expect(store.manifest?.symbols).toHaveLength(19);
    expect(store.manifestIndex.get('gma.smoke_detector')?.status).toBe('missing');
    expect(store.canRestoreOriginal).toBe(false);
    expect(store.uploadList).toHaveLength(0);
    expect(manifest.symbols).toHaveLength(19);
  });

  it('behält bei ungültigem Editorstand das letzte gültige Projekt', () => {
    const { store } = createStore();
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    const invalid = store.updateSource('meta: [unterminated', 'yaml');
    expect(invalid.valid).toBe(false);
    expect(invalid.project).toBeNull();
    expect(invalid.issues[0]).toMatchObject({ severity: 'error', code: 'E_YAML_PARSE' });
    expect(store.text).toBe('meta: [unterminated');
    expect(store.analysis.valid).toBe(true);
    expect(store.analysis.project?.meta.project).toBe('Beispielgebäude');
    expect(store.draft.valid).toBe(false);
    expect(store.canRestoreOriginal).toBe(true);

    const changedYaml = sampleProjectYaml.replace('project: Beispielgebäude', 'project: Geändertes Büro');
    const valid = store.updateSource(changedYaml, 'yaml');
    expect(valid.valid).toBe(true);
    expect(store.analysis.project?.meta.project).toBe('Geändertes Büro');
    expect(store.draft).toBe(valid);
    expect(notifications).toBe(2);

    unsubscribe();
    store.updateSource('noch kaputt: [', 'yaml');
    expect(notifications).toBe(2);
    expect(store.analysis.project?.meta.project).toBe('Geändertes Büro');
  });

  it('wandelt das Projekt zwischen YAML und JSON um (auch aus ungültigem Entwurf)', () => {
    const { store } = createStore();
    const changedYaml = sampleProjectYaml.replace('project: Beispielgebäude', 'project: Geändertes Büro');
    store.updateSource(changedYaml, 'yaml');

    expect(store.convertFormat('json')).toBe('json');
    expect(store.format).toBe('json');
    expect(store.canRestoreOriginal).toBe(true);
    const parsedJson = JSON.parse(store.text) as { meta: { project: string } };
    expect(parsedJson.meta.project).toBe('Geändertes Büro');
    expect(store.draft.valid).toBe(true);

    store.updateSource('{ "meta": kaputt', 'json');
    expect(store.draft.valid).toBe(false);
    expect(store.convertFormat('yaml')).toBe('yaml');
    expect(store.format).toBe('yaml');
    expect(store.text).toContain('project: Geändertes Büro');
    expect(store.draft.valid).toBe(true);
    expect(store.analysis.project?.meta.project).toBe('Geändertes Büro');
  });

  it('konvertiert das Format deterministisch und stellt die Beispieldaten wieder her', () => {
    const project = minimalProject();
    const jsonText = formatProjectSource(project, 'json');
    const yamlText = formatProjectSource(project, 'yaml');
    expect(JSON.parse(jsonText)).toEqual(project);
    expect(yamlText).toContain('project: Testprojekt');
    expect(formatProjectSource(project, 'json')).toBe(jsonText);

    const { store } = createStore();
    store.updateSource(yamlText, 'yaml');
    expect(store.analysis.project?.meta.project).toBe('Testprojekt');
    store.restoreOriginal();
    expect(store.text).toBe(sampleProjectYaml);
    expect(store.format).toBe('yaml');
    expect(store.canRestoreOriginal).toBe(false);
    expect(store.analysis.project?.meta.project).toBe('Beispielgebäude');
  });

  it('ordnet einer fehlenden Symbol-ID eine lokale Datei zu und exportiert das Manifest', () => {
    const { store, symbolStore } = createStore();
    expect(store.manifestIndex.get('gma.smoke_detector')).toMatchObject({
      status: 'missing',
      file: null,
    });

    store.assignSymbolUpload('gma.smoke_detector', 'rauchmelder.svg', 'svg', FAKE_SVG);
    expect(symbolStore.getAsset('gma.smoke_detector')).toBe(FAKE_SVG);
    expect(store.loadedSymbolIds().has('gma.smoke_detector')).toBe(true);
    expect(store.manifestIndex.get('gma.smoke_detector')).toMatchObject({
      status: 'present',
      file: 'en60617/gma.smoke_detector.svg',
      format: 'svg',
      system: 'GMA',
      label: 'Rauchmelder',
    });
    expect(store.uploadList.map((upload) => upload.symbolId)).toEqual(['gma.smoke_detector']);
    expect(store.draft.valid).toBe(true);

    const exported = store.manifestJson();
    expect(exported.endsWith('\n')).toBe(true);
    const reparsed = validateSymbolManifest(JSON.parse(exported));
    expect(reparsed.valid).toBe(true);
    expect(reparsed.manifest?.symbols).toHaveLength(19);
    expect(reparsed.manifest?.symbols.find((entry) => entry.id === 'gma.smoke_detector')).toMatchObject({
      status: 'present',
      file: 'en60617/gma.smoke_detector.svg',
    });

    store.removeSymbolUpload('gma.smoke_detector');
    expect(symbolStore.getAsset('gma.smoke_detector')).toBeUndefined();
    expect(store.manifestIndex.get('gma.smoke_detector')).toMatchObject({
      status: 'missing',
      file: null,
    });
    expect(store.uploadList).toHaveLength(0);
    expect(store.manifest?.symbols.find((entry) => entry.id === 'gma.smoke_detector')?.status).toBe('missing');
  });

  it('ergänzt unbekannte Projekt-Symbole als neuen Manifest-Eintrag', () => {
    const { store } = createStore();
    const project = minimalProject();
    project.nodes.push({
      id: 'X1',
      type: 'SOCKET',
      system: 'ELT',
      location_id: 'R1',
      tag: '=ELT+EG-0.01-X1',
      symbol: 'custom.socket',
    });
    store.updateSource(formatProjectSource(project, 'json'), 'json');
    expect(store.draft.valid).toBe(true);

    const png: LoadedSymbolAsset = { format: 'png', href: 'blob:test' };
    store.assignSymbolUpload('custom.socket', 'steckdose.png', 'png', png);
    expect(store.manifestIndex.get('custom.socket')).toMatchObject({
      system: 'ELT',
      en81346_class: 'X',
      status: 'present',
      file: 'en60617/custom.socket.png',
      format: 'png',
      label: 'custom.socket',
    });
    expect(store.manifest?.symbols).toHaveLength(20);
    const reparsed = validateSymbolManifest(JSON.parse(store.manifestJson()));
    expect(reparsed.valid).toBe(true);

    store.removeSymbolUpload('custom.socket');
    expect(store.manifest?.symbols).toHaveLength(19);
    expect(store.manifestIndex.get('custom.socket')).toBeUndefined();
    expect(store.symbolStore.getAsset('custom.socket')).toBeUndefined();
  });

  it('verweigert Uploads ohne geladenes Manifest', () => {
    const analysis = analyzeProjectText(sampleProjectYaml, 'yaml');
    const store = new ProjectStore({
      text: sampleProjectYaml,
      format: 'yaml',
      analysis,
      baseManifest: null,
      manifestError: 'Manifest fehlt',
      symbolStore: new SymbolAssetStore(),
    });
    expect(store.manifest).toBeNull();
    expect(store.manifestLoadError).toBe('Manifest fehlt');
    expect(() => store.assignSymbolUpload('elt.hvp', 'a.svg', 'svg', FAKE_SVG)).toThrow(/Manifest/);
    expect(store.manifestJson()).toContain('"symbols": []');
  });
});
