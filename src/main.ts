import './styles.css';
import './ui/m3.css';
import sampleProjectYaml from './data/examples/project.yaml?raw';
import { ProjectStore, formatProjectSource, todayIsoDate } from './app-store';
import { createEmptyProject } from './domain/model-commands';
import { resolveProjectDefinitions } from './domain/definitions';
import {
  buildSymbolTable,
  validateSymbolManifest,
  type SymbolManifest,
  type SymbolTableRow,
} from './domain/symbols';
import type { System } from './domain/types';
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

function parseDiagramRoute(hash: string): { viewMode: ViewMode; system: string } {
  const technik = /^#technik\/(.+)$/.exec(hash);
  if (technik) {
    try {
      return { viewMode: 'technik', system: decodeURIComponent(technik[1]!) };
    } catch {
      return { viewMode: 'technik', system: '' };
    }
  }
  if (hash === '#ort') return { viewMode: 'ort', system: '' };
  return { viewMode: 'technik', system: '' };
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
  const initialSource = formatProjectSource(
    createEmptyProject({
      project: 'Neues Projekt',
      version: '0.1',
      updated_at: todayIsoDate(),
    }),
    'yaml',
  );
  const analysis = analyzeProjectText(
    initialSource,
    'yaml',
    manifest ? { manifest } : {},
  );

  // Symbole werden lokal vorgeladen; fehlende Dateien brechen das Rendern nicht ab.
  const symbolStore = new SymbolAssetStore();
  if (manifest) {
    await symbolStore.preload(manifest, document.baseURI);
  }

  const store = new ProjectStore({
    text: initialSource,
    format: 'yaml',
    analysis,
    baseManifest: manifest,
    manifestError,
    symbolStore,
    example: { text: sampleProjectYaml, format: 'yaml' },
  });

  const symbolsState = createSymbolsViewState();
  const reportsState = createReportsViewState();
  let lastSystem = '';

  /** Aktives Gewerk: angefragt → zuletzt genutzt → erstes definiertes → leer. */
  function activeSystem(requested?: string): string {
    const project = store.analysis.project;
    if (!project) return requested && lastSystem ? lastSystem : '';
    const defs = resolveProjectDefinitions(project);
    if (requested && defs.systemById.has(requested)) return requested;
    if (lastSystem && defs.systemById.has(lastSystem)) return lastSystem;
    return defs.systems[0]?.id ?? '';
  }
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
      const system = activeSystem(initial.viewMode === 'technik' ? initial.system : undefined);
      if (initial.viewMode === 'technik') {
        lastSystem = system;
        const canonical = system ? `#technik/${encodeURIComponent(system)}` : '#technik';
        if (system && hash !== canonical) {
          window.history.replaceState(null, '', canonical);
        }
      }
      appRoot.className = 'app app--diagram';
      const cleanup = mountDiagramApp(appRoot, {
        analysis: store.analysis,
        manifest: store.manifest,
        manifestIndex: store.manifestIndex,
        symbolStore: store.symbolStore,
        manifestError: store.manifestLoadError,
        initialView: initial.viewMode,
        initialSystem: system,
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
        window.location.hash = activeSystem() ? `#technik/${encodeURIComponent(activeSystem())}` : '#technik';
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

    const system: System = activeSystem();
    appRoot.className = 'app app--m3';
    if (kind === 'editor') {
      const view = mountWorkbenchView(appRoot, { store, system });
      activeView = { kind, dispose: view.dispose };
      return;
    }
    if (kind === 'symbole') {
      const view = mountSymbolsView(appRoot, { store, state: symbolsState, system });
      activeView = { kind, dispose: view.dispose };
      return;
    }
    const view = mountReportsView(appRoot, { store, state: reportsState, system });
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
