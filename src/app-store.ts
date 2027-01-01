import { stringify as stringifyYaml } from 'yaml';
import { expectedNodeClass, resolveNodeSymbol, resolveProjectDefinitions } from './domain/definitions';
import { getExpectedPortClass } from './domain/en81346';
import { createEmptyProject, mergeSchemaDefinitions } from './domain/model-commands';
import type { SourceFormat } from './domain/parse';
import { parseSchemaTemplate, serializeSchemaTemplate, type SchemaTemplateAnalysis } from './domain/schema-template';
import { serializeManifest } from './domain/reports';
import type {
  SymbolFormat,
  SymbolManifest,
} from './domain/symbols';
import type { Project, ProjectMeta, System } from './domain/types';
import {
  analyzeProjectText,
  validateProject,
  type ProjectAnalysis,
} from './domain/validation';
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
  /** Optionaler Beispieldatensatz, der per „Beispieldaten laden“ ins Projekt kommt. */
  example?: { text: string; format: SourceFormat };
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

/** Heutiges Datum als ISO-Kalendertag (lokale Zeitzone, Format JJJJ-MM-TT). */
export function todayIsoDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const HISTORY_LIMIT = 100;

interface HistoryEntry {
  label: string;
  project: Project;
}

const EMPTY_PROJECT: Project = {
  meta: { project: 'Kein Projekt', version: '0.0', updated_at: '—' },
  spaces: [],
  nodes: [],
  edges: [],
};

function cloneProject(project: Project): Project {
  return structuredClone(project);
}

function sameProject(a: Project, b: Project): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Sitzungsweiter Zustand der Anwendung: modellzentrischer Kern (kanonisches
 * Projekt als Wahrheit), Quelltext für den Expertenmodus, zuletzt gültiges
 * Projekt, Validierungsergebnis, Undo/Redo sowie lokale Symbol-Uploads. Alle
 * Ansichten (Diagramm, Workbench, Symbole, Berichte, Dashboard) lesen hier.
 */
export class ProjectStore {
  readonly symbolStore: SymbolAssetStore;

  private readonly originalText: string;
  private readonly originalFormat: SourceFormat;
  private readonly baseManifest: SymbolManifest | null;
  private readonly manifestError: string | null;
  private readonly example: { text: string; format: SourceFormat } | null;
  private readonly uploads = new Map<string, LocalSymbolUpload>();
  private readonly listeners = new Set<() => void>();
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];

  private sourceText: string;
  private sourceFormat: SourceFormat;
  /** Arbeitsmodell (kann bei Command-Verletzungen auch ungültig sein). */
  private currentModel: Project;
  private modelAnalysis: ProjectAnalysis;
  private validAnalysis: ProjectAnalysis;
  private draftAnalysis: ProjectAnalysis;
  /** true, solange der Entwurf aus dem Textmodus stammt und (noch) ungültig ist. */
  private textDraftActive = false;

  private effectiveManifest: SymbolManifest | null = null;
  private effectiveManifestIndex = new Map();

  constructor(options: ProjectStoreOptions) {
    this.originalText = options.text;
    this.originalFormat = options.format;
    this.sourceText = options.text;
    this.sourceFormat = options.format;
    this.baseManifest = options.baseManifest;
    this.manifestError = options.manifestError;
    this.example = options.example ?? null;
    this.symbolStore = options.symbolStore;
    this.validAnalysis = options.analysis;
    this.draftAnalysis = options.analysis;
    this.modelAnalysis = options.analysis;
    this.currentModel = cloneProject(options.analysis.project ?? EMPTY_PROJECT);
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

  /** Aktuelles Arbeitsmodell der Workbench (auch bei ungültigen Befunden). */
  get model(): Project {
    return this.currentModel;
  }

  /** Validierung des Arbeitsmodells (unabhängig vom Textentwurf). */
  get modelDraft(): ProjectAnalysis {
    return this.modelAnalysis;
  }

  /** true, solange ein (ggf. ungültiger) Entwurf aus dem Quelltext-Editor vorliegt. */
  get hasTextDraft(): boolean {
    return this.textDraftActive;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoLabel(): string | null {
    return this.undoStack[this.undoStack.length - 1]?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.redoStack[this.redoStack.length - 1]?.label ?? null;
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

  get hasExample(): boolean {
    return this.example !== null;
  }

  /** Lädt die mitgelieferten Beispieldaten als normalen, widerrufbaren Schritt. */
  loadExample(): ProjectAnalysis {
    if (!this.example) {
      return {
        valid: false,
        project: null,
        issues: [
          {
            severity: 'error',
            code: 'EXAMPLE_MISSING',
            message: 'Es sind keine Beispieldaten hinterlegt.',
          },
        ],
        resolved: null,
      };
    }
    return this.importProject(this.example.text, this.example.format, 'Beispieldaten laden');
  }

  /** Symbol-Assets, die aktuell wirklich geladen sind (Canvas-fähig). */
  loadedSymbolIds(): Set<string> {
    const ids = new Set<string>();
    for (const symbol of this.effectiveManifest?.symbols ?? []) {
      if (this.symbolStore.getAsset(symbol.id)) ids.add(symbol.id);
    }
    return ids;
  }

  private validationOptions(): { manifest?: SymbolManifest } {
    return this.effectiveManifest ? { manifest: this.effectiveManifest } : {};
  }

  private analyze(text: string, format: SourceFormat): ProjectAnalysis {
    return analyzeProjectText(text, format, this.validationOptions());
  }

  private analyzeModel(project: Project): ProjectAnalysis {
    return validateProject(project, this.validationOptions());
  }

  private pushUndo(label: string, project: Project): void {
    this.undoStack.push({ label, project: cloneProject(project) });
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /**
   * Übernimmt einen neuen Quelltext (Experten-Editor) und aktualisiert die
   * Analyse. Gültige Texte ersetzen das Modell (ein Undo-Schritt); ungültige
   * bleiben als Entwurf stehen, das letzte gültige Projekt bleibt aktiv.
   */
  updateSource(text: string, format: SourceFormat = this.sourceFormat): ProjectAnalysis {
    this.sourceText = text;
    this.sourceFormat = format;
    const draft = this.analyze(text, format);
    this.draftAnalysis = draft;
    if (draft.valid && draft.project) {
      const nextModel = cloneProject(draft.project);
      if (!sameProject(nextModel, this.currentModel)) {
        this.pushUndo('Quelltext bearbeiten', this.currentModel);
      }
      this.currentModel = nextModel;
      this.modelAnalysis = draft;
      this.validAnalysis = draft;
      this.textDraftActive = false;
    } else {
      this.textDraftActive = true;
    }
    this.emit();
    return draft;
  }

  /**
   * Führt eine Modelländerung (Command) als Transaktion aus. Bei einem
   * strukturellen Fehler (z. B. doppelte ID) bleibt das Modell unverändert.
   * Semantische Befunde dürfen entstehen und werden als Befunde gemeldet.
   */
  applyModelChange(label: string, change: (project: Project) => Project): ProjectAnalysis {
    const before = cloneProject(this.currentModel);
    const next = change(cloneProject(this.currentModel));
    const analysis = this.analyzeModel(next);
    if (!sameProject(before, next)) {
      this.pushUndo(label, before);
      this.currentModel = next;
      this.modelAnalysis = analysis;
      this.textDraftActive = false;
      this.sourceText = formatProjectSource(next, this.sourceFormat === 'json' ? 'json' : 'yaml');
      if (analysis.valid && analysis.project) {
        this.validAnalysis = analysis;
      } else {
        // Letztes gültiges Projekt aktiv lassen; die Workbench zeigt den Entwurf.
        this.draftAnalysis = analysis;
      }
    }
    this.draftAnalysis = analysis;
    this.emit();
    return analysis;
  }

  /**
   * Legt ein leeres Projekt an (ein Undo-Schritt; Quelltext wird synchronisiert).
   * Mit `withSchema` werden die wirksamen Gewerke und Knotentypen übernommen,
   * Orte/Geräte/Kabel bleiben leer.
   */
  newProject(meta: Partial<ProjectMeta> = {}, options: { withSchema?: boolean } = {}): ProjectAnalysis {
    const next: ProjectMeta = {
      project: meta.project ?? 'Neues Projekt',
      version: meta.version ?? '0.1',
      updated_at: meta.updated_at ?? todayIsoDate(),
      ...(meta.description !== undefined ? { description: meta.description } : {}),
    };
    const schema = options.withSchema
      ? (() => {
          const defs = resolveProjectDefinitions(this.currentModel);
          return { systems: defs.systems, node_types: defs.nodeTypes };
        })()
      : undefined;
    return this.applyModelChange(
      options.withSchema ? 'Neues Projekt mit Schema anlegen' : 'Neues Projekt anlegen',
      () => createEmptyProject(next, schema),
    );
  }

  /** Legt ein leeres Projekt an und übernimmt die wirksamen Gewerke/Knotentypen. */
  newProjectWithSchema(meta: Partial<ProjectMeta> = {}): ProjectAnalysis {
    return this.newProject(meta, { withSchema: true });
  }

  /** Serielle Schema-Vorlage (nur Gewerke und Knotentypen) des Arbeitsmodells. */
  exportSchema(): string {
    return serializeSchemaTemplate(this.currentModel);
  }

  /**
   * Importiert eine Schema-Vorlage additiv als einen Undo-Schritt. Konflikte
   * oder ungültige Dateien lassen das Arbeitsmodell unverändert.
   */
  importSchema(text: string, undoLabel = 'Schema importieren'): SchemaTemplateAnalysis {
    const parsed = parseSchemaTemplate(text);
    if (!parsed.valid || !parsed.template) return parsed;
    const template = parsed.template;
    try {
      this.applyModelChange(undoLabel, (current) =>
        mergeSchemaDefinitions(current, template.systems, template.node_types),
      );
      return parsed;
    } catch (error) {
      return {
        valid: false,
        template: null,
        issues: [
          {
            severity: 'error',
            code: 'E_SCHEMA_IMPORT',
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
  }

  /**
   * Importiert einen vollständigen Projekttext (YAML/JSON). Nur ein gültiges
   * Projekt ersetzt das Arbeitsmodell; bei Fehlern bleibt der Stand unverändert.
   */
  importProject(
    text: string,
    format: SourceFormat = this.sourceFormat,
    undoLabel = 'Projekt importieren',
  ): ProjectAnalysis {
    const analysis = this.analyze(text, format);
    if (!analysis.valid || !analysis.project) return analysis;
    const nextModel = cloneProject(analysis.project);
    if (!sameProject(nextModel, this.currentModel)) {
      this.pushUndo(undoLabel, this.currentModel);
    }
    this.currentModel = nextModel;
    this.modelAnalysis = analysis;
    this.validAnalysis = analysis;
    this.draftAnalysis = analysis;
    this.textDraftActive = false;
    this.sourceFormat = format;
    this.sourceText = formatProjectSource(nextModel, format);
    this.emit();
    return analysis;
  }

  /** Serialisiert das aktuelle Arbeitsmodell kanonisch im Zielformat. */
  serializeProject(format: SourceFormat = this.sourceFormat): string {
    return formatProjectSource(this.currentModel, format);
  }

  private restoreSnapshot(snapshot: Project): void {
    const analysis = this.analyzeModel(snapshot);
    this.currentModel = cloneProject(snapshot);
    this.modelAnalysis = analysis;
    this.draftAnalysis = analysis;
    this.textDraftActive = false;
    this.sourceText = formatProjectSource(snapshot, this.sourceFormat === 'json' ? 'json' : 'yaml');
    if (analysis.valid && analysis.project) {
      this.validAnalysis = analysis;
    }
  }

  undo(): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    this.redoStack.push({ label: entry.label, project: cloneProject(this.currentModel) });
    this.restoreSnapshot(entry.project);
    this.emit();
    return true;
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    this.undoStack.push({ label: entry.label, project: cloneProject(this.currentModel) });
    this.restoreSnapshot(entry.project);
    this.emit();
    return true;
  }

  /** Stellt den ursprünglich geladenen Beispieldatensatz wieder her. */
  restoreOriginal(): void {
    const analysis = this.analyze(this.originalText, this.originalFormat);
    this.sourceText = this.originalText;
    this.sourceFormat = this.originalFormat;
    this.draftAnalysis = analysis;
    this.modelAnalysis = analysis;
    this.textDraftActive = false;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    if (analysis.project) this.currentModel = cloneProject(analysis.project);
    if (analysis.valid && analysis.project) this.validAnalysis = analysis;
    this.emit();
  }

  /**
   * Wandelt den aktuellen Stand in das Zielformat um. Bevorzugt den gültigen
   * Entwurf, sonst das letzte gültige Projekt. Beim Wechsel in den Textmodus
   * wird das Modell kanonisch serialisiert.
   */
  convertFormat(target: SourceFormat): SourceFormat {
    if (target === this.sourceFormat) return target;
    const value =
      this.draftAnalysis.valid && this.draftAnalysis.project
        ? this.draftAnalysis.project
        : (this.validAnalysis.project ?? this.currentModel);
    const text = formatProjectSource(value, target);
    this.sourceText = text;
    this.sourceFormat = target;
    const draft = this.analyze(text, target);
    this.draftAnalysis = draft;
    if (draft.valid && draft.project) {
      this.currentModel = cloneProject(draft.project);
      this.modelAnalysis = draft;
      this.validAnalysis = draft;
      this.textDraftActive = false;
    }
    this.emit();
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

    const draft = this.textDraftActive
      ? this.analyze(this.sourceText, this.sourceFormat)
      : this.analyzeModel(this.model);
    this.draftAnalysis = draft;
    if (!this.textDraftActive) this.modelAnalysis = draft;
    if (draft.valid && draft.project) {
      this.validAnalysis = draft;
      if (!this.textDraftActive) {
        this.currentModel = cloneProject(draft.project);
      }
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
    const defs = project ? resolveProjectDefinitions(project) : null;
    let usageSystem: System | undefined;
    let usageClass: string | undefined;
    if (project && defs) {
      for (const node of project.nodes) {
        if (resolveNodeSymbol(node, defs).symbol !== symbolId) {
          for (const port of node.ports ?? []) {
            if (port.symbol === symbolId) {
              usageSystem = node.system;
              usageClass = getExpectedPortClass(port.device_type) ?? undefined;
              break;
            }
          }
        } else {
          usageSystem = node.system;
          usageClass = expectedNodeClass(defs, node.type) ?? undefined;
        }
        if (usageSystem) break;
      }
    }
    return {
      system: usageSystem ?? meta?.system ?? defs?.systems[0]?.id ?? 'ALLGEMEIN',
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
