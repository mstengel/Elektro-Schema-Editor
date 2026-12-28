import './styles.css';
import sampleProjectYaml from './data/examples/project.yaml?raw';
import {
  buildSymbolTable,
  validateSymbolManifest,
  type SymbolManifest,
  type SymbolTableRow,
} from './domain/symbols';
import { DISPLAY_SYSTEMS, type System } from './domain/types';
import { analyzeProjectText } from './domain/validation';
import type { ViewMode } from './render/layout';
import { buildManifestIndex, SymbolAssetStore } from './render/symbols';
import { renderDashboard } from './ui/dashboard';
import { mountDiagramApp } from './ui/diagram-app';

interface ManifestLoadResult {
  manifest: SymbolManifest | null;
  error: string | null;
}

async function loadManifest(): Promise<ManifestLoadResult> {
  try {
    const url = new URL('symbols/manifest.json', document.baseURI);
    const response = await fetch(url);
    if (!response.ok) {
      return {
        manifest: null,
        error: `Manifest konnte nicht geladen werden (HTTP ${response.status}).`,
      };
    }
    const raw: unknown = await response.json();
    const result = validateSymbolManifest(raw);
    if (!result.valid || !result.manifest) {
      return {
        manifest: null,
        error: result.issues
          .filter((issue) => issue.severity === 'error')
          .map((issue) => issue.message)
          .join(' '),
      };
    }
    return { manifest: result.manifest, error: null };
  } catch (error) {
    return {
      manifest: null,
      error: `Manifest konnte nicht geladen werden: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

function parseDiagramRoute(hash: string): { viewMode: ViewMode; system: System } {
  const technik = /^#technik\/([A-Z]+)$/.exec(hash);
  if (technik) {
    const system = technik[1] as System;
    if ((DISPLAY_SYSTEMS as readonly string[]).includes(system)) {
      return { viewMode: 'technik', system };
    }
  }
  if (hash === '#ort') return { viewMode: 'ort', system: 'ELT' };
  return { viewMode: 'technik', system: 'ELT' };
}

async function bootstrap(): Promise<void> {
  const root = document.querySelector<HTMLDivElement>('#app');
  if (!root) return;

  const { manifest, error: manifestError } = await loadManifest();
  const analysis = analyzeProjectText(
    sampleProjectYaml,
    'yaml',
    manifest ? { manifest } : {},
  );
  const symbolRows: SymbolTableRow[] =
    analysis.project && manifest ? buildSymbolTable(analysis.project, manifest) : [];
  const manifestIndex = buildManifestIndex(manifest);

  // Symbole werden lokal vorgeladen; fehlende Dateien brechen das Rendern nicht ab.
  const symbolStore = new SymbolAssetStore();
  if (manifest) {
    await symbolStore.preload(manifest, document.baseURI);
  }

  let disposeDiagram: (() => void) | null = null;

  const route = (): void => {
    disposeDiagram?.();
    disposeDiagram = null;
    const showDiagnostics = window.location.hash === '#diagnose';
    root.className = showDiagnostics ? 'app app--diagnostics' : 'app app--diagram';

    if (showDiagnostics) {
      root.innerHTML = `
        <div class="diag-bar">
          <button type="button" class="btn" id="btn-back-to-diagram">← Zurück zum Diagramm</button>
          <span class="diag-bar-note">Meilenstein 2.5 · Daten &amp; Prüfung (Schema v2)</span>
        </div>
        <div id="dashboard-root"></div>`;
      root.querySelector('#btn-back-to-diagram')?.addEventListener('click', () => {
        window.location.hash = '#technik/ELT';
      });
      const dashboardRoot = root.querySelector<HTMLElement>('#dashboard-root');
      if (dashboardRoot) {
        renderDashboard(dashboardRoot, {
          analysis,
          manifest,
          manifestError,
          symbolRows,
        });
      }
      return;
    }

    const initial = parseDiagramRoute(window.location.hash);
    disposeDiagram = mountDiagramApp(root, {
      analysis,
      manifest,
      manifestIndex,
      symbolStore,
      manifestError,
      initialView: initial.viewMode,
      initialSystem: initial.system,
      onShowDiagnostics: () => {
        window.location.hash = '#diagnose';
      },
    });
  };

  window.addEventListener('hashchange', route);
  route();
}

void bootstrap();
