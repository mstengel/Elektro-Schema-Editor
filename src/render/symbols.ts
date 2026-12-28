import { createSymbolIndex, isSafeSymbolPath, type SymbolEntry, type SymbolManifest } from '../domain/symbols';

export interface SvgAsset {
  format: 'svg';
  viewBox: string;
  inner: string;
}

export interface PngAsset {
  format: 'png';
  href: string;
}

export type LoadedSymbolAsset = SvgAsset | PngAsset;

const FORBIDDEN_ELEMENTS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'style',
  'image',
  'a',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
]);

function sanitizeSvg(root: Element): void {
  const visit = (element: Element) => {
    for (const child of Array.from(element.children)) {
      if (FORBIDDEN_ELEMENTS.has(child.localName.toLowerCase())) {
        child.remove();
        continue;
      }
      for (const attribute of Array.from(child.attributes)) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value.trim();
        if (
          name.startsWith('on') ||
          name === 'style' ||
          ((name === 'href' || name === 'xlink:href') && !value.startsWith('#'))
        ) {
          child.removeAttribute(attribute.name);
        }
      }
      visit(child);
    }
  };
  visit(root);
}

function parseSvgAsset(text: string): SvgAsset {
  const document_ = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (document_.getElementsByTagName('parsererror').length > 0) {
    throw new Error('SVG konnte nicht geparst werden');
  }
  const root = document_.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg') {
    throw new Error('Datei enthält kein SVG-Wurzelelement');
  }
  sanitizeSvg(root);
  let viewBox = root.getAttribute('viewBox')?.trim() ?? '';
  if (viewBox.length === 0) {
    const width = Number.parseFloat(root.getAttribute('width') ?? '');
    const height = Number.parseFloat(root.getAttribute('height') ?? '');
    viewBox = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
      ? `0 0 ${width} ${height}`
      : '0 0 32 32';
  }
  const serializer = new XMLSerializer();
  const inner = Array.from(root.childNodes)
    .map((node) => serializer.serializeToString(node))
    .join('');
  return { format: 'svg', viewBox, inner };
}

/**
 * Lädt die in einem Manifest als `present` markierten Symbole lokal über
 * relative URLs und hält sie für das SVG-Rendering vor. Fehlende oder nicht
 * ladbare Dateien werden nicht als Fehler geworfen, sondern als Platzhalter
 * aufgelöst.
 */
export class SymbolAssetStore {
  private readonly assets = new Map<string, LoadedSymbolAsset>();
  private readonly failures = new Map<string, string>();

  async preload(manifest: SymbolManifest, baseUri: string): Promise<void> {
    const tasks = manifest.symbols.map(async (entry) => {
      if (entry.status !== 'present' || !entry.file || !isSafeSymbolPath(entry.file)) {
        return;
      }
      try {
        if (typeof fetch !== 'function' || typeof DOMParser === 'undefined') {
          throw new Error('Browser-Umgebung nicht verfügbar');
        }
        const url = new URL(`symbols/${entry.file}`, baseUri).toString();
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        if (entry.format === 'svg') {
          const text = await response.text();
          this.assets.set(entry.id, parseSvgAsset(text));
        } else {
          const blob = await response.blob();
          if (typeof URL.createObjectURL !== 'function') {
            throw new Error('Blob-URLs nicht verfügbar');
          }
          this.assets.set(entry.id, { format: 'png', href: URL.createObjectURL(blob) });
        }
      } catch (error) {
        this.failures.set(entry.id, error instanceof Error ? error.message : String(error));
      }
    });
    await Promise.allSettled(tasks);
  }

  getAsset(symbolId: string): LoadedSymbolAsset | undefined {
    return this.assets.get(symbolId);
  }

  /** Registriert ein lokal hochgeladenes Symbol für die Sitzung. */
  setAsset(symbolId: string, asset: LoadedSymbolAsset): void {
    this.assets.set(symbolId, asset);
    this.failures.delete(symbolId);
  }

  /** Entfernt ein zuvor lokal registriertes Symbol wieder. */
  removeAsset(symbolId: string): void {
    this.assets.delete(symbolId);
  }

  getFailure(symbolId: string): string | undefined {
    return this.failures.get(symbolId);
  }

  get size(): number {
    return this.assets.size;
  }
}

export type MissingReason = 'manifest-missing' | 'file-missing' | 'load-error' | 'unknown-symbol' | 'unassigned';

export interface SymbolDisplay {
  status: 'asset' | 'placeholder';
  symbolId: string | null;
  classLetter: string;
  label: string;
  title: string;
  asset: LoadedSymbolAsset | null;
  reason: MissingReason | null;
}

export interface SymbolDisplayInput {
  symbolId: string | null | undefined;
  expectedClass: string | null;
  fallbackLabel: string;
}

export interface SymbolAssetLookup {
  getAsset(symbolId: string): LoadedSymbolAsset | undefined;
  getFailure(symbolId: string): string | undefined;
}

/**
 * Reine Auflösungslogik für Symbol-Slots: vorhandenes Asset, klarer
 * TODO-Platzhalter oder Hinweis auf fehlende Zuordnung. Wird auch im
 * Inspektor verwendet.
 */
export function resolveSymbolDisplay(
  input: SymbolDisplayInput,
  manifestIndex: ReadonlyMap<string, SymbolEntry>,
  store: SymbolAssetLookup | null,
): SymbolDisplay {
  const symbolId = input.symbolId?.trim() ? input.symbolId.trim() : null;
  const entry = symbolId ? manifestIndex.get(symbolId) : undefined;

  if (symbolId && entry) {
    const classLetter = entry.en81346_class || input.expectedClass || '?';
    const baseTitle = `-${classLetter} / ${entry.label}`;
    const hasUsableFile = entry.status === 'present' && entry.file !== null && isSafeSymbolPath(entry.file);
    if (hasUsableFile) {
      const asset = store?.getAsset(symbolId);
      if (asset) {
        return {
          status: 'asset',
          symbolId,
          classLetter,
          label: entry.label,
          title: `${baseTitle} (${symbolId})`,
          asset,
          reason: null,
        };
      }
      const failure = store?.getFailure(symbolId);
      const reason: MissingReason = failure ? 'load-error' : 'file-missing';
      return {
        status: 'placeholder',
        symbolId,
        classLetter,
        label: entry.label,
        title: `TODO: ${baseTitle} (${failure ? `Datei nicht ladbar: ${failure}` : 'Symboldatei fehlt'})`,
        asset: null,
        reason,
      };
    }
    return {
      status: 'placeholder',
      symbolId,
      classLetter,
      label: entry.label,
      title: `TODO: ${baseTitle} (Symbol im Manifest als fehlend markiert)`,
      asset: null,
      reason: 'manifest-missing',
    };
  }

  const classLetter = input.expectedClass || '?';
  if (symbolId) {
    return {
      status: 'placeholder',
      symbolId,
      classLetter,
      label: symbolId,
      title: `TODO: -${classLetter} / Symbol „${symbolId}“ ist nicht im Manifest`,
      asset: null,
      reason: 'unknown-symbol',
    };
  }

  return {
    status: 'placeholder',
    symbolId: null,
    classLetter,
    label: input.fallbackLabel,
    title: `Kein Symbol zugewiesen: -${classLetter} / ${input.fallbackLabel}`,
    asset: null,
    reason: 'unassigned',
  };
}

export function buildManifestIndex(manifest: SymbolManifest | null): Map<string, SymbolEntry> {
  return manifest ? createSymbolIndex(manifest) : new Map();
}

export function symbolOverrideKey(kind: 'node' | 'port', nodeId: string, portId?: string): string {
  return kind === 'node' ? `node:${nodeId}` : `port:${nodeId}:${portId ?? ''}`;
}

export function effectiveSymbolId(
  key: string,
  originalSymbol: string | undefined,
  overrides: ReadonlyMap<string, string | null>,
): string | undefined {
  if (!overrides.has(key)) return originalSymbol;
  return overrides.get(key) ?? undefined;
}


/** Parst und säubert SVG-Text (z. B. aus einem lokalen Upload) als Asset. */
export function createSvgAssetFromText(text: string): SvgAsset {
  return parseSvgAsset(text);
}

/** Erzeugt ein PNG-Asset aus einem Blob (z. B. lokalem Upload) als Objekt-URL. */
export function createPngAssetFromBlob(blob: Blob): PngAsset {
  if (typeof URL.createObjectURL !== 'function') {
    throw new Error('Blob-URLs sind in dieser Umgebung nicht verfügbar');
  }
  return { format: 'png', href: URL.createObjectURL(blob) };
}
