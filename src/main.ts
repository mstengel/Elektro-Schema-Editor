import './styles.css';
import './ui/m3.css';
import sampleProjectYaml from './data/examples/project.yaml?raw';
import { ProjectStore } from './app-store';
import {
  buildSymbolTable,
  validateSymbolManifest,
  type SymbolManifest,
  type SymbolTableRow,
} from './domain/symbols';
import { DISPLAY_SYSTEMS, type System } from './domain/types';
import { analyzeProjectText } from './domain/validation';
import type { ViewMode } from './render/layout';
import { SymbolAssetStore } from './render/symbols';
import { renderDashboard } from './ui/dashboard';
import { mountDiagramApp } from './ui/diagram-app';
import { mountWorkbenchView } from './ui/workbench-view';
import { createReportsViewState, mountReportsView } from './ui/reports-view';
import { createSymbolsViewState, mountSymbolsView } from './ui/symbols-view';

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

type RouteKind = 'diagram' | 'diagnose' | 'editor' | 'symbole' | 'berichte';

function parseRoute(hash: string): RouteKind {
  if (hash === '#diagnose') return 'diagnose';
  if (hash === '#editor') return 'editor';
  if (hash === '#symbole') return 'symbole';
  if (hash === '#berichte') return 'berichte';
  return 'diagram';
}

interface ActiveView {
  kind: RouteKind;
  dispose: () => void;
}

async function bootstrap(): Promise<void> {
  const root = document.querySelector<HTMLDivElement>('#app');
  if (!root) return;
  const appRoot: HTMLDivElement = root;

  const { manifest, error: manifestError } = await loadManifest();
  const analysis = analyzeProjectText(
    sampleProjectYaml,
    'yaml',
    manifest ? { manifest } : {},
  );

  // Symbole werden lokal vorgeladen; fehlende Dateien brechen das Rendern nicht ab.
  const symbolStore = new SymbolAssetStore();
  if (manifest) {
    await symbolStore.preload(manifest, document.baseURI);
  }

  const store = new ProjectStore({
    text: sampleProjectYaml,
    format: 'yaml',
    analysis,
    baseManifest: manifest,
    manifestError,
    symbolStore,
  });

  const symbolsState = createSymbolsViewState();
  const reportsState = createReportsViewState();
  let lastSystem: System = 'ELT';
  let activeView: ActiveView | null = null;

  function disposeActive(): void {
    const current = activeView;
    activeView = null;
    current?.dispose();
  }

  function symbolRowsForDashboard(): SymbolTableRow[] {
    const project = store.analysis.project;
    const effectiveManifest = store.manifest;
    return project && effectiveManifest ? buildSymbolTable(project, effectiveManifest) : [];
  }

  function renderRoute(): void {
    disposeActive();
    const hash = window.location.hash;
    const kind = parseRoute(hash);

    if (kind === 'diagram') {
      const initial = parseDiagramRoute(hash);
      if (initial.viewMode === 'technik') lastSystem = initial.system;
      appRoot.className = 'app app--diagram';
      const cleanup = mountDiagramApp(appRoot, {
        analysis: store.analysis,
        manifest: store.manifest,
        manifestIndex: store.manifestIndex,
        symbolStore: store.symbolStore,
        manifestError: store.manifestLoadError,
        initialView: initial.viewMode,
        initialSystem: initial.system,
        onShowDiagnostics: () => {
          window.location.hash = '#diagnose';
        },
      });
      activeView = { kind: 'diagram', dispose: cleanup };
      return;
    }

    if (kind === 'diagnose') {
      appRoot.className = 'app app--diagnostics';
      appRoot.innerHTML = `
        <div class="diag-bar">
          <button type="button" class="btn" id="btn-back-to-diagram">← Zurück zum Diagramm</button>
          <nav class="diag-bar-links" aria-label="Meilenstein 3">
            <a class="btn" href="#editor">Editor</a>
            <a class="btn" href="#symbole">Symbole</a>
            <a class="btn" href="#berichte">Berichte</a>
          </nav>
          <span class="diag-bar-note">Meilenstein 3 · Daten &amp; Prüfung (Schema v2)</span>
        </div>
        <div id="dashboard-root"></div>`;
      appRoot.querySelector('#btn-back-to-diagram')?.addEventListener('click', () => {
        window.location.hash = '#technik/ELT';
      });
      const dashboardRoot = appRoot.querySelector<HTMLElement>('#dashboard-root');
      if (dashboardRoot) {
        renderDashboard(dashboardRoot, {
          analysis: store.analysis,
          manifest: store.manifest,
          manifestError: store.manifestLoadError,
          symbolRows: symbolRowsForDashboard(),
        });
      }
      activeView = { kind: 'diagnose', dispose: () => undefined };
      return;
    }

    appRoot.className = 'app app--m3';
    if (kind === 'editor') {
      const view = mountWorkbenchView(appRoot, { store, system: lastSystem });
      activeView = { kind, dispose: view.dispose };
      return;
    }
    if (kind === 'symbole') {
      const view = mountSymbolsView(appRoot, { store, state: symbolsState, system: lastSystem });
      activeView = { kind, dispose: view.dispose };
      return;
    }
    const view = mountReportsView(appRoot, { store, state: reportsState, system: lastSystem });
    activeView = { kind: 'berichte', dispose: view.dispose };
  }

  // Editor, Symbole und Berichte abonnieren den Store selbst; Diagramm und
  // Dashboard werden bei Store-Änderungen (Editor-Update, Symbol-Upload) neu
  // aufgebaut, damit sie den zuletzt gültigen Stand zeigen.
  store.subscribe(() => {
    if (!activeView) return;
    if (activeView.kind === 'diagram' || activeView.kind === 'diagnose') {
      renderRoute();
    }
  });

  window.addEventListener('hashchange', renderRoute);
  renderRoute();
}

void bootstrap();
