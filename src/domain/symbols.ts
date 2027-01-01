import { ajv, mapAjvErrors } from './ajv';
import { resolveNodeSymbol, resolveProjectDefinitions } from './definitions';
import type { ValidationIssue } from './issues';
import manifestSchema from './schemas/symbol-manifest.schema.json';
import type { Project, System } from './types';

export type SymbolFormat = 'svg' | 'png';
export type ManifestSymbolStatus = 'present' | 'missing';

export interface SymbolEntry {
  id: string;
  system: System;
  label: string;
  en81346_class: string;
  norm_ref: string | null;
  file: string | null;
  format: SymbolFormat;
  status: ManifestSymbolStatus;
  license: string | null;
}

export interface SymbolManifest {
  version: string;
  symbols: SymbolEntry[];
}

export type SymbolTableStatus = 'ok' | 'missing' | 'unused';

export interface SymbolUsage {
  symbolId: string;
  kind: 'node' | 'port';
  nodeId: string;
  portId?: string;
}

export interface SymbolTableRow {
  id: string;
  system: System | null;
  label: string;
  en81346_class: string | null;
  norm_ref: string | null;
  file: string | null;
  format: SymbolFormat;
  status: ManifestSymbolStatus;
  license: string | null;
  usageCount: number;
  tableStatus: SymbolTableStatus;
  source: 'manifest' | 'project';
}

const validateManifestSchema = ajv.compile<SymbolManifest>(manifestSchema);

export interface ManifestValidationResult {
  valid: boolean;
  manifest: SymbolManifest | null;
  issues: ValidationIssue[];
}

/**
 * Prüft, ob ein Manifest-Dateipfad sicher relativ aufgelöst werden kann.
 */
export function isSafeSymbolPath(file: string): boolean {
  if (file.trim().length === 0) return false;
  if (file.startsWith('/') || file.startsWith('\\') || /^[a-zA-Z]:/.test(file)) return false;
  if (file.includes('\\') || file.includes('?') || file.includes('#')) return false;
  const segments = file.split('/');
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

export function validateSymbolManifest(input: unknown): ManifestValidationResult {
  const schemaOk = validateManifestSchema(input);
  if (!schemaOk) {
    return {
      valid: false,
      manifest: null,
      issues: mapAjvErrors(validateManifestSchema.errors),
    };
  }

  const manifest = input as SymbolManifest;
  const issues: ValidationIssue[] = [];
  const ids = new Set<string>();

  manifest.symbols.forEach((symbol, index) => {
    const path = `symbols[${index}]`;
    if (ids.has(symbol.id)) {
      issues.push({
        severity: 'error',
        code: 'E_DUPLICATE_SYMBOL_ID',
        message: `Symbol-ID "${symbol.id}" ist mehrfach im Manifest vergeben.`,
        path: `${path}.id`,
        symbolId: symbol.id,
      });
    }
    ids.add(symbol.id);

    if (symbol.status === 'present' && symbol.file === null) {
      issues.push({
        severity: 'error',
        code: 'E_SYMBOL_FILE_REQUIRED',
        message: `Symbol "${symbol.id}" hat Status "present", aber keine Datei.`,
        path: `${path}.file`,
        symbolId: symbol.id,
      });
    }

    if (symbol.status === 'missing' && symbol.file !== null) {
      issues.push({
        severity: 'warning',
        code: 'W_SYMBOL_STATUS_FILE',
        message: `Symbol "${symbol.id}" hat Status "missing", referenziert aber die Datei "${symbol.file}".`,
        path: `${path}.status`,
        symbolId: symbol.id,
      });
    }

    if (symbol.file !== null && !isSafeSymbolPath(symbol.file)) {
      issues.push({
        severity: 'error',
        code: 'E_UNSAFE_SYMBOL_PATH',
        message: `Unsicherer Dateipfad "${symbol.file}" bei Symbol "${symbol.id}".`,
        path: `${path}.file`,
        symbolId: symbol.id,
      });
    }
  });

  return {
    valid: !issues.some((issue) => issue.severity === 'error'),
    manifest,
    issues,
  };
}

export function createSymbolIndex(manifest: SymbolManifest): Map<string, SymbolEntry> {
  const index = new Map<string, SymbolEntry>();
  for (const symbol of manifest.symbols) {
    if (!index.has(symbol.id)) {
      index.set(symbol.id, symbol);
    }
  }
  return index;
}

export function collectSymbolReferences(project: Project): SymbolUsage[] {
  const usages: SymbolUsage[] = [];
  const defs = resolveProjectDefinitions(project);
  for (const node of project.nodes) {
    const symbol = resolveNodeSymbol(node, defs).symbol;
    if (symbol) {
      usages.push({ symbolId: symbol, kind: 'node', nodeId: node.id });
    }
    for (const port of node.ports ?? []) {
      if (port.symbol) {
        usages.push({
          symbolId: port.symbol,
          kind: 'port',
          nodeId: node.id,
          portId: port.id,
        });
      }
    }
  }
  return usages;
}

/**
 * Erstellt die tabellarische Sicht aus Manifest- und Projekt-Symbolreferenzen.
 * - ok: im Manifest als present geführt und im Projekt verwendet
 * - unused: im Manifest als present geführt, aber nicht referenziert
 * - missing: im Manifest als missing geführt, nicht im Manifest enthalten oder
 *   ohne Datei; projektseitig referenzierte unbekannte IDs erscheinen zusätzlich
 *   als eigene Zeile mit source = "project".
 */
export function buildSymbolTable(project: Project, manifest: SymbolManifest): SymbolTableRow[] {
  const usageCounts = new Map<string, number>();
  for (const usage of collectSymbolReferences(project)) {
    usageCounts.set(usage.symbolId, (usageCounts.get(usage.symbolId) ?? 0) + 1);
  }

  const rows: SymbolTableRow[] = [];
  const manifestIds = new Set<string>();

  for (const symbol of manifest.symbols) {
    if (manifestIds.has(symbol.id)) continue;
    manifestIds.add(symbol.id);
    const usageCount = usageCounts.get(symbol.id) ?? 0;
    const present = symbol.status === 'present' && symbol.file !== null;
    const tableStatus: SymbolTableStatus = !present
      ? 'missing'
      : usageCount > 0
        ? 'ok'
        : 'unused';
    rows.push({
      id: symbol.id,
      system: symbol.system,
      label: symbol.label,
      en81346_class: symbol.en81346_class,
      norm_ref: symbol.norm_ref,
      file: symbol.file,
      format: symbol.format,
      status: symbol.status,
      license: symbol.license,
      usageCount,
      tableStatus,
      source: 'manifest',
    });
  }

  const unknownIds = [...usageCounts.keys()].filter((id) => !manifestIds.has(id)).sort();
  for (const id of unknownIds) {
    rows.push({
      id,
      system: null,
      label: '(nicht im Manifest)',
      en81346_class: null,
      norm_ref: null,
      file: null,
      format: 'svg',
      status: 'missing',
      license: null,
      usageCount: usageCounts.get(id) ?? 0,
      tableStatus: 'missing',
      source: 'project',
    });
  }

  return rows;
}
