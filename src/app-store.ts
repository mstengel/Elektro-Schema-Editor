import { stringify as stringifyYaml } from 'yaml';
import { getExpectedNodeClass, getExpectedPortClass } from './domain/en81346';
import { parseProjectText, type SourceFormat } from './domain/parse';
import { serializeManifest } from './domain/reports';
import type {
  SymbolFormat,
  SymbolManifest,
} from './domain/symbols';
import type { System } from './domain/types';
import { analyzeProjectText, type ProjectAnalysis } from './domain/validation';
import {
  buildManifestIndex,
  createPngAssetFromBlob,
  createSvgAssetFromText,
  SymbolAssetStore,
  type LoadedSymbolAsset,
} from './render/symbols';

export interface LocalSymbolUpload {
  symbolId: string;
  fileName: string;
  format: SymbolFormat;
  asset: LoadedSymbolAsset;
  system: System;
  label: string;
  en81346Class: string;
  previousAsset: LoadedSymbolAsset | undefined;
}

export interface ProjectStoreOptions {
  text: string;
  format: SourceFormat;
  analysis: ProjectAnalysis;
  baseManifest: SymbolManifest | null;
  manifestError: string | null;
  symbolStore: SymbolAssetStore;
}

export interface SymbolUploadMeta {
  system?: System;
  label?: string;
  classLetter?: string;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Liest eine lokale SVG-/PNG-Datei als Symbol-Asset ein (nur im Browser). */
export async function readSymbolUploadFile(
  file: File,
): Promise<{ format: SymbolFormat; asset: LoadedSymbolAsset }> {
  const name = file.name.toLowerCase();
  const isSvg = file.type === 'image/svg+xml' || name.endsWith('.svg');
  const isPng = file.type === 'image/png' || name.endsWith('.png');
  if (!isSvg && !isPng) {
    throw new Error('Nur SVG- oder PNG-Dateien werden unterstützt.');
  }
  if (isSvg) {
    const text = await file.text();
    return { format: 'svg', asset: createSvgAssetFromText(text) };
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const signatureOk =
    bytes.length >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((value, index) => bytes[index] === value);
  if (!signatureOk) {
    throw new Error('Die Datei ist kein gültiges PNG-Bild.');
  }
  return { format: 'png', asset: createPngAssetFromBlob(new Blob([buffer], { type: 'image/png' })) };
}

function safeFileBase(symbolId: string): string {
  const cleaned = symbolId.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '');
  return cleaned.length > 0 ? cleaned : 'symbol';
}

/** Wandelt einen Projektwert in JSON- oder YAML-Text um (deterministisch). */
export function formatProjectSource(project: unknown, target: SourceFormat): string {
  if (target === 'json') {
    return `${JSON.stringify(project, null, 2)}\n`;
  }
  return stringifyYaml(project, { lineWidth: 0 });
}

/**
 * Sitzungsweiter Zustand der Anwendung: Quelltext (Editor), zuletzt gültiges
 * Projekt, Validierungsergebnis sowie lokale Symbol-Uploads. Alle Ansichten
 * (Diagramm, Editor, Symbole, Berichte, Dashboard) lesen aus diesem Store.
 */
export class ProjectStore {
  readonly symbolStore: SymbolAssetStore;

  private readonly originalText: string;
  private readonly originalFormat: SourceFormat;
  private readonly baseManifest: SymbolManifest | null;
  private readonly manifestError: string | null;
  private readonly uploads = new Map<string, LocalSymbolUpload>();
  private readonly listeners = new Set<() => void>();

  private sourceText: string;
  private sourceFormat: SourceFormat;
  private validAnalysis: ProjectAnalysis;
  private draftAnalysis: ProjectAnalysis;
  private lastValidText: string;
  private lastValidFormat: SourceFormat;

  private effectiveManifest: SymbolManifest | null = null;
  private effectiveManifestIndex = new Map();

  constructor(options: ProjectStoreOptions) {
    this.originalText = options.text;
    this.originalFormat = options.format;
    this.sourceText = options.text;
    this.sourceFormat = options.format;
    this.lastValidText = options.text;
    this.lastValidFormat = options.format;
    this.baseManifest = options.baseManifest;
    this.manifestError = options.manifestError;
    this.symbolStore = options.symbolStore;
    this.validAnalysis = options.analysis;
    this.draftAnalysis = options.analysis;
    this.rebuildEffectiveManifest(false);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }

  get text(): string {
    return this.sourceText;
  }

  get format(): SourceFormat {
    return this.sourceFormat;
  }

  /** Zuletzt gültiges Projekt (bleibt bei ungültigem Editor-Entwurf stehen). */
  get analysis(): ProjectAnalysis {
    return this.validAnalysis;
  }

  /** Analyse des aktuellen Quelltexts inkl. Parse-/Validierungsfehlern. */
  get draft(): ProjectAnalysis {
    return this.draftAnalysis;
  }

  get manifest(): SymbolManifest | null {
    return this.effectiveManifest;
  }

  get manifestIndex(): Map<string, import('./domain/symbols').SymbolEntry> {
    return this.effectiveManifestIndex;
  }

  get manifestLoadError(): string | null {
    return this.manifestError;
  }

  get uploadList(): LocalSymbolUpload[] {
    return [...this.uploads.values()].sort((a, b) => (a.symbolId < b.symbolId ? -1 : a.symbolId > b.symbolId ? 1 : 0));
  }

  get canRestoreOriginal(): boolean {
    return this.sourceText !== this.originalText || this.sourceFormat !== this.originalFormat;
  }

  get hasOriginalSource(): boolean {
    return this.originalText.trim().length > 0;
  }

  /** Symbol-Assets, die aktuell wirklich geladen sind (Canvas-fähig). */
  loadedSymbolIds(): Set<string> {
    const ids = new Set<string>();
    for (const symbol of this.effectiveManifest?.symbols ?? []) {
      if (this.symbolStore.getAsset(symbol.id)) ids.add(symbol.id);
    }
    return ids;
  }

  private analyze(text: string, format: SourceFormat): ProjectAnalysis {
    return analyzeProjectText(
      text,
      format,
      this.effectiveManifest ? { manifest: this.effectiveManifest } : {},
    );
  }

  /** Übernimmt einen neuen Quelltext (Editor) und aktualisiert die Analyse. */
  updateSource(text: string, format: SourceFormat = this.sourceFormat): ProjectAnalysis {
    this.sourceText = text;
    this.sourceFormat = format;
    const draft = this.analyze(text, format);
    this.draftAnalysis = draft;
    if (draft.valid && draft.project) {
      this.validAnalysis = draft;
      this.lastValidText = text;
      this.lastValidFormat = format;
    }
    this.emit();
    return draft;
  }

  /** Stellt den ursprünglich geladenen Beispieldatensatz wieder her. */
  restoreOriginal(): void {
    this.updateSource(this.originalText, this.originalFormat);
  }

  /**
   * Wandelt den aktuellen Quelltext in das Zielformat um. Ist der Entwurf
   * nicht parsbar, wird der letzte gültige Stand umgewandelt.
   */
  convertFormat(target: SourceFormat): SourceFormat {
    if (target === this.sourceFormat) return target;
    const parsed = parseProjectText(this.sourceText, this.sourceFormat);
    const value = parsed.ok && parsed.value !== undefined ? parsed.value : (this.validAnalysis.project as unknown);
    const text = formatProjectSource(value, target);
    this.updateSource(text, target);
    return target;
  }

  private rebuildEffectiveManifest(revalidate: boolean): void {
    let effective: SymbolManifest | null = null;
    if (this.baseManifest) {
      const symbols = this.baseManifest.symbols.map((entry) => ({ ...entry }));
      const byId = new Map(symbols.map((entry) => [entry.id, entry]));
      for (const upload of this.uploads.values()) {
        const file = `en60617/${safeFileBase(upload.symbolId)}.${upload.format}`;
        const existing = byId.get(upload.symbolId);
        if (existing) {
          existing.file = file;
          existing.format = upload.format;
          existing.status = 'present';
        } else {
          const entry = {
            id: upload.symbolId,
            system: upload.system,
            label: upload.label,
            en81346_class: upload.en81346Class,
            norm_ref: null,
            file,
            format: upload.format,
            status: 'present' as const,
            license: 'lokal zugeordnet',
          };
          symbols.push(entry);
          byId.set(entry.id, entry);
        }
      }
      effective = { version: this.baseManifest.version, symbols };
    }
    this.effectiveManifest = effective;
    this.effectiveManifestIndex = buildManifestIndex(effective);
    if (!revalidate) return;

    const draft = this.analyze(this.sourceText, this.sourceFormat);
    this.draftAnalysis = draft;
    if (draft.valid && draft.project) {
      this.validAnalysis = draft;
      this.lastValidText = this.sourceText;
      this.lastValidFormat = this.sourceFormat;
    } else {
      this.validAnalysis = this.analyze(this.lastValidText, this.lastValidFormat);
    }
    this.emit();
  }

  private uploadDefaults(
    symbolId: string,
    meta?: SymbolUploadMeta,
  ): { system: System; label: string; en81346Class: string } {
    const baseEntry = this.baseManifest?.symbols.find((entry) => entry.id === symbolId);
    if (baseEntry) {
      return {
        system: baseEntry.system,
        label: baseEntry.label,
        en81346Class: baseEntry.en81346_class,
      };
    }
    const project = this.validAnalysis.project;
    let usageSystem: System | undefined;
    let usageClass: string | undefined;
    if (project) {
      for (const node of project.nodes) {
        if (node.symbol !== symbolId) {
          for (const port of node.ports ?? []) {
            if (port.symbol === symbolId) {
              usageSystem = node.system;
              usageClass = getExpectedPortClass(port.device_type) ?? undefined;
              break;
            }
          }
        } else {
          usageSystem = node.system;
          usageClass = getExpectedNodeClass(node.type) ?? undefined;
        }
        if (usageSystem) break;
      }
    }
    return {
      system: usageSystem ?? meta?.system ?? 'COMMON',
      label: meta?.label ?? symbolId,
      en81346Class: usageClass ?? meta?.classLetter ?? 'A',
    };
  }

  /**
   * Ordnet einer Symbol-ID eine lokale SVG-/PNG-Datei zu. Vorhandene
   * Manifest-Einträge werden für die Sitzung auf `present` gesetzt, unbekannte
   * IDs als neuer Eintrag ergänzt; die Datei steht sofort im Canvas zur Verfügung.
   */
  assignSymbolUpload(
    symbolId: string,
    fileName: string,
    format: SymbolFormat,
    asset: LoadedSymbolAsset,
    meta?: SymbolUploadMeta,
  ): void {
    if (!this.baseManifest) {
      throw new Error('Ohne geladenes Manifest können keine Symbole zugeordnet werden.');
    }
    if (symbolId.trim().length === 0) {
      throw new Error('Symbol-ID darf nicht leer sein.');
    }
    const previous = this.uploads.get(symbolId);
    const defaults = this.uploadDefaults(symbolId, meta);
    const upload: LocalSymbolUpload = {
      symbolId,
      fileName,
      format,
      asset,
      system: defaults.system,
      label: defaults.label,
      en81346Class: defaults.en81346Class,
      previousAsset: previous ? previous.previousAsset : this.symbolStore.getAsset(symbolId),
    };
    this.uploads.set(symbolId, upload);
    this.symbolStore.setAsset(symbolId, asset);
    this.rebuildEffectiveManifest(true);
  }

  /** Entfernt eine lokale Symbolzuordnung und stellt das Manifest wieder her. */
  removeSymbolUpload(symbolId: string): void {
    const upload = this.uploads.get(symbolId);
    if (!upload) return;
    this.uploads.delete(symbolId);
    if (upload.previousAsset) this.symbolStore.setAsset(symbolId, upload.previousAsset);
    else this.symbolStore.removeAsset(symbolId);
    this.rebuildEffectiveManifest(true);
  }

  /** Aktualisiertes `manifest.json` (deterministisch formatiert) für den Download. */
  manifestJson(): string {
    return serializeManifest(this.effectiveManifest ?? { version: '1.0', symbols: [] });
  }
}
