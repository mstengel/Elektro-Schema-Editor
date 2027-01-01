import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import type { ProjectStore } from '../app-store';
import { formatBmkTag, resolveNodeBmk } from '../domain/bmk';
import {
  attributeDefsForType,
  expectedNodeClass,
  isDistributionType,
  NODE_TYPE_CATALOG,
  resolveNodeSymbol,
  resolveProjectDefinitions,
} from '../domain/definitions';
import { en81346Table, getExpectedPortClass } from '../domain/en81346';
import { buildNodeTree, buildSpaceTree, type ProjectTreeNode, type SpaceTreeNode } from '../domain/hierarchy';
import { countBySeverity, type ValidationIssue } from '../domain/issues';
import {
  addEdge,
  addNode,
  addNodeType,
  addPort,
  addSpace,
  addSystem,
  ModelCommandError,
  nodeDeletionImpact,
  removeEdge,
  removeNode,
  removeNodeType,
  removePort,
  removeSpaceCascade,
  removeSystem,
  spaceDeletionImpact,
  suggestEdgeId,
  suggestNodeId,
  suggestPortId,
  suggestSpaceId,
  updateEdge,
  updateNode,
  updateNodeType,
  updatePort,
  updateProjectMeta,
  updateSpace,
  updateSystem,
  nodeTypeUsage,
  systemUsage,
} from '../domain/model-commands';
import type { SourceFormat } from '../domain/parse';
import { buildSpaceIndex, spacePathLabel } from '../domain/spaces';
import {
  deriveDeviceSuggestions,
  issueCountsByTarget,
  mostCommonSymbolForType,
  resolveIssueTarget,
  suggestCableTypes,
  suggestNames,
  targetKey,
  type SelectionTarget,
} from '../domain/suggestions';
import {
  ATTRIBUTE_TYPES,
  EDGE_ROLES,
  PORT_DIRECTIONS,
  SPACE_KINDS,
  type AttributeType,
  type Bmk,
  type Edge,
  type EdgeRole,
  type NodeAttributeDefinition,
  type NodeType,
  type Port,
  type Project,
  type ProjectNode,
  type Space,
  type SpaceKind,
  type System,
} from '../domain/types';
import { escapeAttribute, escapeHtml } from '../render/escape';
import { SYSTEM_COLOR_PRESETS, systemStyleFor } from '../render/palette';
import { resolveSymbolDisplay } from '../render/symbols';
import { renderSymbolSlot } from '../render/svg';
import { projectInfoOf, renderTopbar, updateValidationBadge } from './app-nav';
import { systemCssClass, systemPillHtml } from './system-pill';
import {
  buildProjectTables,
  queryTable,
  TABLE_LABELS,
  TABLE_ORDER,
  type TableId,
  type TableModel,
  type TableSortState,
} from './table-model';

const DEBOUNCE_MS = 300;

type WorkMode = 'work' | 'source';
type NavMode = 'spaces' | 'technique';
type SidePanel = 'node-palette' | 'new-space' | 'new-edge' | 'project' | 'definitions' | null;

interface SessionTemplate {
  label: string;
  type: NodeType;
  system: System;
  symbol?: string | null;
  power_w?: number;
  attrs?: Record<string, unknown>;
  ports?: Port[];
}

interface WorkbenchState {
  mode: WorkMode;
  navMode: NavMode;
  navQuery: string;
  collapsed: Set<string>;
  table: TableId;
  tableQuery: string;
  sort: Partial<Record<TableId, TableSortState | null>>;
  selection: SelectionTarget | null;
  panel: SidePanel;
  newPortOpen: boolean;
  myTemplates: SessionTemplate[];
  paletteSystem: System;
  projectImportError: string | null;
  schemaImportError: string | null;
}

const SPACE_KIND_LABELS: Record<SpaceKind, string> = {
  building: 'Gebäude',
  floor: 'Geschoss',
  room: 'Raum',
};

const ATTRIBUTE_TYPE_LABELS: Record<AttributeType, string> = {
  text: 'Text',
  number: 'Zahl',
  boolean: 'Ja/Nein',
  choice: 'Auswahl',
};

const ROLE_LABELS: Record<EdgeRole, string> = {
  power: 'power (Versorgung)',
  data: 'data (Daten)',
  supply: 'supply (Schnittstelle)',
  other: 'other (sonstiges)',
};

function severityLabel(severity: ValidationIssue['severity']): string {
  if (severity === 'error') return 'Fehler';
  if (severity === 'warning') return 'Warnung';
  return 'Hinweis';
}

function diagnosticsForIssues(issues: readonly ValidationIssue[], state: EditorState): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const issue of issues) {
    if (!issue.line) continue;
    const lineNumber = Math.min(Math.max(1, issue.line), state.doc.lines);
    const line = state.doc.line(lineNumber);
    const column = Math.min(Math.max(1, issue.column ?? 1), line.length + 1);
    const from = Math.min(state.doc.length, line.from + column - 1);
    const to = Math.min(state.doc.length, Math.max(from, line.to));
    diagnostics.push({
      from,
      to,
      severity: issue.severity === 'error' ? 'error' : issue.severity === 'warning' ? 'warning' : 'info',
      message: `${issue.code}: ${issue.message}`,
      source: issue.code,
    });
  }
  return diagnostics;
}

function fieldValue(form: HTMLFormElement, name: string): string {
  const element = form.elements.namedItem(name);
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return element.value.trim();
  }
  return '';
}

function fieldHtml(name: string, value: string, type = 'text'): string {
  return `<input type="${type}" name="${name}" data-field="${name}" value="${escapeAttribute(value)}" autocomplete="off" />`;
}

function optionsHtml(
  values: readonly string[],
  current: string | undefined,
  labels?: Record<string, string>,
): string {
  return values
    .map(
      (value) =>
        `<option value="${escapeAttribute(value)}"${value === (current ?? '') ? ' selected' : ''}>${escapeHtml(labels?.[value] ?? value)}</option>`,
    )
    .join('');
}

/**
 * Bearbeitungs-Workbench (Stufe A, Phase 1+2): modellzentrierter Navigator
 * (Orte/Technik), Tabellen, Inspector-Formulare, Problems-Panel und der
 * bisherige CodeMirror-Editor als Reiter „Quelltext“ für Experten.
 */
export function mountWorkbenchView(
  root: HTMLElement,
  options: { store: ProjectStore; system: System },
): { dispose: () => void } {
  const { store } = options;
  const state: WorkbenchState = {
    mode: 'work',
    navMode: 'spaces',
    navQuery: '',
    collapsed: new Set(),
    table: 'nodes',
    tableQuery: '',
    sort: { nodes: null, edges: null, ports: null, spaces: null },
    selection: null,
    panel: null,
    newPortOpen: false,
    myTemplates: [],
    paletteSystem: options.system,
    projectImportError: null,
    schemaImportError: null,
  };

  let tables: Record<TableId, TableModel> | null = null;
  let tablesProject: Project | null = null;
  let renderedProject: Project | null = null;
  let renderedSelectionKey = '';
  let renderedPanel: SidePanel = null;
  let renderedNewPort = false;

  root.innerHTML = `<div class="m3-app wb-app">
    ${renderTopbar({
      active: 'editor',
      project: projectInfoOf(store.analysis),
      analysis: store.draft,
      system: options.system,
      subtitle: 'Bearbeitungs-Workbench · Struktur, Inspector & Quelltext',
    })}
    <div class="wb-toolbar" id="wb-toolbar" role="toolbar" aria-label="Bearbeitungswerkzeuge">
      <div class="wb-mode-switch m3-segmented" role="group" aria-label="Arbeitsmodus">
        <button type="button" class="m3-seg-btn is-active" id="wb-mode-work" data-wb-mode="work">Arbeiten</button>
        <button type="button" class="m3-seg-btn" id="wb-mode-source" data-wb-mode="source">Quelltext</button>
      </div>
      <span class="wb-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="btn btn-small btn-primary" id="wb-add-node" data-action="open-palette">+ Gerät</button>
      <button type="button" class="btn btn-small" id="wb-add-space" data-action="open-new-space">+ Ort</button>
      <button type="button" class="btn btn-small" id="wb-add-edge" data-action="open-new-edge">+ Kabel</button>
      <span class="wb-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="btn btn-small" id="wb-undo" data-action="undo" disabled title="Rückgängig">↶</button>
      <button type="button" class="btn btn-small" id="wb-redo" data-action="redo" disabled title="Wiederholen">↷</button>
      <span class="wb-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="btn btn-small" id="wb-open-definitions" data-action="open-definitions" title="Gewerke und Knotentypen des Projekts verwalten">Schema</button>
      <button type="button" class="btn btn-small" id="wb-open-project" data-action="open-project" title="Projektangaben, neues Projekt, Import und Export">Projekt</button>
      ${store.hasExample ? '<button type="button" class="btn btn-small" id="wb-load-example" data-action="load-example" title="Mitgelieferte Beispieldaten als widerrufbaren Schritt laden">Beispieldaten</button>' : ''}
      <span class="wb-toolbar-status" id="wb-toolbar-status" aria-live="polite"></span>
      <span class="wb-toast" id="wb-toast" role="status" aria-live="polite"></span>
    </div>
    <main class="wb-main">
      <aside class="wb-nav" aria-label="Navigator">
        <div class="wb-nav-head">
          <div class="m3-segmented wb-nav-switch" role="group" aria-label="Navigationsbaum">
            <button type="button" class="m3-seg-btn is-active" data-nav-mode="spaces">Orte</button>
            <button type="button" class="m3-seg-btn" data-nav-mode="technique">Technik</button>
          </div>
        </div>
        <div class="wb-nav-search">
          <input type="search" id="wb-nav-search" placeholder="Suchen (ID, Name, Typ, Tag) …" autocomplete="off" aria-label="Navigator durchsuchen" />
        </div>
        <div class="wb-nav-body" id="wb-nav-body"></div>
      </aside>

      <section class="wb-context" aria-label="Kontext">
        <div id="wb-work-pane" class="wb-work-pane">
          <div class="wb-table-head">
            <div class="m3-table-tabs" role="tablist" aria-label="Tabelle wählen" id="wb-table-tabs"></div>
            <div class="m3-table-tools">
              <input type="search" id="wb-table-filter" placeholder="Zeilen filtern (z. B. ELT, Raum, Typ) …" autocomplete="off" aria-label="Tabelle filtern" />
              <span class="m3-table-count" id="wb-table-count"></span>
            </div>
          </div>
          <div class="table-wrap wb-table-wrap">
            <table class="m3-table m3-data-table">
              <thead id="wb-table-thead"></thead>
              <tbody id="wb-table-tbody"></tbody>
            </table>
          </div>
          <p class="m3-hint wb-table-hint">Zeile anklicken, um das Objekt im Inspector zu bearbeiten. Spaltenköpfe sortieren, das Suchfeld filtert über alle Spalten.</p>
        </div>

        <div id="wb-source-pane" class="wb-source-pane" hidden>
          <div class="editor-toolbar">
            <div class="m3-segmented" role="group" aria-label="Quellformat">
              <button type="button" class="m3-seg-btn" id="btn-editor-format-yaml" data-source-format="yaml">YAML</button>
              <button type="button" class="m3-seg-btn" id="btn-editor-format-json" data-source-format="json">JSON</button>
            </div>
            <button type="button" class="btn btn-small" id="btn-editor-restore">Startzustand wiederherstellen</button>
            <span class="editor-state" id="editor-state" aria-live="polite"></span>
            <span class="editor-update-note" id="editor-update-note"></span>
          </div>
          <div class="editor-cm" id="wb-cm"></div>
          <div class="editor-errorbar" id="wb-source-errorbar" aria-live="polite"></div>
        </div>
      </section>

      <aside class="wb-inspector" aria-label="Inspector">
        <div id="wb-inspector-body"></div>
      </aside>
    </main>
    <footer class="wb-problems" aria-label="Befunde">
      <div class="wb-problems-head">
        <strong>Befunde</strong>
        <span id="wb-problems-summary" class="wb-problems-summary"></span>
        <button type="button" class="btn btn-small" id="wb-open-source-issues" data-action="open-source">Im Quelltext prüfen</button>
      </div>
      <div id="wb-problems-list" class="wb-problems-list"></div>
    </footer>
    <div id="wb-datalists"></div>
  </div>`;

  const $ = <T extends Element>(selector: string): T | null => root.querySelector<T>(selector);
  const toolbarEl = $<HTMLElement>('#wb-toolbar');
  const navBody = $<HTMLElement>('#wb-nav-body');
  const navSearch = $<HTMLInputElement>('#wb-nav-search');
  const tableTabs = $<HTMLElement>('#wb-table-tabs');
  const tableFilter = $<HTMLInputElement>('#wb-table-filter');
  const tableCount = $<HTMLElement>('#wb-table-count');
  const tableHead = $<HTMLElement>('#wb-table-thead');
  const tableBody = $<HTMLElement>('#wb-table-tbody');
  const inspectorBody = $<HTMLElement>('#wb-inspector-body');
  const problemsSummary = $<HTMLElement>('#wb-problems-summary');
  const problemsList = $<HTMLElement>('#wb-problems-list');
  const workPane = $<HTMLElement>('#wb-work-pane');
  const sourcePane = $<HTMLElement>('#wb-source-pane');
  const sourceState = $<HTMLElement>('#editor-state');
  const sourceNote = $<HTMLElement>('#editor-update-note');
  const sourceErrorbar = $<HTMLElement>('#wb-source-errorbar');
  const datalistsEl = $<HTMLElement>('#wb-datalists');
  const toastEl = $<HTMLElement>('#wb-toast');
  const badgeEl = $<HTMLElement>('#topbar-validation');
  const cmHost = $<HTMLElement>('#wb-cm');

  if (!navBody || !inspectorBody || !cmHost || !problemsList) {
    return { dispose: () => undefined };
  }

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  function toast(kind: 'ok' | 'error', text: string): void {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.className = `wb-toast is-visible ${kind === 'ok' ? 'is-ok' : 'is-error'}`;
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      if (toastEl) toastEl.className = 'wb-toast';
    }, 4500);
  }

  function commandError(error: unknown): string {
    if (error instanceof ModelCommandError) return error.message;
    return error instanceof Error ? error.message : String(error);
  }

  function runChange(label: string, change: (project: Project) => Project): boolean {
    try {
      store.applyModelChange(label, change);
      toast('ok', `${label} ausgeführt.`);
      return true;
    } catch (error) {
      toast('error', commandError(error));
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Quelltext-Editor (Expertenmodus, kanonisches YAML/JSON)

  const language = new Compartment();
  let currentFormat: SourceFormat = store.format;
  let suppressChanges = false;
  let sourcePending = false;
  let sourceTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const editorView: EditorView = new EditorView({
    parent: cmHost,
    state: EditorState.create({
      doc: store.text,
      extensions: [
        basicSetup,
        lintGutter(),
        language.of(currentFormat === 'json' ? json() : yaml()),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !suppressChanges) handleDocChanged();
        }),
        EditorView.theme({
          '&': { height: '100%' },
          '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)' },
        }),
      ],
    }),
  });

  function updateEditorLanguage(): void {
    editorView.dispatch({
      effects: language.reconfigure(currentFormat === 'json' ? json() : yaml()),
    });
  }

  function replaceDoc(text: string): void {
    suppressChanges = true;
    try {
      editorView.dispatch({
        changes: { from: 0, to: editorView.state.doc.length, insert: text },
      });
    } finally {
      suppressChanges = false;
    }
  }

  function handleDocChanged(): void {
    sourcePending = true;
    if (sourceNote) sourceNote.textContent = 'Änderung wird geprüft …';
    if (sourceTimer !== null) clearTimeout(sourceTimer);
    sourceTimer = setTimeout(() => {
      sourceTimer = null;
      flushSourcePending();
    }, DEBOUNCE_MS);
  }

  function flushSourcePending(): void {
    if (sourceTimer !== null) {
      clearTimeout(sourceTimer);
      sourceTimer = null;
    }
    if (!sourcePending || disposed) return;
    sourcePending = false;
    const text = editorView.state.doc.toString();
    if (text === store.text && currentFormat === store.format) {
      syncFromStore();
      return;
    }
    store.updateSource(text, currentFormat);
  }

  // ---------------------------------------------------------------------------
  // Auswahl-Helfer

  function selectionKey(selection: SelectionTarget | null = state.selection): string {
    return selection ? targetKey(selection) : '';
  }

  function validateSelection(project: Project): void {
    const sel = state.selection;
    if (!sel) return;
    if (sel.kind === 'node' && !project.nodes.some((node) => node.id === sel.id)) {
      state.selection = null;
    } else if (sel.kind === 'edge' && !project.edges.some((edge) => edge.id === sel.id)) {
      state.selection = null;
    } else if (sel.kind === 'space' && !project.spaces.some((space) => space.id === sel.id)) {
      state.selection = null;
    } else if (sel.kind === 'port') {
      const node = project.nodes.find((entry) => entry.id === sel.nodeId);
      if (!node) state.selection = null;
      else if (!(node.ports ?? []).some((port) => port.id === sel.portId)) {
        state.selection = { kind: 'node', id: node.id };
      }
    }
  }

  function selectTarget(selection: SelectionTarget | null, focusField?: string): void {
    state.selection = selection;
    state.panel = null;
    state.newPortOpen = false;
    paintNav();
    paintTables();
    paintInspector(true);
    paintSelectionInProblems();
    if (focusField) {
      window.requestAnimationFrame(() => {
        const el = inspectorBody?.querySelector<HTMLElement>(`[data-field="${focusField}"]`);
        (el ?? inspectorBody?.querySelector<HTMLElement>('input, select, textarea, button'))?.focus();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Navigator

  function hasSpaceQuery(node: SpaceTreeNode, query: string, project: Project, bmks: ReturnType<typeof buildSpaceIndex>): boolean {
    void bmks;
    const own = [node.space.id, node.space.name, node.space.code ?? '', node.space.kind]
      .join(' ')
      .toLowerCase()
      .includes(query);
    if (own) return true;
    const devices = project.nodes
      .filter((candidate) => candidate.location_id === node.space.id)
      .map((candidate) => [candidate.id, candidate.name ?? '', candidate.type, candidate.tag ?? ''].join(' '))
      .join(' ')
      .toLowerCase();
    if (devices.includes(query)) return true;
    return node.children.some((child) => hasSpaceQuery(child, query, project, bmks));
  }

  function spaceTreeHtml(project: Project, counts: Map<string, number>): string {
    const query = state.navQuery.trim().toLowerCase();
    const roots = buildSpaceTree(project.spaces);
    const devicesBySpace = new Map<string, number>();
    for (const node of project.nodes) {
      devicesBySpace.set(node.location_id, (devicesBySpace.get(node.location_id) ?? 0) + 1);
    }
    const searchActive = query.length > 0;

    const renderNode = (treeNode: SpaceTreeNode): string => {
      if (searchActive && !hasSpaceQuery(treeNode, query, project, buildSpaceIndex(project.spaces))) return '';
      const space = treeNode.space;
      const childHtml = treeNode.children
        .map((child) => renderNode(child))
        .filter((html) => html.length > 0)
        .join('');
      const key = `s:${space.id}`;
      const collapsed = !searchActive && state.collapsed.has(key);
      const hasChildren = childHtml.length > 0;
      const selected = state.selection?.kind === 'space' && state.selection.id === space.id;
      const deviceCount = devicesBySpace.get(space.id) ?? 0;
      const target = `${space.id}`;
      const badge = counts.get(`space:${target}`) ?? 0;
      const twist = hasChildren
        ? `<button type="button" class="wb-twisty" data-toggle="${escapeAttribute(key)}" aria-label="${collapsed ? 'Aufklappen' : 'Zuklappen'}" aria-expanded="${!collapsed}">${collapsed ? '▸' : '▾'}</button>`
        : '<span class="wb-twisty wb-twisty--empty" aria-hidden="true">·</span>';
      return `<li class="wb-tree-item">
        <div class="wb-tree-row${selected ? ' is-selected' : ''}" style="--depth:${treeNode.depth}">
          ${twist}
          <button type="button" class="wb-tree-label" data-select-space="${escapeAttribute(space.id)}" title="${escapeAttribute(spacePathLabel(space, buildSpaceIndex(project.spaces).byId) || space.name)}">
            <span class="wb-kind-tag wb-kind-${space.kind}">${escapeHtml(SPACE_KIND_LABELS[space.kind])}</span>
            <span class="wb-tree-id">${escapeHtml(space.id)}</span>
            <span class="wb-tree-name">${escapeHtml(space.name)}</span>
            ${deviceCount > 0 ? `<span class="wb-tree-count" title="${deviceCount} Geräte direkt in diesem Raum">${deviceCount}</span>` : ''}
            ${badge > 0 ? `<span class="wb-issue-badge" title="${badge} Befund(e)">${badge}</span>` : ''}
          </button>
        </div>
        ${hasChildren && !collapsed ? `<ul class="wb-tree-list">${childHtml}</ul>` : ''}
      </li>`;
    };

    const html = roots.map((rootNode) => renderNode(rootNode)).join('');
    return html || `<p class="wb-empty">${searchActive ? `Keine Orte für „${escapeHtml(state.navQuery)}“.` : 'Noch keine Orte vorhanden. Lege mit „+ Ort“ ein Gebäude an.'}</p>`;
  }

  function techniqueTreeHtml(project: Project, counts: Map<string, number>): string {
    const query = state.navQuery.trim().toLowerCase();
    const searchActive = query.length > 0;
    const bmks = new Map<string, string>();
    const spaceIndex = buildSpaceIndex(project.spaces);
    const projectDefs = resolveProjectDefinitions(project);
    void bmks;
    void spaceIndex;

    const hasMatch = (treeNode: ProjectTreeNode): boolean => {
      const own = [
        treeNode.node.id,
        treeNode.node.name ?? '',
        treeNode.node.type,
        treeNode.node.system,
        treeNode.node.tag ?? '',
        resolveNodeSymbol(treeNode.node, projectDefs).symbol ?? '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(query);
      return own || treeNode.children.some((child) => hasMatch(child));
    };

    const renderNode = (treeNode: ProjectTreeNode): string => {
      if (searchActive && !hasMatch(treeNode)) return '';
      const node = treeNode.node;
      const childHtml = treeNode.children
        .map((child) => renderNode(child))
        .filter((html) => html.length > 0)
        .join('');
      const key = `n:${node.id}`;
      const collapsed = !searchActive && state.collapsed.has(key);
      const hasChildren = childHtml.length > 0;
      const selected =
        (state.selection?.kind === 'node' && state.selection.id === node.id) ||
        (state.selection?.kind === 'port' && state.selection.nodeId === node.id);
      const badge = counts.get(`node:${node.id}`) ?? 0;
      const twist = hasChildren
        ? `<button type="button" class="wb-twisty" data-toggle="${escapeAttribute(key)}" aria-label="${collapsed ? 'Aufklappen' : 'Zuklappen'}" aria-expanded="${!collapsed}">${collapsed ? '▸' : '▾'}</button>`
        : '<span class="wb-twisty wb-twisty--empty" aria-hidden="true">·</span>';
      return `<li class="wb-tree-item">
        <div class="wb-tree-row${selected ? ' is-selected' : ''}" style="--depth:${treeNode.depth}">
          ${twist}
          <button type="button" class="wb-tree-label" data-select-node="${escapeAttribute(node.id)}" title="${escapeAttribute(`${node.id} · ${node.type}${node.name ? ` · ${node.name}` : ''}`)}">
            <span class="wb-type-tag">${escapeHtml(node.type)}</span>
            <span class="wb-tree-id">${escapeHtml(node.id)}</span>
            <span class="wb-tree-name">${escapeHtml(node.name ?? '')}</span>
            ${badge > 0 ? `<span class="wb-issue-badge" title="${badge} Befund(e)">${badge}</span>` : ''}
          </button>
        </div>
        ${hasChildren && !collapsed ? `<ul class="wb-tree-list">${childHtml}</ul>` : ''}
      </li>`;
    };

    const defs = resolveProjectDefinitions(project);
    const definedIds = new Set(defs.systems.map((entry) => entry.id));
    const systemIds = defs.systems.map((entry) => entry.id);
    for (const node of project.nodes) {
      if (!systemIds.includes(node.system)) systemIds.push(node.system);
    }
    const groups = systemIds
      .map((system) => {
        const roots = buildNodeTree(project, system);
        const html = roots.map((rootNode) => renderNode(rootNode)).join('');
        if (!html) {
          if (!definedIds.has(system)) return '';
          return `<section class="wb-tree-group">
            <div class="wb-tree-group-title">${systemPillHtml(project, system)}</div>
            <p class="wb-empty-inline">Noch keine Betriebsmittel in diesem Gewerk.</p>
          </section>`;
        }
        return `<section class="wb-tree-group">
          <div class="wb-tree-group-title">${systemPillHtml(project, system)}</div>
          <ul class="wb-tree-list">${html}</ul>
        </section>`;
      })
      .join('');
    return groups || `<p class="wb-empty">${searchActive ? `Keine Betriebsmittel für „${escapeHtml(state.navQuery)}“.` : 'Noch keine Betriebsmittel vorhanden. Lege mit „+ Gerät“ eines an.'}</p>`;
  }

  function paintNav(): void {
    if (!navBody) return;
    root.querySelectorAll<HTMLButtonElement>('[data-nav-mode]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.navMode === state.navMode);
    });
    const project = store.model;
    const counts = issueCountsByTarget(store.draft.issues, project);
    navBody.innerHTML =
      state.navMode === 'spaces' ? spaceTreeHtml(project, counts) : techniqueTreeHtml(project, counts);
  }

  // ---------------------------------------------------------------------------
  // Tabellen

  function ensureTables(): Record<TableId, TableModel> {
    const project = store.model;
    if (!tables || tablesProject !== project) {
      tables = buildProjectTables(project);
      tablesProject = project;
    }
    return tables;
  }

  function rowMatchesSelection(table: TableId, rowId: string): boolean {
    const sel = state.selection;
    if (!sel) return false;
    if (table === 'nodes') return sel.kind === 'node' && sel.id === rowId;
    if (table === 'edges') return sel.kind === 'edge' && sel.id === rowId;
    if (table === 'spaces') return sel.kind === 'space' && sel.id === rowId;
    if (sel.kind !== 'port') return false;
    return rowId.startsWith(`${sel.nodeId}:${sel.portId}:`);
  }

  function paintTableTabs(models: Record<TableId, TableModel>): void {
    if (!tableTabs) return;
    tableTabs.innerHTML = TABLE_ORDER.map((id) => {
      const active = id === state.table;
      const count = models[id].rows.length;
      return `<button type="button" role="tab" class="m3-table-tab${active ? ' is-active' : ''}" data-table-tab="${id}" aria-selected="${active}">${escapeHtml(TABLE_LABELS[id])} <span class="m3-tab-count">${count}</span></button>`;
    }).join('');
  }

  function paintTableBody(): void {
    const models = ensureTables();
    if (!tableHead || !tableBody) return;
    const model = models[state.table];
    const sort = state.sort[state.table] ?? null;
    const { rows, total } = queryTable(model, state.tableQuery, sort);
    if (tableFilter && tableFilter.value !== state.tableQuery) tableFilter.value = state.tableQuery;
    if (tableCount) {
      tableCount.textContent =
        rows.length === total ? `${total} ${total === 1 ? 'Zeile' : 'Zeilen'}` : `${rows.length} von ${total} Zeilen`;
    }
    tableHead.innerHTML = `<tr>${model.columns
      .map((column, index) => {
        const active = sort?.key === column.key;
        const indicator = active ? (sort?.dir === 'desc' ? '▾' : '▴') : '↕';
        return `<th class="${column.numeric ? 'num' : ''}${active ? ' is-sorted' : ''}">
          <button type="button" class="m3-sort-btn" data-sort-key="${escapeHtml(column.key)}" data-sort-column="${index}" title="Nach „${escapeHtml(column.label)}“ sortieren">${escapeHtml(column.label)} <span class="m3-sort-ind">${indicator}</span></button>
        </th>`;
      })
      .join('')}</tr>`;
    if (rows.length === 0) {
      const emptyText = total === 0 ? 'Noch keine Einträge.' : `Keine Zeilen für „${escapeHtml(state.tableQuery)}“.`;
      tableBody.innerHTML = `<tr><td class="m3-empty-cell" colspan="${model.columns.length}">${emptyText}</td></tr>`;
      return;
    }
    tableBody.innerHTML = rows
      .map(
        (row) =>
          `<tr class="wb-data-row${rowMatchesSelection(state.table, row.id) ? ' is-selected' : ''}" data-row-kind="${state.table}" data-row-id="${escapeAttribute(row.id)}" tabindex="0">${row.cells
            .map(
              (cell, index) =>
                `<td class="${model.columns[index]?.numeric ? 'num' : ''}${cell === '—' ? ' muted' : ''}">${escapeHtml(cell)}</td>`,
            )
            .join('')}</tr>`,
      )
      .join('');
  }

  function paintTables(): void {
    const models = ensureTables();
    paintTableTabs(models);
    paintTableBody();
  }

  function parseRowSelection(kind: TableId, rowId: string): SelectionTarget | null {
    if (kind === 'ports') {
      const match = /^(.*):([^:]*):(\d+)$/.exec(rowId);
      if (!match) return null;
      return { kind: 'port', nodeId: match[1]!, portId: match[2]! };
    }
    if (kind === 'nodes') return { kind: 'node', id: rowId };
    if (kind === 'edges') return { kind: 'edge', id: rowId };
    return { kind: 'space', id: rowId };
  }

  // ---------------------------------------------------------------------------
  // Inspector: Bausteine

  function fieldErrorHtml(field: string): string {
    const sel = state.selection;
    if (!sel) return '';
    const key = targetKey(sel);
    for (const issue of store.draft.issues) {
      if (issue.severity === 'info') continue;
      const target = resolveIssueTarget(issue, store.model);
      if (!target || targetKey(target) !== key) continue;
      if (!issue.path) continue;
      if (issue.path.endsWith(`.${field}`) || issue.path.includes(`.${field}[`)) {
        return `<div class="wb-field-error" title="${escapeAttribute(issue.code)}">${escapeHtml(issue.message)}</div>`;
      }
    }
    return '';
  }

  function roomOptions(project: Project, current: string | undefined): string {
    const index = buildSpaceIndex(project.spaces);
    const rooms = [...index.byId.values()]
      .filter((space) => space.kind === 'room')
      .sort((a, b) => a.id.localeCompare(b.id));
    return rooms
      .map((space) => {
        const path = spacePathLabel(space, index.byId) || space.name;
        return `<option value="${escapeAttribute(space.id)}"${space.id === (current ?? '') ? ' selected' : ''}>${escapeHtml(`${space.id} · ${path}`)}</option>`;
      })
      .join('');
  }

  function nodeSelectHtml(
    project: Project,
    current: string | undefined,
    options: { exclude?: string; system?: System; includeEmpty?: string; distributionOnly?: boolean } = {},
  ): string {
    const defs = resolveProjectDefinitions(project);
    const nodes = project.nodes
      .filter((node) => node.id !== options.exclude)
      .filter((node) => !options.system || node.system === options.system)
      .filter((node) => !options.distributionOnly || isDistributionType(defs, node.type) || node.id === current)
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id));
    const empty = options.includeEmpty !== undefined
      ? `<option value=""${!current ? ' selected' : ''}>${escapeHtml(options.includeEmpty)}</option>`
      : '';
    return `${empty}${nodes
      .map((node) => {
        const label = `${node.id} · ${node.name ?? node.type} (${node.system})`;
        return `<option value="${escapeAttribute(node.id)}"${node.id === current ? ' selected' : ''}>${escapeHtml(label)}</option>`;
      })
      .join('')}`;
  }

  function portSelectHtml(node: ProjectNode | undefined, current: string | undefined): string {
    const ports = node?.ports ?? [];
    return `<option value="">— kein Port —</option>${ports
      .map(
        (port) =>
          `<option value="${escapeAttribute(port.id)}"${port.id === current ? ' selected' : ''}>${escapeHtml(`${port.id} · ${port.label || port.device_type}`)}</option>`,
      )
      .join('')}`;
  }

  function symbolPreviewHtml(symbolId: string | undefined, system: System, type?: NodeType): string {
    const project = store.model;
    const defs = resolveProjectDefinitions(project);
    const expected = type ? expectedNodeClass(defs, type) : null;
    const display = resolveSymbolDisplay(
      {
        symbolId: symbolId ?? null,
        expectedClass: expected,
        fallbackLabel: symbolId?.trim() ? symbolId : 'Kein Symbol',
      },
      store.manifestIndex,
      store.symbolStore,
    );
    const entry = symbolId ? store.manifestIndex.get(symbolId) : undefined;
    const statusText = !symbolId
      ? 'Kein Symbol zugeordnet'
      : entry
        ? `${entry.label} · ${entry.system} · EN 81346 -${entry.en81346_class} · ${entry.status === 'missing' ? 'Datei fehlt (Platzhalter)' : 'vorhanden'}`
        : 'Nicht im Manifest – Platzhalter, im Tab „Symbole“ zuordenbar';
    return `<div class="wb-symbol-preview-wrap">
      <svg class="wb-symbol-preview ${systemCssClass(system)}" style="${systemStyleFor(defs.systemById.get(system))}" viewBox="0 0 64 64" role="img" aria-label="Symbolvorschau">${renderSymbolSlot(display, 2, 2, 60)}</svg>
      <div class="wb-symbol-meta">
        <span class="wb-symbol-status">${escapeHtml(statusText)}</span>
        <span class="wb-field-hint">Symbol-Katalog: Manifest + im Projekt verwendete Symbole. Fehlende Dateien im Tab „Symbole“ hochladen.</span>
      </div>
    </div>`;
  }

  function attrsRowsHtml(attrs: Record<string, unknown> | undefined): string {
    const entries = Object.entries(attrs ?? {});
    const rows = entries.length > 0 ? [...entries, [null, null] as const] : [];
    const renderRow = (key: unknown, value: unknown, index: number): string => {
      const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
      return `<div class="wb-attr-row">
        <input type="text" data-attr-key="${index}" placeholder="Schlüssel" value="${escapeAttribute(typeof key === 'string' ? key : '')}" aria-label="Attribut-Schlüssel" />
        <input type="text" data-attr-value="${index}" placeholder="Freitext / Wert" value="${escapeAttribute(text)}" aria-label="Attribut-Wert" />
      </div>`;
    };
    return `<div class="wb-attr-rows" id="wb-attr-rows">
      ${rows.map(([key, value], index) => renderRow(key, value, index)).join('')}
    </div>
    <button type="button" class="btn btn-small" data-action="add-attr-row">+ Attributzeile</button>`;
  }

  function attrsFromForm(form: HTMLFormElement): Record<string, unknown> | undefined {
    const keys = [...form.querySelectorAll<HTMLInputElement>('[data-attr-key]')];
    const values = [...form.querySelectorAll<HTMLInputElement>('[data-attr-value]')];
    const result: Record<string, unknown> = {};
    keys.forEach((keyInput, index) => {
      const key = keyInput.value.trim();
      if (!key) return;
      result[key] = values[index]?.value.trim() ?? '';
    });
    return Object.keys(result).length > 0 ? result : undefined;
  }

  function attributeValueCompatible(def: NodeAttributeDefinition, value: unknown): boolean {
    if (value === undefined) return true;
    if (def.type === 'text') return typeof value === 'string';
    if (def.type === 'number') return typeof value === 'number' && Number.isFinite(value);
    if (def.type === 'boolean') return typeof value === 'boolean';
    return typeof value === 'string' && (def.choices ?? []).includes(value);
  }

  function attributeFieldHtml(def: NodeAttributeDefinition, value: unknown): string {
    const label = `${def.label || def.key}${def.unit ? ` (${def.unit})` : ''}`;
    const keyAttr = escapeAttribute(def.key);
    const typeAttr = escapeAttribute(def.type);
    let control = '';
    if (def.type === 'boolean') {
      const current = value === true ? 'true' : value === false ? 'false' : '';
      control = `<select data-node-attr-key="${keyAttr}" data-node-attr-type="${typeAttr}">
        <option value=""${current === '' ? ' selected' : ''}>— nicht gesetzt —</option>
        <option value="true"${current === 'true' ? ' selected' : ''}>Ja</option>
        <option value="false"${current === 'false' ? ' selected' : ''}>Nein</option>
      </select>`;
    } else if (def.type === 'choice') {
      const current = typeof value === 'string' ? value : '';
      const choices = def.choices ?? [];
      control = `<select data-node-attr-key="${keyAttr}" data-node-attr-type="${typeAttr}">
        <option value=""${current === '' ? ' selected' : ''}>— nicht gesetzt —</option>
        ${choices.map((choice) => `<option value="${escapeAttribute(choice)}"${choice === current ? ' selected' : ''}>${escapeHtml(choice)}</option>`).join('')}
      </select>`;
    } else if (def.type === 'number') {
      const current = typeof value === 'number' ? String(value) : '';
      control = `<input type="number" step="any" data-node-attr-key="${keyAttr}" data-node-attr-type="${typeAttr}" value="${escapeAttribute(current)}" autocomplete="off" />`;
    } else {
      const current = typeof value === 'string' ? value : '';
      control = `<input type="text" data-node-attr-key="${keyAttr}" data-node-attr-type="${typeAttr}" value="${escapeAttribute(current)}" autocomplete="off" />`;
    }
    return `<label class="wb-field wb-typed-attr"><span>${escapeHtml(label)} <em class="mono">${escapeHtml(def.key)}</em></span>${control}</label>`;
  }

  function nodeAttrsSectionHtml(
    project: Project,
    attrsSource: Record<string, unknown> | undefined,
    type: NodeType,
  ): string {
    const defs = resolveProjectDefinitions(project);
    const attributeDefs = attributeDefsForType(defs, type);
    const attrs = attrsSource ?? {};
    const consumed = new Set<string>();
    const fields: string[] = [];
    for (const def of attributeDefs) {
      const hasValue = Object.prototype.hasOwnProperty.call(attrs, def.key);
      if (hasValue && !attributeValueCompatible(def, attrs[def.key])) continue;
      consumed.add(def.key);
      fields.push(attributeFieldHtml(def, attrs[def.key]));
    }
    const extraEntries = Object.entries(attrs).filter(([key]) => !consumed.has(key));
    const extraAttrs = Object.keys(Object.fromEntries(extraEntries)).length > 0 ? Object.fromEntries(extraEntries) : undefined;
    const typedBlock = attributeDefs.length
      ? `<p class="wb-field-hint">Attributumfang des Knotentyps <code>${escapeHtml(type)}</code>. Werte und Notizen bleiben am Knoten; nicht passende oder zusätzliche Werte stehen unter „Weitere Attribute“.</p>
         ${fields.length > 0 ? `<div class="wb-typed-attrs">${fields.join('')}</div>` : '<p class="wb-empty-inline">Keine passenden Werte für den Attributumfang dieses Typs.</p>'}
         <div class="wb-sublist-head"><strong>Weitere Attribute</strong><span class="wb-field-hint">frei, bleiben bei Typwechsel erhalten</span></div>`
      : '<p class="wb-field-hint">Freie Schlüssel-Wert-Paare – nicht schema-relevant, aber in Export und Diagramm verfügbar.</p>';
    return `<div id="wb-node-attrs">${typedBlock}${attrsRowsHtml(extraAttrs)}</div>`;
  }

  function rawAttrsFromNodeForm(form: HTMLFormElement, nextType?: NodeType): Record<string, unknown> {
    const result: Record<string, unknown> = { ...(attrsFromForm(form) ?? {}) };
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-node-attr-key]')) {
      const key = field.dataset.nodeAttrKey ?? '';
      if (!key) continue;
      const attrType = field.dataset.nodeAttrType as AttributeType | undefined;
      const raw = field.value.trim();
      if (!raw) {
        delete result[key];
        continue;
      }
      if (attrType === 'number') {
        const value = Number(raw.replace(',', '.'));
        result[key] = Number.isFinite(value) ? value : raw;
      } else if (attrType === 'boolean') {
        result[key] = raw === 'true';
      } else {
        result[key] = raw;
      }
    }
    // Beim Typwechsel stammen Werte aus freien Zeilen zunächst als Text. Passt
    // ein Schlüssel zum neuen Typ, wird der Wert typgerecht gedeutet, damit er
    // nicht fälschlich unter „Weitere Attribute“ landet (und umgekehrt erhalten bleibt).
    if (nextType) {
      const defs = resolveProjectDefinitions(store.model);
      const nextDefs = new Map(attributeDefsForType(defs, nextType).map((def) => [def.key, def]));
      for (const [key, value] of Object.entries(result)) {
        const def = nextDefs.get(key);
        if (!def || typeof value !== 'string') continue;
        if (def.type === 'number') {
          const numeric = Number(value.replace(',', '.'));
          if (value.trim() !== '' && Number.isFinite(numeric)) result[key] = numeric;
        } else if (def.type === 'boolean') {
          if (value === 'true') result[key] = true;
          else if (value === 'false') result[key] = false;
        }
      }
    }
    return result;
  }

  function attrsFromNodeForm(form: HTMLFormElement): Record<string, unknown> | undefined {
    const result: Record<string, unknown> = { ...(attrsFromForm(form) ?? {}) };
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-node-attr-key]')) {
      const key = field.dataset.nodeAttrKey ?? '';
      if (!key) continue;
      const attrType = field.dataset.nodeAttrType as AttributeType | undefined;
      const raw = field.value.trim();
      if (!raw) {
        delete result[key];
        continue;
      }
      if (attrType === 'number') {
        const value = Number(raw.replace(',', '.'));
        if (!Number.isFinite(value)) {
          throw new ModelCommandError(`Attribut "${key}" erwartet eine Zahl.`);
        }
        result[key] = value;
      } else if (attrType === 'boolean') {
        result[key] = raw === 'true';
      } else {
        result[key] = raw;
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  }

  function nodeSymbolMode(node: ProjectNode | null): 'inherit' | 'custom' | 'none' {
    if (!node) return 'inherit';
    if (node.symbol === null) return 'none';
    return node.symbol ? 'custom' : 'inherit';
  }

  function symbolIdForNodeForm(form: HTMLFormElement): string | undefined {
    const defs = resolveProjectDefinitions(store.model);
    const type = fieldValue(form, 'type') as NodeType;
    const mode = (fieldValue(form, 'symbol_mode') || 'inherit') as 'inherit' | 'custom' | 'none';
    if (mode === 'none') return undefined;
    if (mode === 'custom') return fieldValue(form, 'symbol') || undefined;
    return defs.nodeTypeById.get(type)?.default_symbol?.trim() || undefined;
  }

  function sectionHtml(title: string, body: string, open = true): string {
    return `<details class="wb-section"${open ? ' open' : ''}>
      <summary>${escapeHtml(title)}</summary>
      <div class="wb-section-body">${body}</div>
    </details>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector: Knoten

  function nodeFormHtml(project: Project, node: ProjectNode): string {
    const defs = resolveProjectDefinitions(project);
    const typeIds = defs.nodeTypes.map((entry) => entry.id);
    if (!typeIds.includes(node.type)) typeIds.push(node.type);
    const systemIds = defs.systems.map((entry) => entry.id);
    if (!systemIds.includes(node.system)) systemIds.push(node.system);
    const typeLabels = Object.fromEntries(defs.nodeTypes.map((entry) => [entry.id, entry.label || entry.id]));
    const systemLabels = Object.fromEntries(defs.systems.map((entry) => [entry.id, entry.label || entry.id]));
    const spaceIndex = buildSpaceIndex(project.spaces);
    const resolved = resolveNodeBmk(node, spaceIndex.byId.get(node.location_id));
    const bmk = node.bmk ?? {};
    const ports = node.ports ?? [];
    const outgoing = project.edges.filter((edge) => edge.from === node.id);
    const incoming = project.edges.filter((edge) => edge.to === node.id);
    const impact = nodeDeletionImpact(project, node.id);
    const selectedPortId = state.selection?.kind === 'port' ? state.selection.portId : null;
    const currentType = defs.nodeTypeById.get(node.type);
    const defaultSymbol = currentType?.default_symbol?.trim() ?? '';
    const symbolMode = nodeSymbolMode(node);
    const effectiveSymbol = resolveNodeSymbol(node, defs).symbol;
    const inheritLabel = defaultSymbol ? `Typ-Standard (${defaultSymbol})` : 'Typ-Standard (kein Standardsymbol)';

    const portRows = ports
      .map(
        (port) => `<li class="wb-link-row${selectedPortId === port.id ? ' is-selected' : ''}">
          <button type="button" class="wb-link-btn" data-action="select-port" data-node-id="${escapeAttribute(node.id)}" data-port-id="${escapeAttribute(port.id)}">
            <span class="mono">${escapeHtml(port.id)}</span>
            <span>${escapeHtml(port.label || port.device_type)}</span>
            <span class="muted">${escapeHtml(port.direction)} · ${escapeHtml(port.device_type)}</span>
          </button>
        </li>`,
      )
      .join('');
    const edgeRow = (edge: Edge, direction: 'out' | 'in'): string => {
      const other = direction === 'out' ? edge.to : edge.from;
      return `<li class="wb-link-row">
        <button type="button" class="wb-link-btn" data-action="select-edge" data-id="${escapeAttribute(edge.id)}">
          <span class="mono">${escapeHtml(edge.id)}</span>
          <span>${direction === 'out' ? '→' : '←'} ${escapeHtml(other)}</span>
          <span class="muted">${escapeHtml(edge.cable_type)} · ${escapeHtml(String(edge.length_m))} m</span>
        </button>
      </li>`;
    };

    const newPortForm = state.newPortOpen
      ? `<div class="wb-mini-form" data-mini-form="new-port" data-node-id="${escapeAttribute(node.id)}">
          <div class="wb-mini-form-title">Neuer Port</div>
          <div class="wb-grid-2">
            <label class="wb-field"><span>Port-ID <em>Bezeichner</em></span><input type="text" name="id" value="${escapeAttribute(suggestPortId(node))}" data-field="new-port-id" autocomplete="off" /></label>
            <label class="wb-field"><span>Richtung</span><select name="direction">${optionsHtml(PORT_DIRECTIONS, 'out')}</select></label>
            <label class="wb-field"><span>Gerätetyp <em>Katalog/Enum</em></span><input type="text" name="device_type" value="MCB" autocomplete="off" /></label>
            <label class="wb-field"><span>Label</span><input type="text" name="label" placeholder="z. B. Abgang 6" autocomplete="off" /></label>
            <label class="wb-field"><span>Symbol (optional)</span><input type="text" name="symbol" list="wb-symbol-options" autocomplete="off" /></label>
            <label class="wb-field"><span>Klemme <em>Freitext</em></span><input type="text" name="terminal" placeholder="z. B. X1:1-2" autocomplete="off" /></label>
          </div>
          <div class="wb-form-actions">
            <button type="button" class="btn btn-small btn-primary" data-action="submit-new-port">Port anlegen</button>
            <button type="button" class="btn btn-small" data-action="cancel-new-port">Abbrechen</button>
          </div>
        </div>`
      : '';

    const parentOptions = nodeSelectHtml(project, node.parent_id, {
      exclude: node.id,
      system: node.system,
      includeEmpty: '— kein technischer Elternteil (Wurzel) —',
      distributionOnly: true,
    });
    const descendants = new Set<string>();
    {
      let changed = true;
      while (changed) {
        changed = false;
        for (const candidate of project.nodes) {
          if (candidate.parent_id && (candidate.parent_id === node.id || descendants.has(candidate.parent_id)) && !descendants.has(candidate.id)) {
            descendants.add(candidate.id);
            changed = true;
          }
        }
      }
    }

    return `<div class="wb-inspector-head">
        <div><span class="wb-eyebrow">Betriebsmittel</span><h2>${escapeHtml(node.id)}</h2></div>
        ${systemPillHtml(project, node.system)}
      </div>
      <form class="wb-form" data-form="node" data-node-id="${escapeAttribute(node.id)}">
        ${sectionHtml(
          'Identität',
          `<label class="wb-field"><span>ID <em>Bezeichner · strukturdefinierend · eindeutig</em></span>${fieldHtml('id', node.id)}${fieldErrorHtml('id')}<span class="wb-field-hint">Umbenennen zieht alle Referenzen (Kinder, Kabel) automatisch nach.</span></label>
           <label class="wb-field"><span>Name <em>Freitext</em></span><input type="text" name="name" data-field="name" list="wb-name-options" value="${escapeAttribute(node.name ?? '')}" autocomplete="off" />${fieldErrorHtml('name')}</label>
           <div class="wb-grid-2">
             <label class="wb-field"><span>Typ <em>Projektdefinition</em></span><select name="type" data-field="type">${optionsHtml(typeIds, node.type, typeLabels)}</select>${fieldErrorHtml('type')}</label>
             <label class="wb-field"><span>Gewerk <em>Projektdefinition</em></span><select name="system" data-field="system">${optionsHtml(systemIds, node.system, systemLabels)}</select>${fieldErrorHtml('system')}</label>
           </div>
           <label class="wb-field"><span>Symbolquelle <em>Typ-Standard, Override oder ausdrücklich keins</em></span><select name="symbol_mode" id="wb-node-symbol-mode">
             <option value="inherit"${symbolMode === 'inherit' ? ' selected' : ''}>${escapeHtml(inheritLabel)}</option>
             <option value="custom"${symbolMode === 'custom' ? ' selected' : ''}>Eigenes Symbol (Override)</option>
             <option value="none"${symbolMode === 'none' ? ' selected' : ''}>Ausdrücklich kein Symbol</option>
           </select>${fieldErrorHtml('symbol')}</label>
           <div id="wb-node-symbol-override"${symbolMode === 'custom' ? '' : ' hidden'}>
             <label class="wb-field"><span>Eigenes Symbol <em>Katalog (Manifest)</em></span><input type="text" name="symbol" data-field="symbol" list="wb-symbol-options" value="${escapeAttribute(typeof node.symbol === 'string' ? node.symbol : '')}" placeholder="Symbol-ID, z. B. elt.socket" autocomplete="off"${symbolMode === 'custom' ? '' : ' disabled'} /></label>
           </div>
           <div id="wb-symbol-preview-slot">${symbolPreviewHtml(effectiveSymbol ?? undefined, node.system, node.type)}</div>
           <label class="wb-field"><span>Tag <em>abgeleitet oder eigener Wert (Freitext)</em></span>${fieldHtml('tag', node.tag ?? '')}${fieldErrorHtml('tag')}<span class="wb-field-hint">Abgeleitet: <code>${escapeHtml(resolved.tagSource === 'explicit' ? resolved.tag : formatBmkTag(resolved.bmk))}</code> · BMK: <code>${escapeHtml(formatBmkTag(resolved.bmk))}</code></span></label>
           <details class="wb-subdetails"><summary>BMK überschreiben (optional)</summary>
             <div class="wb-grid-3">
               <label class="wb-field"><span>Funktion</span><input type="text" name="bmk_function" value="${escapeAttribute(bmk.function ?? '')}" placeholder="${escapeAttribute(resolved.bmk.function)}" autocomplete="off" /></label>
               <label class="wb-field"><span>Ort</span><input type="text" name="bmk_location" value="${escapeAttribute(bmk.location ?? '')}" placeholder="${escapeAttribute(resolved.bmk.location)}" autocomplete="off" /></label>
               <label class="wb-field"><span>Produkt</span><input type="text" name="bmk_product" value="${escapeAttribute(bmk.product ?? '')}" placeholder="${escapeAttribute(resolved.bmk.product)}" autocomplete="off" /></label>
             </div>
           </details>`,
        )}
        ${sectionHtml(
          'Einordnung',
          `<label class="wb-field"><span>Raum <em>Referenz auf Ortsbaum</em></span><select name="location_id" data-field="location_id">${roomOptions(project, node.location_id)}</select>${fieldErrorHtml('location_id')}</label>
           <label class="wb-field"><span>Technischer Elternteil <em>Referenz · gleiches Gewerk</em></span><select name="parent_id" data-field="parent_id">${parentOptions}</select>${fieldErrorHtml('parent_id')}</label>
           <button type="button" class="btn btn-small" data-action="select-space" data-id="${escapeAttribute(node.location_id)}">Raum im Ortsbaum zeigen</button>`,
        )}
        ${sectionHtml(
          'Technik & Ports',
          `<label class="wb-field"><span>Leistung (W) <em>Zahl, optional</em></span><input type="number" name="power_w" data-field="power_w" min="0" step="any" value="${node.power_w ?? ''}" />${fieldErrorHtml('power_w')}</label>
           <div class="wb-sublist-head"><strong>Ports <span class="muted">(${ports.length})</span></strong><button type="button" class="btn btn-small" data-action="toggle-new-port">${state.newPortOpen ? 'Schließen' : '+ Port'}</button></div>
           ${ports.length > 0 ? `<ul class="wb-link-list">${portRows}</ul>` : '<p class="wb-empty-inline">Keine Ports definiert.</p>'}
           ${newPortForm}`,
        )}
        ${sectionHtml(
          'Verbindungen',
          `<div class="wb-sublist-head"><strong>Abgehend <span class="muted">(${outgoing.length})</span></strong><button type="button" class="btn btn-small" data-action="new-edge-from-node" data-id="${escapeAttribute(node.id)}">+ Kabel zu …</button></div>
           ${outgoing.length > 0 ? `<ul class="wb-link-list">${outgoing.map((edge) => edgeRow(edge, 'out')).join('')}</ul>` : '<p class="wb-empty-inline">Keine abgehenden Kabel.</p>'}
           <div class="wb-sublist-head"><strong>Ankommend <span class="muted">(${incoming.length})</span></strong></div>
           ${incoming.length > 0 ? `<ul class="wb-link-list">${incoming.map((edge) => edgeRow(edge, 'in')).join('')}</ul>` : '<p class="wb-empty-inline">Keine ankommenden Kabel.</p>'}`,
        )}
        ${sectionHtml(
          'Zusatzattribute & Notizen',
          nodeAttrsSectionHtml(project, node.attrs, node.type),
          attributeDefsForType(defs, node.type).length > 0,
        )}
        <div class="wb-form-actions wb-form-actions--sticky">
          <button type="submit" class="btn btn-primary" id="wb-node-save">Änderungen speichern</button>
          <button type="button" class="btn" data-action="duplicate-node">Duplizieren</button>
          <button type="button" class="btn" data-action="remember-template">Als Vorlage merken</button>
          <button type="button" class="btn btn-danger" data-action="delete-node"${descendants.size > 0 || impact.edgeIds.length > 0 ? ` title="Löscht ${descendants.size} Kind(er) und ${impact.edgeIds.length} Kabel mit – per Undo widerrufbar"` : ''}>Löschen${descendants.size > 0 || impact.edgeIds.length > 0 ? ` (${descendants.size + 1} Knoten, ${impact.edgeIds.length} Kabel)` : ''}</button>
        </div>
      </form>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector: Kante

  function edgeFormHtml(project: Project, edge: Edge | null, presetFrom?: string): string {
    const fromId = edge?.from ?? presetFrom ?? '';
    const fromNode = project.nodes.find((node) => node.id === fromId);
    const toNode = project.nodes.find((node) => node.id === (edge?.to ?? ''));
    const suggestedId = edge?.id ?? suggestEdgeId(project);
    const reserve = edge?.attrs?.reserve_pct;
    const reserveText = typeof reserve === 'number' ? String(reserve) : '';
    const defaultRole =
      edge?.role ??
      (fromNode && toNode ? (fromNode.system !== toNode.system ? 'supply' : 'power') : 'power');
    const roleOptions = EDGE_ROLES.map(
      (role) =>
        `<option value="${role}"${role === defaultRole ? ' selected' : ''}>${escapeHtml(ROLE_LABELS[role])}</option>`,
    ).join('');
    const fromLabel = fromNode ? `${fromNode.id} · ${fromNode.system}` : '— wählen —';

    return `<div class="wb-inspector-head">
        <div><span class="wb-eyebrow">${edge ? 'Leitung / Kante' : 'Neue Leitung'}</span><h2>${escapeHtml(edge ? edge.id : 'Kabel anlegen')}</h2></div>
        ${edge ? systemPillHtml(project, edge.system) : ''}
      </div>
      <form class="wb-form" data-form="edge" data-edge-id="${escapeAttribute(edge?.id ?? '')}">
        ${sectionHtml(
          'Identität',
          `<label class="wb-field"><span>ID <em>Bezeichner · automatisch fortlaufend, editierbar</em></span>${fieldHtml('id', suggestedId)}${fieldErrorHtml('id')}</label>
           <label class="wb-field"><span>Kabeltyp <em>Projektvorschläge + Freitext</em></span><input type="text" name="cable_type" data-field="cable_type" list="wb-cable-options" value="${escapeAttribute(edge?.cable_type ?? '')}" placeholder="z. B. NYM-J 3x1,5" autocomplete="off" />${fieldErrorHtml('cable_type')}<span class="wb-field-hint">Vorschläge stammen aus bereits verwendeten Kabeltypen dieses Projekts.</span></label>
           <div class="wb-grid-2">
             <label class="wb-field"><span>Länge (m) <em>Zahl ≥ 0</em></span><input type="number" name="length_m" data-field="length_m" min="0" step="any" value="${edge?.length_m ?? ''}" />${fieldErrorHtml('length_m')}</label>
             <label class="wb-field"><span>Reserve (%) <em>Zahl, optional</em></span><input type="number" name="reserve_pct" min="0" step="any" value="${escapeAttribute(reserveText)}" /></label>
           </div>
           <div class="wb-grid-2">
             <label class="wb-field"><span>Rolle <em>Schema-Auswahl</em></span><select name="role" data-field="role">${roleOptions}</select>${fieldErrorHtml('role')}</label>
             <label class="wb-field"><span>Ring-ID <em>Freitext, optional</em></span>${fieldHtml('ring_id', edge?.ring_id ?? '')}${fieldErrorHtml('ring_id')}</label>
           </div>
           <label class="wb-field"><span>Tag <em>Freitext, optional</em></span>${fieldHtml('tag', edge?.tag ?? '')}${fieldErrorHtml('tag')}</label>`,
        )}
        ${sectionHtml(
          'Verbindung',
          `<div class="wb-grid-2">
             <label class="wb-field"><span>Von <em>Referenz auf Betriebsmittel</em></span><select name="from" data-field="from">${nodeSelectHtml(project, fromId, { includeEmpty: '— Quellknoten wählen —' })}</select>${fieldErrorHtml('from')}</label>
             <label class="wb-field"><span>Nach <em>Referenz auf Betriebsmittel</em></span><select name="to" data-field="to">${nodeSelectHtml(project, edge?.to, { includeEmpty: '— Zielknoten wählen —' })}</select>${fieldErrorHtml('to')}</label>
           </div>
           <div class="wb-grid-2">
             <label class="wb-field"><span>Port von <em>Referenz</em></span><select name="from_port">${portSelectHtml(fromNode, edge?.from_port)}</select>${fieldErrorHtml('from_port')}</label>
             <label class="wb-field"><span>Port nach <em>Referenz</em></span><select name="to_port">${portSelectHtml(toNode, edge?.to_port)}</select>${fieldErrorHtml('to_port')}</label>
           </div>
           <p class="wb-field-hint" id="wb-edge-hint">Das Gewerk der Kante wird vom Quellknoten übernommen (<strong>${escapeHtml(fromLabel)}</strong>). ${fromNode && toNode && fromNode.system !== toNode.system ? 'Gewerkswechsel → Rolle <code>supply</code> (Schnittstelle).' : ''}</p>`,
        )}
        <div class="wb-form-actions wb-form-actions--sticky">
          <button type="submit" class="btn btn-primary" id="wb-edge-save">${edge ? 'Änderungen speichern' : 'Kabel anlegen'}</button>
          ${edge ? `<button type="button" class="btn btn-danger" data-action="delete-edge">Kabel löschen</button>` : '<button type="button" class="btn" data-action="close-panel">Abbrechen</button>'}
        </div>
      </form>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector: Port

  function portFormHtml(node: ProjectNode, port: Port): string {
    const terminal = port.attrs?.terminal;
    const terminalText = typeof terminal === 'string' || typeof terminal === 'number' ? String(terminal) : '';
    return `<div class="wb-inspector-head">
        <div><span class="wb-eyebrow">Port von ${escapeHtml(node.id)}</span><h2>${escapeHtml(port.id)}</h2></div>
        ${systemPillHtml(store.model, node.system)}
      </div>
      <form class="wb-form" data-form="port" data-node-id="${escapeAttribute(node.id)}" data-port-id="${escapeAttribute(port.id)}">
        ${sectionHtml(
          'Port',
          `<label class="wb-field"><span>Port-ID <em>Bezeichner · eindeutig am Knoten</em></span>${fieldHtml('id', port.id)}${fieldErrorHtml('id')}</label>
           <div class="wb-grid-2">
             <label class="wb-field"><span>Richtung <em>Schema-Auswahl</em></span><select name="direction" data-field="direction">${optionsHtml(PORT_DIRECTIONS, port.direction)}</select>${fieldErrorHtml('direction')}</label>
             <label class="wb-field"><span>Gerätetyp <em>Katalog/Enum</em></span>${fieldHtml('device_type', port.device_type)}${fieldErrorHtml('device_type')}</label>
           </div>
           <label class="wb-field"><span>Label <em>Freitext</em></span>${fieldHtml('label', port.label)}${fieldErrorHtml('label')}</label>
           <label class="wb-field"><span>Symbol (optional) <em>Katalog (Manifest)</em></span><input type="text" name="symbol" data-field="symbol" list="wb-symbol-options" value="${escapeAttribute(port.symbol ?? '')}" autocomplete="off" />${fieldErrorHtml('symbol')}</label>
           <div id="wb-symbol-preview-slot">${symbolPreviewHtml(port.symbol, node.system)}</div>
           <label class="wb-field"><span>BMK-Produkt (optional) <em>Freitext</em></span>${fieldHtml('bmk_product', port.bmk_product ?? '')}</label>
           <label class="wb-field"><span>Klemme <em>Freitext</em></span>${fieldHtml('terminal', terminalText)}</label>
           <p class="wb-field-hint">Erwartete EN-81346-Klasse für <code>${escapeHtml(port.device_type)}</code>: ${escapeHtml(getExpectedPortClass(port.device_type) ?? '—')}.</p>`,
        )}
        <div class="wb-form-actions wb-form-actions--sticky">
          <button type="submit" class="btn btn-primary" id="wb-port-save">Änderungen speichern</button>
          <button type="button" class="btn" data-action="select-node" data-id="${escapeAttribute(node.id)}">← Zum Gerät</button>
          <button type="button" class="btn btn-danger" data-action="delete-port">Port löschen</button>
        </div>
      </form>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector: Raum

  function spaceOptionsForParent(project: Project, kind: SpaceKind, current: string | undefined, excludeId?: string): string {
    if (kind === 'building') return '<option value="">— Gebäude hat keinen Elternteil —</option>';
    const parentKind = kind === 'floor' ? 'building' : 'floor';
    const parents = project.spaces
      .filter((space) => space.kind === parentKind && space.id !== excludeId)
      .sort((a, b) => a.id.localeCompare(b.id));
    return `<option value=""${!current ? ' selected' : ''}>— ${parentKind === 'building' ? 'Gebäude' : 'Geschoss'} wählen —</option>${parents
      .map(
        (space) =>
          `<option value="${escapeAttribute(space.id)}"${space.id === current ? ' selected' : ''}>${escapeHtml(`${space.id} · ${space.name}`)}</option>`,
      )
      .join('')}`;
  }

  function defaultParentSpaceId(project: Project, kind: SpaceKind, excludeId?: string): string | undefined {
    if (kind === 'building') return undefined;
    const parentKind: SpaceKind = kind === 'floor' ? 'building' : 'floor';
    return project.spaces
      .filter((space) => space.kind === parentKind && space.id !== excludeId)
      .sort((a, b) => a.id.localeCompare(b.id))[0]?.id;
  }

  function suggestedNewSpaceContext(
    project: Project,
    selection: SelectionTarget | null,
  ): { kind: SpaceKind; parentId: string | undefined } {
    if (selection?.kind === 'space') {
      const selected = project.spaces.find((space) => space.id === selection.id);
      if (selected?.kind === 'building') return { kind: 'floor', parentId: selected.id };
      if (selected?.kind === 'floor') return { kind: 'room', parentId: selected.id };
      if (selected?.kind === 'room') {
        const parentId = project.spaces.some((space) => space.id === selected.parent_id && space.kind === 'floor')
          ? selected.parent_id
          : defaultParentSpaceId(project, 'room');
        return { kind: 'room', parentId };
      }
    }
    if (selection?.kind === 'node') {
      const node = project.nodes.find((entry) => entry.id === selection.id);
      const room = node ? project.spaces.find((space) => space.id === node.location_id) : undefined;
      if (room) {
        const parentId = project.spaces.some((space) => space.id === room.parent_id && space.kind === 'floor')
          ? room.parent_id
          : defaultParentSpaceId(project, 'room');
        return { kind: 'room', parentId };
      }
    }
    const hasBuilding = project.spaces.some((space) => space.kind === 'building');
    if (!hasBuilding) return { kind: 'building', parentId: undefined };
    const hasFloor = project.spaces.some((space) => space.kind === 'floor');
    if (!hasFloor) return { kind: 'floor', parentId: defaultParentSpaceId(project, 'floor') };
    return { kind: 'room', parentId: defaultParentSpaceId(project, 'room') };
  }

  function spaceFormHtml(project: Project, space: Space | null, presetKind?: SpaceKind, presetParent?: string): string {
    const kind: SpaceKind = space?.kind ?? presetKind ?? 'room';
    const parentId = space?.parent_id ?? (presetParent && presetKind === kind ? presetParent : undefined);
    const suggestedId = space?.id ?? suggestSpaceId(project, kind);
    const devices = space ? project.nodes.filter((node) => node.location_id === space.id) : [];
    const children = space ? project.spaces.filter((candidate) => candidate.parent_id === space.id) : [];
    const impact = space ? spaceDeletionImpact(project, space.id) : null;
    const hasCascade = Boolean(
      impact && (impact.spaceIds.length > 1 || impact.nodeIds.length > 0 || impact.edgeIds.length > 0),
    );
    const cascadeText = impact
      ? `${impact.spaceIds.length} ${impact.spaceIds.length === 1 ? 'Ort' : 'Orte'}, ${impact.nodeIds.length} ${impact.nodeIds.length === 1 ? 'Gerät' : 'Geräte'}, ${impact.edgeIds.length} Kabel`
      : '';
    return `<div class="wb-inspector-head">
        <div><span class="wb-eyebrow">${space ? SPACE_KIND_LABELS[space.kind] : 'Neuer Ort'}</span><h2>${escapeHtml(space ? space.id : 'Ort anlegen')}</h2></div>
        ${space ? `<span class="wb-kind-tag wb-kind-${space.kind}">${escapeHtml(SPACE_KIND_LABELS[space.kind])}</span>` : ''}
      </div>
      <form class="wb-form" data-form="space" data-space-id="${escapeAttribute(space?.id ?? '')}">
        ${sectionHtml(
          'Ort',
          `<label class="wb-field"><span>ID <em>Bezeichner · strukturdefinierend · eindeutig</em></span>${fieldHtml('id', suggestedId)}${fieldErrorHtml('id')}<span class="wb-field-hint">Umbenennen aktualisiert Kinder und Geräte-Raumzuordnungen.</span></label>
           <div class="wb-grid-2">
             <label class="wb-field"><span>Art <em>Schema-Auswahl</em></span><select name="kind" data-field="kind" id="wb-space-kind">${SPACE_KINDS.map((entry) => `<option value="${entry}"${entry === kind ? ' selected' : ''}>${escapeHtml(SPACE_KIND_LABELS[entry])}</option>`).join('')}</select>${fieldErrorHtml('kind')}</label>
             <label class="wb-field"><span>Code <em>Freitext, z. B. EG.02</em></span>${fieldHtml('code', space?.code ?? '')}${fieldErrorHtml('code')}</label>
           </div>
           <label class="wb-field"><span>Name <em>Freitext</em></span>${fieldHtml('name', space?.name ?? '')}${fieldErrorHtml('name')}</label>
           <label class="wb-field"><span>Übergeordnet <em>Referenz auf Ortsbaum</em></span><select name="parent_id" data-field="parent_id" id="wb-space-parent">${spaceOptionsForParent(project, kind, parentId, space?.id)}</select>${fieldErrorHtml('parent_id')}</label>`,
        )}
        ${
          space
            ? sectionHtml(
                `Inhalt`,
                `<div class="wb-sublist-head"><strong>Geräte im Raum <span class="muted">(${devices.length})</span></strong><button type="button" class="btn btn-small" data-action="new-node-in-space" data-room="${escapeAttribute(space.id)}">+ Gerät hier</button></div>
                 ${devices.length > 0 ? `<ul class="wb-link-list">${devices.map((node) => `<li class="wb-link-row"><button type="button" class="wb-link-btn" data-action="select-node" data-id="${escapeAttribute(node.id)}"><span class="wb-type-tag">${escapeHtml(node.type)}</span><span class="mono">${escapeHtml(node.id)}</span><span>${escapeHtml(node.name ?? '')}</span></button></li>`).join('')}</ul>` : '<p class="wb-empty-inline">Noch keine Geräte in diesem Raum.</p>'}
                 ${children.length > 0 ? `<div class="wb-sublist-head"><strong>Untergeordnete Orte <span class="muted">(${children.length})</span></strong></div><ul class="wb-link-list">${children.map((child) => `<li class="wb-link-row"><button type="button" class="wb-link-btn" data-action="select-space" data-id="${escapeAttribute(child.id)}"><span class="mono">${escapeHtml(child.id)}</span><span>${escapeHtml(child.name)}</span></button></li>`).join('')}</ul>` : ''}`,
              )
            : ''
        }
        <div class="wb-form-actions wb-form-actions--sticky">
          <button type="submit" class="btn btn-primary" id="wb-space-save">${space ? 'Änderungen speichern' : 'Ort anlegen'}</button>
          ${space ? `<button type="button" class="btn" data-action="remember-space-parent" data-id="${escapeAttribute(space.id)}">Kind anlegen</button><button type="button" class="btn btn-danger" data-action="delete-space"${hasCascade ? ` title="Löscht ${escapeAttribute(cascadeText)} mit – per Undo widerrufbar"` : ''}>Ort löschen${hasCascade ? ` (${escapeHtml(cascadeText)})` : ''}</button>` : '<button type="button" class="btn" data-action="close-panel">Abbrechen</button>'}
        </div>
      </form>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector: Palette & Vorlagen

  function paletteHtml(project: Project): string {
    const defs = resolveProjectDefinitions(project);
    const paletteSystem = defs.systemById.has(state.paletteSystem)
      ? state.paletteSystem
      : (defs.systems[0]?.id ?? '');
    state.paletteSystem = paletteSystem;
    const paletteType = defs.nodeTypeById.get(paletteSystem);
    void paletteType;
    const systemLabels = Object.fromEntries(defs.systems.map((entry) => [entry.id, entry.label || entry.id]));
    const typeLabels = Object.fromEntries(defs.nodeTypes.map((entry) => [entry.id, entry.label || entry.id]));
    const selSpaceId = state.selection?.kind === 'space' ? state.selection.id : null;
    const selNodeId = state.selection?.kind === 'node' ? state.selection.id : null;
    const selSpace = selSpaceId ? project.spaces.find((space) => space.id === selSpaceId) : undefined;
    const selNode = selNodeId ? project.nodes.find((node) => node.id === selNodeId) : undefined;
    const firstRoom = project.spaces.find((space) => space.kind === 'room')?.id ?? '';
    const contextRoom = selSpace?.kind === 'room' ? selSpace.id : selNode?.location_id ?? firstRoom;
    const rooms = roomOptions(project, contextRoom);
    const defaultParent =
      selNode && selNode.system === paletteSystem && isDistributionType(defs, selNode.type) ? selNode.id : undefined;
    const suggestions = deriveDeviceSuggestions(project);
    const parentOptions = nodeSelectHtml(project, defaultParent, {
      system: paletteSystem || undefined,
      includeEmpty: '— keiner (Wurzel im Gewerk) —',
      distributionOnly: true,
    });

    const suggestionButtons = suggestions
      .map((suggestion) => {
        const entry = suggestion.symbol ? store.manifestIndex.get(suggestion.symbol) : undefined;
        const preview = suggestion.symbol
          ? symbolPreviewInline(suggestion.symbol, suggestion.system, suggestion.type)
          : '<span class="wb-palette-placeholder" aria-hidden="true">–</span>';
        return `<button type="button" class="wb-palette-item" data-action="pick-suggestion" data-type="${escapeAttribute(suggestion.type)}" data-system="${escapeAttribute(suggestion.system)}" data-symbol="${escapeAttribute(suggestion.symbol ?? '')}" data-name="${escapeAttribute(suggestion.sampleName ?? '')}" title="${escapeAttribute(entry ? `${entry.label} · EN 81346 -${entry.en81346_class}` : 'Ohne Symbol')}">
          ${preview}
          <span class="wb-palette-text"><strong>${escapeHtml(typeLabels[suggestion.type] ?? suggestion.type)}${suggestion.symbol ? ` · ${escapeHtml(suggestion.symbol)}` : ''}</strong><span>${escapeHtml(systemLabels[suggestion.system] ?? suggestion.system)}${entry ? ` · ${escapeHtml(entry.label)}` : ''} · ${suggestion.count}× im Projekt</span></span>
        </button>`;
      })
      .join('');

    const typeButtons = defs.nodeTypes
      .map(
        (entry) =>
          `<button type="button" class="wb-type-btn" data-action="pick-type" data-type="${escapeAttribute(entry.id)}" title="${escapeAttribute(`${entry.id} · Rolle ${entry.role}${entry.id_prefix ? ` · Präfix ${entry.id_prefix}` : ''}`)}">${escapeHtml(entry.label || entry.id)}</button>`,
      )
      .join('');
    const needsSchema = defs.systems.length === 0 || defs.nodeTypes.length === 0;
    const schemaNotice = needsSchema
      ? `<div class="wb-schema-callout">
          <strong>Gewerke und Knotentypen fehlen noch.</strong>
          <span>Lege zuerst in der <button type="button" class="link-btn" data-action="open-definitions">Schema-Verwaltung</button> mindestens ein Gewerk und einen Knotentyp an${store.hasExample ? ' – oder lade die Beispieldaten' : ''}.</span>
          <div class="wb-empty-actions">
            <button type="button" class="btn btn-small btn-primary" data-action="open-definitions">Schema verwalten</button>
            ${store.hasExample ? '<button type="button" class="btn btn-small" data-action="load-example">Beispieldaten laden</button>' : ''}
          </div>
        </div>`
      : '';

    const templates = state.myTemplates.length
      ? state.myTemplates
          .map(
            (template, index) =>
              `<button type="button" class="wb-palette-item" data-action="pick-template" data-index="${index}">
                <span class="wb-palette-placeholder" aria-hidden="true">★</span>
                <span class="wb-palette-text"><strong>${escapeHtml(template.label)}</strong><span>Meine Vorlage (Sitzung)</span></span>
              </button>`,
          )
          .join('')
      : '<p class="wb-empty-inline">Noch keine Vorlagen. In einem Gerät „Als Vorlage merken“ wählen – Vorlagen entstehen fließend aus dem Projekt, kein fester Katalog.</p>';

    return `<div class="wb-inspector-head">
        <div><span class="wb-eyebrow">Palette</span><h2>Gerät hinzufügen</h2></div>
        <button type="button" class="btn btn-small" data-action="close-panel" aria-label="Palette schließen">✕</button>
      </div>
      <div class="wb-palette">
        <p class="wb-field-hint">Kontext wählen – Vorlage oder Typ anklicken. ID, Symbol und Raum werden vorbelegt; alles bleibt im Inspector änderbar.</p>
        ${schemaNotice}
        <div class="wb-grid-2">
          <label class="wb-field"><span>Raum <em>Referenz</em></span><select id="wb-palette-room" data-field="location_id">${rooms}</select></label>
          <label class="wb-field"><span>Gewerk <em>für „Nach Typ“ &amp; Elternteil</em></span><select id="wb-palette-system">${optionsHtml(defs.systems.map((entry) => entry.id), paletteSystem, systemLabels)}</select></label>
        </div>
        ${rooms ? '' : '<p class="wb-empty-inline">Noch kein Raum vorhanden. Lege zuerst mit „+ Ort“ ein Gebäude, ein Geschoss und einen Raum an.</p>'}
        <label class="wb-field"><span>Elternteil (optional) <em>nur gleiches Gewerk, Rolle distribution</em></span><select id="wb-palette-parent">${parentOptions}</select></label>
        <div class="wb-sublist-head"><strong>Wie im Projekt</strong><span class="wb-field-hint">aus vorhandenen Geräten abgeleitet</span></div>
        <div class="wb-palette-list">${suggestionButtons || '<p class="wb-empty-inline">Noch keine Geräte im Projekt – wähle unten einen Typ.</p>'}</div>
        <div class="wb-sublist-head"><strong>Meine Vorlagen</strong><span class="wb-field-hint">nur für diese Sitzung</span></div>
        <div class="wb-palette-list">${templates}</div>
        <div class="wb-sublist-head"><strong>Nach Typ anlegen</strong><span class="wb-field-hint">Symbol aus ähnlichem Gerät, sonst leer</span></div>
        <div class="wb-type-grid">${typeButtons || '<p class="wb-empty-inline">Noch keine Knotentypen definiert.</p>'}</div>
      </div>`;
  }

  function symbolPreviewInline(symbolId: string, system: System, type?: NodeType): string {
    const defs = resolveProjectDefinitions(store.model);
    const display = resolveSymbolDisplay(
      {
        symbolId,
        expectedClass: type ? expectedNodeClass(defs, type) : null,
        fallbackLabel: symbolId,
      },
      store.manifestIndex,
      store.symbolStore,
    );
    return `<svg class="wb-palette-preview ${systemCssClass(system)}" style="${systemStyleFor(defs.systemById.get(system))}" viewBox="0 0 64 64" aria-hidden="true">${renderSymbolSlot(display, 2, 2, 60)}</svg>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector: Projekt (Metadaten, Neu, Import/Export)

  function projectFileBase(name: string): string {
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return slug || 'projekt';
  }

  function exportProjectFile(format: SourceFormat): void {
    const draft = store.modelDraft;
    if (!draft.valid) {
      const firstError = draft.issues.find((issue) => issue.severity === 'error');
      toast(
        'error',
        `Export nicht möglich: zuerst die Modellfehler beheben (${firstError ? firstError.message : 'Validierung fehlgeschlagen'}).`,
      );
      return;
    }
    const extension = format === 'json' ? 'json' : 'yaml';
    const mime = format === 'json' ? 'application/json;charset=utf-8' : 'application/yaml;charset=utf-8';
    const blob = new Blob([store.serializeProject(format)], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${projectFileBase(store.model.meta.project)}.${extension}`;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('ok', `Projekt als ${extension.toUpperCase()} exportiert.`);
  }

  function inferImportFormat(fileName: string, text: string): SourceFormat {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.json')) return 'json';
    if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
    return text.trimStart().startsWith('{') ? 'json' : 'yaml';
  }

  async function importProjectFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (disposed) return;
      const format = inferImportFormat(file.name, text);
      const analysis = store.importProject(text, format);
      if (!analysis.valid) {
        const errors = analysis.issues
          .filter((issue) => issue.severity === 'error')
          .slice(0, 5)
          .map((issue) => `${issue.code}: ${issue.message}`);
        state.projectImportError = `Import von „${file.name}“ abgelehnt – das Arbeitsmodell bleibt unverändert.${
          errors.length > 0 ? `\n${errors.join('\n')}` : ''
        }`;
        paintInspector(true);
        toast('error', `Import abgelehnt: ${errors[0] ?? 'ungültige Projektdatei'}`);
        return;
      }
      state.projectImportError = null;
      state.selection = null;
      state.panel = 'project';
      state.newPortOpen = false;
      state.navMode = 'spaces';
      state.navQuery = '';
      if (navSearch) navSearch.value = '';
      state.tableQuery = '';
      if (tableFilter) tableFilter.value = '';
      paintAfterSelectionChange();
      toast('ok', `Projekt „${store.model.meta.project}“ importiert.`);
    } catch (error) {
      if (disposed) return;
      state.projectImportError = `Datei konnte nicht gelesen werden: ${commandError(error)}`;
      paintInspector(true);
      toast('error', state.projectImportError);
    }
  }

  function exportSchemaFile(): void {
    try {
      const text = store.exportSchema();
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `schema-${projectFileBase(store.model.meta.project)}.json`;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      state.schemaImportError = null;
      toast('ok', 'Schema exportiert.');
    } catch (error) {
      state.schemaImportError = `Schema-Export nicht möglich: ${commandError(error)}`;
      paintInspector(true);
      toast('error', state.schemaImportError);
    }
  }

  async function importSchemaTemplateFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (disposed) return;
      const analysis = store.importSchema(text);
      if (!analysis.valid) {
        const errors = analysis.issues
          .filter((issue) => issue.severity === 'error')
          .slice(0, 6)
          .map((issue) => `${issue.code}: ${issue.message}`);
        state.schemaImportError = `Import von „${file.name}“ abgelehnt – das Projekt bleibt unverändert.${
          errors.length > 0 ? `\n${errors.join('\n')}` : ''
        }`;
        paintInspector(true);
        toast('error', `Schema-Import abgelehnt: ${errors[0] ?? 'ungültige Schema-Datei'}`);
        return;
      }
      state.schemaImportError = null;
      paintAfterSelectionChange();
      toast('ok', `Schema aus „${file.name}“ ergänzt – per Undo widerrufbar.`);
    } catch (error) {
      if (disposed) return;
      state.schemaImportError = `Datei konnte nicht gelesen werden: ${commandError(error)}`;
      paintInspector(true);
      toast('error', state.schemaImportError);
    } finally {
      input.value = '';
    }
  }

  function projectPanelHtml(project: Project): string {
    const meta = project.meta;
    const defs = resolveProjectDefinitions(project);
    const issues = store.modelDraft.issues;
    const errorCount = issues.filter((issue) => issue.severity === 'error').length;
    const errorSummary =
      errorCount === 0
        ? '✓ Das Arbeitsmodell ist gültig und kann exportiert werden.'
        : `✕ ${errorCount} ${errorCount === 1 ? 'Fehler' : 'Fehler'} im Arbeitsmodell – Export erst nach dem Beheben der Befunde möglich.`;
    const importError = state.projectImportError
      ? `<div class="wb-project-error" id="wb-project-import-error" role="alert">${escapeHtml(state.projectImportError)}</div>`
      : '';
    return `<div class="wb-inspector-head">
        <div><span class="wb-eyebrow">Projekt</span><h2>${escapeHtml(meta.project)}</h2></div>
        <button type="button" class="btn btn-small" data-action="close-panel" aria-label="Projektpanel schließen">✕</button>
      </div>
      <div class="wb-project-panel">
        <p class="wb-field-hint">${escapeHtml(errorSummary)}</p>
        <form class="wb-form" data-form="project">
          ${sectionHtml(
            'Projektangaben',
            `<label class="wb-field"><span>Projektname <em>Pflichtfeld</em></span><input type="text" name="project" value="${escapeAttribute(meta.project)}" autocomplete="off" required /><span class="wb-field-hint">Erscheint in der Kopfzeile und als Dateiname beim Export.</span></label>
             <div class="wb-grid-2">
               <label class="wb-field"><span>Version <em>Pflichtfeld</em></span><input type="text" name="version" value="${escapeAttribute(meta.version)}" autocomplete="off" required /></label>
               <label class="wb-field"><span>Stand <em>Datum</em></span><input type="date" name="updated_at" value="${escapeAttribute(meta.updated_at)}" required /></label>
             </div>
             <label class="wb-field"><span>Beschreibung <em>Freitext, optional</em></span><textarea name="description" rows="3">${escapeHtml(meta.description ?? '')}</textarea></label>`,
          )}
          <div class="wb-form-actions">
            <button type="submit" class="btn btn-primary" id="wb-project-save">Projektangaben speichern</button>
          </div>
        </form>
        ${sectionHtml(
          'Gewerke & Knotentypen',
          `<p class="wb-field-hint">${defs.systems.length} Gewerk(e), ${defs.nodeTypes.length} Knotentyp(en) im Projekt definiert. Bezeichnungen, Farben und Strukturrollen bleiben frei anpassbar.</p>
           <div class="wb-project-actions">
             <button type="button" class="btn" data-action="open-definitions" id="wb-project-definitions">Schema verwalten</button>
             ${store.hasExample ? '<button type="button" class="btn" data-action="load-example" id="wb-project-example">Beispieldaten laden</button>' : ''}
           </div>`,
        )}
        ${sectionHtml(
          'Projektdatei',
          `<p class="wb-field-hint">Das aktuelle Arbeitsmodell als kanonische YAML- oder JSON-Datei sichern oder eine bestehende Projektdatei laden. Import und neues Projekt sind per Undo widerrufbar.</p>
           ${importError}
           <div class="wb-project-actions">
             <button type="button" class="btn" data-action="new-project" id="wb-project-new">Neues leeres Projekt</button>
             <button type="button" class="btn" data-action="new-project-with-schema" id="wb-project-new-with-schema">Neues Projekt mit Schema</button>
             <button type="button" class="btn" data-action="import-project" id="wb-project-import">Projekt importieren …</button>
             <input type="file" id="wb-project-file" accept=".yaml,.yml,.json,application/json,application/yaml,text/yaml,text/x-yaml" hidden />
             <button type="button" class="btn" data-action="export-project" data-format="yaml" id="wb-project-export-yaml">Als YAML exportieren</button>
             <button type="button" class="btn" data-action="export-project" data-format="json" id="wb-project-export-json">Als JSON exportieren</button>
           </div>`,
        )}
      </div>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector: Schema-/Definitionsverwaltung (Gewerke & Knotentypen)

  function swatchHtml(current: string): string {
    const normalized = current.trim().toLowerCase();
    return SYSTEM_COLOR_PRESETS.map(
      (preset) =>
        `<button type="button" class="wb-swatch${preset.color.toLowerCase() === normalized ? ' is-active' : ''}" data-action="pick-color" data-color="${preset.color}" title="${escapeAttribute(preset.label)} ${preset.color}" aria-label="Farbe ${escapeAttribute(preset.label)}" style="--swatch:${preset.color}"></button>`,
    ).join('');
  }

  function attributeDefRowHtml(def: NodeAttributeDefinition): string {
    const typeOptions = ATTRIBUTE_TYPES.map(
      (type) =>
        `<option value="${type}"${type === def.type ? ' selected' : ''}>${escapeHtml(ATTRIBUTE_TYPE_LABELS[type])}</option>`,
    ).join('');
    const choicesDisabled = def.type === 'choice' ? '' : ' disabled';
    const choicesPlaceholder = def.type === 'choice' ? 'Auswahl, komma-getrennt' : 'nur bei Typ Auswahl';
    return `<div class="wb-attrdef-row">
      <input type="text" data-attrdef-key value="${escapeAttribute(def.key)}" placeholder="Schlüssel, z. B. voltage_v" pattern="[A-Za-z][A-Za-z0-9_\\-]*" aria-label="Attributschlüssel" autocomplete="off" />
      <input type="text" data-attrdef-label value="${escapeAttribute(def.label)}" placeholder="Bezeichnung" aria-label="Attributbezeichnung" autocomplete="off" />
      <select data-attrdef-type aria-label="Attributtyp">${typeOptions}</select>
      <input type="text" data-attrdef-unit value="${escapeAttribute(def.unit ?? '')}" placeholder="Einheit (optional)" aria-label="Einheit" autocomplete="off" />
      <input type="text" data-attrdef-choices value="${escapeAttribute((def.choices ?? []).join(', '))}" placeholder="${choicesPlaceholder}" aria-label="Auswahlmöglichkeiten" autocomplete="off"${choicesDisabled} />
      <button type="button" class="btn btn-small btn-danger" data-action="remove-attribute-def" title="Attributdefinition entfernen (Knotenwerte bleiben erhalten)">×</button>
    </div>`;
  }

  function attributeDefRowsHtml(defs: readonly NodeAttributeDefinition[] | undefined): string {
    return (defs ?? []).map(attributeDefRowHtml).join('');
  }

  function attributeDefsFromForm(form: HTMLFormElement): NodeAttributeDefinition[] | undefined {
    const rows = [...form.querySelectorAll<HTMLElement>('.wb-attrdef-row')];
    if (rows.length === 0) return undefined;
    return rows.map((row) => {
      const type = (row.querySelector<HTMLSelectElement>('[data-attrdef-type]')?.value ?? 'text') as AttributeType;
      const choicesText = row.querySelector<HTMLInputElement>('[data-attrdef-choices]')?.value ?? '';
      const def: NodeAttributeDefinition = {
        key: row.querySelector<HTMLInputElement>('[data-attrdef-key]')?.value.trim() ?? '',
        label: row.querySelector<HTMLInputElement>('[data-attrdef-label]')?.value.trim() ?? '',
        type,
        ...(row.querySelector<HTMLInputElement>('[data-attrdef-unit]')?.value.trim()
          ? { unit: row.querySelector<HTMLInputElement>('[data-attrdef-unit]')!.value.trim() }
          : {}),
        ...(type === 'choice'
          ? { choices: choicesText.split(',').map((entry) => entry.trim()).filter(Boolean) }
          : {}),
      };
      return def;
    });
  }

  function definitionsPanelHtml(project: Project): string {
    const defs = resolveProjectDefinitions(project);
    const catalogOptions = NODE_TYPE_CATALOG.map(
      (entry) =>
        `<option value="${escapeAttribute(entry.id)}">${escapeHtml(entry.id)} · ${escapeHtml(entry.label)} (${entry.role})</option>`,
    ).join('');
    const classOptions = en81346Table.classes
      .map(
        (entry) =>
          `<option value="${escapeAttribute(entry.letter)}">${escapeHtml(entry.letter)} · ${escapeHtml(entry.label)}</option>`,
      )
      .join('');
    const legacyNote =
      !defs.systemsExplicit || !defs.nodeTypesExplicit
        ? '<p class="wb-field-hint wb-def-legacy-note">Dieses Projekt enthält noch keine ausdrücklichen Definitionen. Die bisherigen Standardsätze bleiben als Rückfall gültig; die erste Änderung hier schreibt sie fest.</p>'
        : '';
    const systemCards = defs.systems
      .map((entry) => {
        const usage = systemUsage(project, entry.id);
        const used = usage.nodes + usage.edges > 0;
        const usageText = used
          ? `Verwendet von ${usage.nodes} Betriebsmitteln${usage.edges > 0 ? ` und ${usage.edges} Kabeln` : ''} – nicht löschbar.`
          : 'Unbenutzt – Löschen möglich.';
        return `<form class="wb-def-card" data-form="system" data-system-id="${escapeAttribute(entry.id)}">
          <div class="wb-def-head">
            <span class="wb-def-id mono">${escapeHtml(entry.id)}</span>
            ${systemPillHtml(project, entry.id)}
            <span class="wb-field-hint">ID unveränderlich</span>
          </div>
          <div class="wb-grid-2">
            <label class="wb-field"><span>Bezeichnung</span><input type="text" name="label" value="${escapeAttribute(entry.label)}" required autocomplete="off" /></label>
            <label class="wb-field"><span>Farbe <em>Hex #RRGGBB</em></span><input type="text" name="color" class="mono" value="${escapeAttribute(entry.color)}" pattern="#[0-9a-fA-F]{6}" maxlength="7" required autocomplete="off" /></label>
          </div>
          <div class="wb-swatches" role="group" aria-label="Farbpalette">${swatchHtml(entry.color)}</div>
          <div class="wb-form-actions">
            <button type="submit" class="btn btn-small btn-primary">Speichern</button>
            <button type="button" class="btn btn-small btn-danger" data-action="delete-system" data-id="${escapeAttribute(entry.id)}"${used ? ` disabled title="${escapeAttribute(usageText)}"` : ''}>Löschen</button>
            <span class="wb-field-hint">${escapeHtml(usageText)}</span>
          </div>
        </form>`;
      })
      .join('');
    const usedSystemIds = new Set(defs.systems.map((entry) => entry.id));
    const defaultColor =
      SYSTEM_COLOR_PRESETS.find((preset) => ![...usedSystemIds].some((id) => defs.systemById.get(id)?.color.toLowerCase() === preset.color.toLowerCase()))?.color ??
      SYSTEM_COLOR_PRESETS[0]!.color;

    const typeCards = defs.nodeTypes
      .map((entry) => {
        const usage = nodeTypeUsage(project, entry.id);
        const roleOptions = `<option value="distribution"${entry.role === 'distribution' ? ' selected' : ''}>Verteilend (distribution)</option><option value="field"${entry.role === 'field' ? ' selected' : ''}>Feldgerät (field)</option>`;
        const currentClass = entry.en81346_class ?? '';
        const classSelect = `<option value="">— keine —</option>${en81346Table.classes
          .map(
            (cls) =>
              `<option value="${escapeAttribute(cls.letter)}"${cls.letter === currentClass ? ' selected' : ''}>${escapeHtml(cls.letter)} · ${escapeHtml(cls.label)}</option>`,
          )
          .join('')}`;
        return `<form class="wb-def-card" data-form="node-type" data-type-id="${escapeAttribute(entry.id)}">
          <div class="wb-def-head">
            <span class="wb-def-id mono">${escapeHtml(entry.id)}</span>
            <span class="badge type-badge">${entry.role === 'distribution' ? 'distribution' : 'field'}</span>
            <span class="wb-field-hint">ID unveränderlich</span>
          </div>
          <div class="wb-grid-2">
            <label class="wb-field"><span>Bezeichnung</span><input type="text" name="label" value="${escapeAttribute(entry.label)}" required autocomplete="off" /></label>
            <label class="wb-field"><span>Strukturrolle</span><select name="role">${roleOptions}</select></label>
          </div>
          <div class="wb-grid-2">
            <label class="wb-field"><span>ID-Präfix <em>optional</em></span><input type="text" name="id_prefix" value="${escapeAttribute(entry.id_prefix ?? '')}" placeholder="z. B. ${escapeAttribute(entry.id)}" autocomplete="off" /></label>
            <label class="wb-field"><span>EN-81346-Klasse <em>optional</em></span><select name="en81346_class">${classSelect}</select></label>
          </div>
          <div class="wb-grid-2">
            <label class="wb-field"><span>Standardsymbol <em>optional, Manifest-ID</em></span><input type="text" name="default_symbol" data-field="default_symbol" list="wb-symbol-options" value="${escapeAttribute(entry.default_symbol ?? '')}" placeholder="z. B. elt.light" autocomplete="off" /></label>
            <div class="wb-def-symbol-preview">${symbolPreviewHtml(entry.default_symbol, '', entry.id)}</div>
          </div>
          <p class="wb-field-hint">Knoten ohne eigenen Symbolwert erben dieses Standardsymbol; ein eigener Wert oder „kein Symbol“ übersteuert es am Knoten.</p>
          <div class="wb-attrdef-editor">
            <div class="wb-sublist-head"><strong>Zusatzattribute <span class="muted">(${(entry.attribute_defs ?? []).length})</span></strong><span class="wb-field-hint">Umfang am Typ – Werte bleiben am Knoten</span></div>
            <div class="wb-attrdef-rows">${attributeDefRowsHtml(entry.attribute_defs)}</div>
            <button type="button" class="btn btn-small" data-action="add-attribute-def">+ Attributdefinition</button>
            <p class="wb-field-hint">Schlüssel, Bezeichnung, Typ und optional Einheit bzw. Auswahlmöglichkeiten. Entfernen löscht keine Knotenwerte.</p>
          </div>
          <p class="wb-field-hint"><code>distribution</code> erlaubt technische Kinder, dient als Ringanker-Präferenz und Leistungsbilanz-Knoten; <code>field</code> ist ein Feldgerät ohne Kinder.</p>
          <div class="wb-form-actions">
            <button type="submit" class="btn btn-small btn-primary">Speichern</button>
            <button type="button" class="btn btn-small btn-danger" data-action="delete-node-type" data-id="${escapeAttribute(entry.id)}"${usage > 0 ? ` disabled title="${usage} Betriebsmittel verwenden diesen Typ"` : ''}>Löschen</button>
            <span class="wb-field-hint">${usage > 0 ? `${usage}× im Projekt verwendet – nicht löschbar.` : 'Unbenutzt – Löschen möglich.'}</span>
          </div>
        </form>`;
      })
      .join('');

    return `<div class="wb-inspector-head">
        <div><span class="wb-eyebrow">Schema</span><h2>Gewerke &amp; Knotentypen</h2></div>
        <button type="button" class="btn btn-small" data-action="close-panel" aria-label="Schema-Verwaltung schließen">✕</button>
      </div>
      <div class="wb-project-panel wb-definitions-panel">
        <p class="wb-field-hint">Gewerke und Knotentypen gehören zum Projekt und bleiben frei benennbar. IDs sind technische Bezeichner (Buchstabe, danach Buchstaben, Ziffern, <code>_</code> oder <code>-</code>) und nach dem Anlegen unveränderlich. Farben werden aus dem Hex-Wert abgeleitet.</p>
        ${legacyNote}
        <section class="wb-def-section">
          <h3 class="wb-def-title">Schema teilen</h3>
          <p class="wb-field-hint">Exportiert nur Gewerke und Knotentypen (inklusive Standardsymbolen und Attributdefinitionen) als JSON-Vorlage. Beim Import werden fehlende IDs ergänzt; abweichende vorhandene IDs lehnen die Datei insgesamt ab.</p>
          ${state.schemaImportError ? `<div class="wb-project-error" id="wb-schema-import-error" role="alert">${escapeHtml(state.schemaImportError)}</div>` : ''}
          <div class="wb-project-actions">
            <button type="button" class="btn btn-small" data-action="export-schema" id="wb-schema-export">Schema exportieren …</button>
            <button type="button" class="btn btn-small" data-action="import-schema" id="wb-schema-import">Schema importieren …</button>
            <button type="button" class="btn btn-small" data-action="new-project-with-schema" id="wb-schema-new-project">Neues Projekt mit diesem Schema</button>
            <input type="file" id="wb-schema-file" accept=".json,application/json" hidden />
          </div>
        </section>
        <section class="wb-def-section">
          <h3 class="wb-def-title">Gewerke <span class="count-badge">${defs.systems.length}</span></h3>
          ${systemCards || '<p class="wb-empty-inline">Noch keine Gewerke definiert.</p>'}
          <form class="wb-def-card wb-def-card--new" data-form="system-new">
            <div class="wb-def-head"><strong>Neues Gewerk</strong></div>
            <div class="wb-grid-2">
              <label class="wb-field"><span>ID <em>technisch, eindeutig</em></span><input type="text" name="id" placeholder="z. B. HLK" pattern="[A-Za-z][A-Za-z0-9_\\-]*" required autocomplete="off" /></label>
              <label class="wb-field"><span>Bezeichnung</span><input type="text" name="label" placeholder="z. B. Heizung / Lüftung / Klima" required autocomplete="off" /></label>
            </div>
            <label class="wb-field"><span>Farbe <em>Hex #RRGGBB</em></span><input type="text" name="color" class="mono" value="${defaultColor}" pattern="#[0-9a-fA-F]{6}" maxlength="7" required autocomplete="off" /></label>
            <div class="wb-swatches" role="group" aria-label="Farbpalette">${swatchHtml(defaultColor)}</div>
            <div class="wb-form-actions"><button type="submit" class="btn btn-small btn-primary" id="wb-add-system">Gewerk anlegen</button></div>
          </form>
        </section>
        <section class="wb-def-section">
          <h3 class="wb-def-title">Knotentypen <span class="count-badge">${defs.nodeTypes.length}</span></h3>
          ${typeCards || '<p class="wb-empty-inline">Noch keine Knotentypen definiert.</p>'}
          <form class="wb-def-card wb-def-card--new" data-form="node-type-new">
            <div class="wb-def-head"><strong>Neuer Knotentyp</strong></div>
            <div class="wb-def-template">
              <label class="wb-field"><span>Startkatalog-Vorlage <em>optional</em></span><select id="wb-type-template"><option value="">— eigene Definition —</option>${catalogOptions}</select></label>
              <button type="button" class="btn btn-small" data-action="apply-type-template">Vorlage übernehmen</button>
            </div>
            <div class="wb-grid-2">
              <label class="wb-field"><span>ID <em>technisch, eindeutig</em></span><input type="text" name="id" placeholder="z. B. VENTIL" pattern="[A-Za-z][A-Za-z0-9_\\-]*" required autocomplete="off" /></label>
              <label class="wb-field"><span>Bezeichnung</span><input type="text" name="label" placeholder="z. B. Stellventil" required autocomplete="off" /></label>
            </div>
            <div class="wb-grid-3">
              <label class="wb-field"><span>Strukturrolle</span><select name="role"><option value="field">Feldgerät (field)</option><option value="distribution">Verteilend (distribution)</option></select></label>
              <label class="wb-field"><span>ID-Präfix <em>optional</em></span><input type="text" name="id_prefix" placeholder="z. B. VEN" autocomplete="off" /></label>
              <label class="wb-field"><span>EN-81346-Klasse <em>optional</em></span><select name="en81346_class"><option value="">— keine —</option>${classOptions}</select></label>
            </div>
            <div class="wb-grid-2">
              <label class="wb-field"><span>Standardsymbol <em>optional, Manifest-ID</em></span><input type="text" name="default_symbol" data-field="default_symbol" list="wb-symbol-options" placeholder="z. B. hlk.valve" autocomplete="off" /></label>
              <div class="wb-def-symbol-preview">${symbolPreviewHtml(undefined, '', undefined)}</div>
            </div>
            <div class="wb-attrdef-editor">
              <div class="wb-sublist-head"><strong>Zusatzattribute</strong><span class="wb-field-hint">optional, leer lassen für freie Attribute</span></div>
              <div class="wb-attrdef-rows"></div>
              <button type="button" class="btn btn-small" data-action="add-attribute-def">+ Attributdefinition</button>
            </div>
            <div class="wb-form-actions"><button type="submit" class="btn btn-small btn-primary" id="wb-add-node-type">Knotentyp anlegen</button></div>
          </form>
        </section>
      </div>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector-Rendering

  function paintInspector(force = false): void {
    if (!inspectorBody) return;
    const project = store.model;
    const key = selectionKey();
    const modelChanged = renderedProject !== project;
    if (!force && renderedSelectionKey === key && renderedPanel === state.panel && renderedNewPort === state.newPortOpen && !modelChanged) {
      return;
    }
    renderedSelectionKey = key;
    renderedPanel = state.panel;
    renderedNewPort = state.newPortOpen;

    if (state.panel === 'project') {
      inspectorBody.innerHTML = projectPanelHtml(project);
      return;
    }
    if (state.panel === 'definitions') {
      inspectorBody.innerHTML = definitionsPanelHtml(project);
      return;
    }
    if (state.panel === 'node-palette') {
      inspectorBody.innerHTML = paletteHtml(project);
      return;
    }
    if (state.panel === 'new-space') {
      const context = suggestedNewSpaceContext(project, state.selection);
      inspectorBody.innerHTML = spaceFormHtml(project, null, context.kind, context.parentId);
      return;
    }
    if (state.panel === 'new-edge') {
      const presetFrom = state.selection?.kind === 'node' ? state.selection.id : undefined;
      inspectorBody.innerHTML = edgeFormHtml(project, null, presetFrom);
      return;
    }
    const sel = state.selection;
    if (!sel) {
      const defs = resolveProjectDefinitions(project);
      const emptyProject = project.spaces.length === 0 && project.nodes.length === 0;
      const missingSchema = defs.systems.length === 0 || defs.nodeTypes.length === 0;
      if (emptyProject) {
        inspectorBody.innerHTML = `<div class="wb-inspector-empty">
          <span class="wb-eyebrow">Inspector</span>
          <h2>Projekt aufbauen</h2>
          <p>${
            missingSchema
              ? 'Das Projekt ist noch leer. Lege zuerst <strong>Gewerke</strong> und <strong>Knotentypen</strong> an (oder lade die Beispieldaten) – danach folgen Gebäude, Geschosse, Räume und Geräte.'
              : 'Das Projekt ist noch leer. Lege zuerst ein <strong>Gebäude</strong> an – danach führen <strong>+ Ort</strong> und „Kind anlegen“ über Geschosse und Räume zu den ersten Geräten.'
          }</p>
          <div class="wb-empty-actions">
            <button type="button" class="btn ${missingSchema ? 'btn-primary' : ''}" data-action="open-definitions" id="wb-empty-definitions">Schema verwalten</button>
            ${store.hasExample ? '<button type="button" class="btn btn-primary" data-action="load-example" id="wb-empty-example">Beispieldaten laden</button>' : ''}
            <button type="button" class="btn ${missingSchema ? '' : 'btn-primary'}" data-action="open-new-space">+ Gebäude anlegen</button>
            <button type="button" class="btn" data-action="open-project">Projektangaben &amp; Import/Export</button>
          </div>
          <ul class="wb-tips">
            <li><strong>Schema:</strong> Gewerke mit frei wählbaren Farben und Knotentypen mit Rolle <code>distribution</code> oder <code>field</code>.</li>
            <li><strong>Orte:</strong> Gebäude → Geschoss → Raum, danach Geräte im Raum.</li>
            <li><strong>Sichern:</strong> Projektdateien (YAML/JSON) liegen unter „Projekt“; alles ist per Undo widerrufbar.</li>
          </ul>
        </div>`;
        return;
      }
      inspectorBody.innerHTML = `<div class="wb-inspector-empty">
        <span class="wb-eyebrow">Inspector</span>
        <h2>Objekt auswählen</h2>
        <p>Wähle links im Orts- oder Technikbaum, in der Tabelle oder im Diagramm ein Objekt aus – oder lege mit <strong>+ Gerät</strong>, <strong>+ Ort</strong> oder <strong>+ Kabel</strong> etwas Neues an.</p>
        <div class="wb-empty-actions">
          <button type="button" class="btn btn-primary" data-action="open-palette">+ Gerät anlegen</button>
          <button type="button" class="btn" data-action="open-new-space">+ Ort anlegen</button>
          <button type="button" class="btn" data-action="open-definitions">Schema verwalten</button>
          <button type="button" class="btn" data-action="open-project">Projekt &amp; Import/Export</button>
        </div>
        <ul class="wb-tips">
          <li><strong>Bezeichner</strong> (ID, Schlüssel-Symbol) strukturieren das Modell.</li>
          <li><strong>Referenzen</strong> (Raum, Elternteil, Von/Nach, Ports) wählst du aus Listen.</li>
          <li><strong>Katalogwerte</strong> (Typ, Gewerk, Rolle, Symbole) kommen aus Schema und Manifest.</li>
          <li><strong>Freitext</strong> (Name, Tag, Attribute, Kabeltyp) bleibt frei pflegbar.</li>
        </ul>
      </div>`;
      return;
    }
    if (sel.kind === 'node') {
      const node = project.nodes.find((entry) => entry.id === sel.id);
      inspectorBody.innerHTML = node ? nodeFormHtml(project, node) : '';
      return;
    }
    if (sel.kind === 'edge') {
      const edge = project.edges.find((entry) => entry.id === sel.id);
      inspectorBody.innerHTML = edge ? edgeFormHtml(project, edge) : '';
      return;
    }
    if (sel.kind === 'space') {
      const space = project.spaces.find((entry) => entry.id === sel.id);
      inspectorBody.innerHTML = space ? spaceFormHtml(project, space) : '';
      return;
    }
    if (sel.kind === 'port') {
      const node = project.nodes.find((entry) => entry.id === sel.nodeId);
      const port = node?.ports?.find((entry) => entry.id === sel.portId);
      inspectorBody.innerHTML = node && port ? portFormHtml(node, port) : '';
    }
  }

  // ---------------------------------------------------------------------------
  // Befunde / Problems-Panel

  function issuePosition(issue: ValidationIssue): string {
    if (issue.line) return `Zeile ${issue.line}${issue.column ? `, Spalte ${issue.column}` : ''}`;
    return issue.path ?? '—';
  }

  function paintProblems(): void {
    const issues = store.draft.issues;
    const counts = countBySeverity(issues);
    const valid = store.draft.valid;
    if (problemsSummary) {
      problemsSummary.textContent =
        issues.length === 0
          ? 'Keine Befunde – das Projekt ist schema- und semantisch gültig.'
          : `${counts.error} Fehler · ${counts.warning} Warnungen · ${counts.info} Hinweise`;
    }
    if (!problemsList) return;
    if (issues.length === 0) {
      problemsList.innerHTML = '<p class="wb-problems-empty">✓ Keine Fehler oder Warnungen.</p>';
      return;
    }
    problemsList.innerHTML = issues
      .map((issue, index) => {
        const target = resolveIssueTarget(issue, store.model);
        const targetLabel = target ? targetKey(target) : '';
        const selectable = target !== null;
        const active = target && targetKey(target) === selectionKey() && renderedSelectionKey !== '';
        void valid;
        return `<button type="button" class="wb-problem-row severity-border-${issue.severity}${active ? ' is-active' : ''}" data-problem-index="${index}" data-problem-target="${escapeAttribute(targetLabel)}"${selectable ? '' : ' title="Kein Objekt zugeordnet – im Quelltext prüfen"'}>
          <span class="badge severity-${issue.severity}">${escapeHtml(severityLabel(issue.severity))}</span>
          <code class="wb-problem-code">${escapeHtml(issue.code)}</code>
          <span class="wb-problem-message">${escapeHtml(issue.message)}</span>
          <span class="wb-problem-pos">${escapeHtml(issuePosition(issue))}</span>
        </button>`;
      })
      .join('');
  }

  function paintSelectionInProblems(): void {
    problemsList?.querySelectorAll<HTMLElement>('[data-problem-target]').forEach((row) => {
      row.classList.toggle('is-active', row.dataset.problemTarget !== '' && row.dataset.problemTarget === selectionKey());
    });
  }

  // ---------------------------------------------------------------------------
  // Datalists (Symbole, Kabeltypen)

  function paintDatalists(): void {
    if (!datalistsEl) return;
    const project = store.model;
    const manifestSymbols = store.manifest?.symbols ?? [];
    const manifestIds = new Set(manifestSymbols.map((entry) => entry.id));
    const extraSymbols = new Set<string>();
    const projectDefs = resolveProjectDefinitions(project);
    for (const entry of projectDefs.nodeTypes) {
      const defaultSymbol = entry.default_symbol?.trim();
      if (defaultSymbol && !manifestIds.has(defaultSymbol)) extraSymbols.add(defaultSymbol);
    }
    for (const node of project.nodes) {
      const symbol = resolveNodeSymbol(node, projectDefs).symbol;
      if (symbol && !manifestIds.has(symbol)) extraSymbols.add(symbol);
      for (const port of node.ports ?? []) {
        if (port.symbol && !manifestIds.has(port.symbol)) extraSymbols.add(port.symbol);
      }
    }
    const symbolOptions = [
      ...manifestSymbols.map((entry) => {
        const status = entry.status === 'missing' ? ' · Datei fehlt' : '';
        return `<option value="${escapeAttribute(entry.id)}" label="${escapeAttribute(`${entry.label} · ${entry.system} · EN 81346 -${entry.en81346_class}${status}`)}"></option>`;
      }),
      ...[...extraSymbols].map(
        (id) => `<option value="${escapeAttribute(id)}" label="${escapeAttribute(`${id} · nicht im Manifest`)}"></option>`,
      ),
    ].join('');
    const cableOptions = suggestCableTypes(project)
      .map((value) => `<option value="${escapeAttribute(value)}"></option>`)
      .join('');
    const nameOptions = suggestNames(project)
      .map((value) => `<option value="${escapeAttribute(value)}"></option>`)
      .join('');
    datalistsEl.innerHTML = `<datalist id="wb-symbol-options">${symbolOptions}</datalist>
      <datalist id="wb-cable-options">${cableOptions}</datalist>
      <datalist id="wb-name-options">${nameOptions}</datalist>`;
  }

  // ---------------------------------------------------------------------------
  // Toolbar / Quelltext-Status / Topbar

  function paintToolbar(): void {
    const undoBtn = $<HTMLButtonElement>('#wb-undo');
    const redoBtn = $<HTMLButtonElement>('#wb-redo');
    if (undoBtn) {
      undoBtn.disabled = !store.canUndo;
      undoBtn.title = store.canUndo ? `Rückgängig: ${store.undoLabel ?? ''}` : 'Nichts zum Rückgängigmachen';
    }
    if (redoBtn) {
      redoBtn.disabled = !store.canRedo;
      redoBtn.title = store.canRedo ? `Wiederholen: ${store.redoLabel ?? ''}` : 'Nichts zum Wiederholen';
    }
    root.querySelectorAll<HTMLButtonElement>('[data-wb-mode]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.wbMode === state.mode);
    });
    const statusEl = $<HTMLElement>('#wb-toolbar-status');
    if (statusEl) {
      const counts = countBySeverity(store.draft.issues);
      const valid = store.draft.valid;
      statusEl.className = `wb-toolbar-status ${valid ? 'is-valid' : 'is-invalid'}`;
      statusEl.textContent = valid
        ? `✓ Gültig${counts.warning + counts.info > 0 ? ` · ${counts.warning} Warnungen, ${counts.info} Hinweise` : ''}`
        : `✕ ${counts.error} Fehler – letztes gültiges Projekt bleibt in Diagramm/Berichten aktiv`;
    }
    const sourceStateEl = sourceState;
    if (sourceStateEl) {
      const valid = store.draft.valid && store.draft.project !== null;
      sourceStateEl.className = `editor-state ${valid ? 'is-valid' : 'is-invalid'}`;
      sourceStateEl.textContent = valid
        ? '✓ Gültig – Quelltext entspricht dem Arbeitsstand.'
        : `✕ Ungültig – letztes gültiges Projekt (${store.analysis.project?.meta.updated_at ?? '—'}) bleibt aktiv.`;
    }
    if (sourceNote) {
      sourceNote.textContent = sourcePending ? 'Änderung wird geprüft …' : 'Live-Update · 300 ms';
    }
    if (sourceErrorbar) {
      const counts = countBySeverity(store.draft.issues);
      const valid = store.draft.valid;
      if (valid && store.draft.issues.length === 0) {
        sourceErrorbar.className = 'editor-errorbar is-valid';
        sourceErrorbar.innerHTML = '<span class="editor-error-summary">✓ Keine Fehler oder Warnungen.</span>';
      } else if (valid) {
        sourceErrorbar.className = 'editor-errorbar is-warning';
        sourceErrorbar.innerHTML = `<span class="editor-error-summary">✓ Gültig · ${counts.warning} ${counts.warning === 1 ? 'Warnung' : 'Warnungen'}, ${counts.info} Hinweise</span>`;
      } else {
        sourceErrorbar.className = 'editor-errorbar is-invalid';
        sourceErrorbar.innerHTML = `<span class="editor-error-summary">✕ ${counts.error} Fehler, ${counts.warning} Warnungen – Änderungen werden erst mit gültigem Stand übernommen.</span>`;
      }
    }
  }

  function paintDraftBanner(): void {
    // Banner im Arbeitsmodus, falls ein ungültiger Quelltext-Entwurf vorliegt.
    let banner = $<HTMLElement>('#wb-draft-banner');
    const show = state.mode === 'work' && store.draft.valid === false && store.hasTextDraft;
    if (!show) {
      banner?.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'wb-draft-banner';
      banner.className = 'wb-draft-banner';
      banner.innerHTML = '<span>⚠ Der Quelltext-Entwurf ist ungültig. Die Workbench zeigt den letzten gültigen Arbeitsstand.</span><button type="button" class="btn btn-small" data-action="open-source">Zum Quelltext</button>';
      workPane?.prepend(banner);
    }
  }

  function paintTopbar(): void {
    updateValidationBadge(badgeEl, store.draft);
    const info = projectInfoOf(store.analysis);
    const nameEl = $<HTMLElement>('.topbar-project-name');
    const metaEl = $<HTMLElement>('.topbar-project-meta');
    if (info && nameEl) nameEl.textContent = info.name;
    if (info && metaEl) metaEl.textContent = `Version ${info.version} · Stand ${info.updatedAt}`;
  }

  function paintMode(): void {
    if (workPane) workPane.hidden = state.mode !== 'work';
    if (sourcePane) sourcePane.hidden = state.mode !== 'source';
    if (state.mode === 'source') {
      editorView.requestMeasure();
    }
  }

  function renderAll(): void {
    paintTopbar();
    paintToolbar();
    paintDatalists();
    paintNav();
    paintTables();
    paintInspector(true);
    paintProblems();
    paintMode();
    paintDraftBanner();
  }

  function paintSourceFormatButtons(): void {
    root.querySelectorAll<HTMLButtonElement>('[data-source-format]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.sourceFormat === currentFormat);
    });
  }

  function syncFromStore(): void {
    if (disposed) return;
    validateSelection(store.model);
    if (!sourcePending) {
      const nextFormat = state.mode === 'source' ? store.format : currentFormat;
      const formatChanged = nextFormat !== currentFormat;
      currentFormat = nextFormat;
      if (editorView.state.doc.toString() !== store.text) replaceDoc(store.text);
      if (formatChanged) updateEditorLanguage();
    }
    paintSourceFormatButtons();
    const restoreBtn = $<HTMLButtonElement>('#btn-editor-restore');
    if (restoreBtn) restoreBtn.disabled = !store.canRestoreOriginal;
    const project = store.model;
    if (renderedProject !== project) {
      renderedProject = project;
      tablesProject = null;
      renderedSelectionKey = '';
    }
    paintTopbar();
    paintToolbar();
    paintDatalists();
    paintNav();
    paintTables();
    paintInspector(true);
    paintProblems();
    paintDraftBanner();
    const diagnostics = diagnosticsForIssues(store.draft.issues, editorView.state);
    editorView.dispatch(setDiagnostics(editorView.state, diagnostics));
  }

  // ---------------------------------------------------------------------------
  // Inspector-Ereignisse: Absenden

  function applyNodeForm(form: HTMLFormElement): void {
    const oldId = form.dataset.nodeId ?? '';
    const id = fieldValue(form, 'id');
    const locationId = fieldValue(form, 'location_id');
    if (!id) {
      toast('error', 'Die Knoten-ID darf nicht leer sein.');
      return;
    }
    if (!locationId) {
      toast('error', 'Bitte einen Raum wählen.');
      return;
    }
    const powerText = fieldValue(form, 'power_w');
    let power: number | undefined;
    if (powerText.length > 0) {
      power = Number(powerText.replace(',', '.'));
      if (!Number.isFinite(power) || power < 0) {
        toast('error', 'Leistung muss eine Zahl ≥ 0 (Watt) sein.');
        return;
      }
    }
    const bmkFunction = fieldValue(form, 'bmk_function');
    const bmkLocation = fieldValue(form, 'bmk_location');
    const bmkProduct = fieldValue(form, 'bmk_product');
    const bmk: Bmk | undefined =
      bmkFunction || bmkLocation || bmkProduct
        ? {
            ...(bmkFunction ? { function: bmkFunction } : {}),
            ...(bmkLocation ? { location: bmkLocation } : {}),
            ...(bmkProduct ? { product: bmkProduct } : {}),
          }
        : undefined;
    const symbolMode = (fieldValue(form, 'symbol_mode') || 'inherit') as 'inherit' | 'custom' | 'none';
    const symbol = symbolMode === 'none' ? null : symbolMode === 'custom' ? fieldValue(form, 'symbol') || undefined : undefined;
    let attrs: Record<string, unknown> | undefined;
    try {
      attrs = attrsFromNodeForm(form);
    } catch (error) {
      toast('error', commandError(error));
      return;
    }
    const patch = {
      id,
      name: fieldValue(form, 'name') || undefined,
      type: fieldValue(form, 'type') as NodeType,
      system: fieldValue(form, 'system') as System,
      symbol,
      tag: fieldValue(form, 'tag') || undefined,
      bmk,
      location_id: locationId,
      parent_id: fieldValue(form, 'parent_id') || undefined,
      power_w: power,
      attrs,
    };
    if (runChange('Gerät speichern', (current) => updateNode(current, oldId, patch))) {
      state.selection = { kind: 'node', id };
      paintAfterSelectionChange();
    }
  }

  function applyEdgeForm(form: HTMLFormElement, project: Project): void {
    const edgeId = form.dataset.edgeId ?? '';
    const existing = edgeId ? project.edges.find((edge) => edge.id === edgeId) : undefined;
    const from = fieldValue(form, 'from');
    const to = fieldValue(form, 'to');
    if (!from || !to) {
      toast('error', 'Bitte Quell- und Zielknoten wählen.');
      return;
    }
    const cableType = fieldValue(form, 'cable_type');
    if (!cableType) {
      toast('error', 'Bitte einen Kabeltyp angeben (Vorschlag wählen oder Freitext).');
      return;
    }
    const lengthText = fieldValue(form, 'length_m');
    const length = Number(lengthText.replace(',', '.'));
    if (!lengthText || !Number.isFinite(length) || length < 0) {
      toast('error', 'Länge muss eine Zahl ≥ 0 (Meter) sein.');
      return;
    }
    const reserveText = fieldValue(form, 'reserve_pct');
    let reserve: number | undefined;
    if (reserveText.length > 0) {
      reserve = Number(reserveText.replace(',', '.'));
      if (!Number.isFinite(reserve) || reserve < 0) {
        toast('error', 'Reserve muss eine Zahl ≥ 0 (%) sein.');
        return;
      }
    }
    const attrs: Record<string, unknown> | undefined = (() => {
      const base: Record<string, unknown> = { ...(existing?.attrs ?? {}) };
      delete base.reserve_pct;
      if (reserve !== undefined) base.reserve_pct = reserve;
      return Object.keys(base).length > 0 ? base : undefined;
    })();
    const id = fieldValue(form, 'id') || edgeId || suggestEdgeId(project);
    const role = (fieldValue(form, 'role') || undefined) as EdgeRole | undefined;
    const draft = {
      id,
      from,
      to,
      from_port: fieldValue(form, 'from_port') || undefined,
      to_port: fieldValue(form, 'to_port') || undefined,
      cable_type: cableType,
      length_m: length,
      role,
      ring_id: fieldValue(form, 'ring_id') || undefined,
      tag: fieldValue(form, 'tag') || undefined,
      attrs,
    };
    const ok = existing
      ? runChange('Kabel speichern', (current) => updateEdge(current, edgeId, draft))
      : runChange('Kabel anlegen', (current) => addEdge(current, draft));
    if (ok) {
      state.panel = null;
      state.selection = { kind: 'edge', id };
      paintAfterSelectionChange();
    }
  }

  function applySpaceForm(form: HTMLFormElement, project: Project): void {
    const oldId = form.dataset.spaceId ?? '';
    const existing = oldId ? project.spaces.find((space) => space.id === oldId) : undefined;
    const id = fieldValue(form, 'id');
    if (!id) {
      toast('error', 'Die Raum-ID darf nicht leer sein.');
      return;
    }
    const kind = fieldValue(form, 'kind') as SpaceKind;
    const name = fieldValue(form, 'name');
    if (!name) {
      toast('error', 'Bitte einen Namen angeben.');
      return;
    }
    const draft = {
      id,
      kind,
      name,
      code: fieldValue(form, 'code') || undefined,
      parent_id: kind === 'building' ? undefined : fieldValue(form, 'parent_id') || undefined,
    };
    const ok = existing
      ? runChange('Ort speichern', (current) => updateSpace(current, oldId, draft))
      : runChange('Ort anlegen', (current) => addSpace(current, draft));
    if (ok) {
      state.panel = null;
      state.selection = { kind: 'space', id };
      paintAfterSelectionChange();
    }
  }

  function applyProjectForm(form: HTMLFormElement): void {
    const projectName = fieldValue(form, 'project');
    const version = fieldValue(form, 'version');
    const updatedAt = fieldValue(form, 'updated_at');
    const description = fieldValue(form, 'description');
    runChange('Projektangaben speichern', (current) =>
      updateProjectMeta(current, {
        project: projectName,
        version,
        updated_at: updatedAt,
        description,
      }),
    );
  }

  function applyPortForm(form: HTMLFormElement, project: Project): void {
    const nodeId = form.dataset.nodeId ?? '';
    const oldPortId = form.dataset.portId ?? '';
    const node = project.nodes.find((entry) => entry.id === nodeId);
    const currentPort = node?.ports?.find((entry) => entry.id === oldPortId);
    if (!currentPort) return;
    const portId = fieldValue(form, 'id');
    if (!portId) {
      toast('error', 'Die Port-ID darf nicht leer sein.');
      return;
    }
    const attrs: Record<string, unknown> = { ...(currentPort.attrs ?? {}) };
    const terminal = fieldValue(form, 'terminal');
    if (terminal) attrs.terminal = terminal;
    else delete attrs.terminal;
    const patch = {
      id: portId,
      direction: fieldValue(form, 'direction') as Port['direction'],
      device_type: fieldValue(form, 'device_type') || currentPort.device_type,
      label: fieldValue(form, 'label') || portId,
      symbol: fieldValue(form, 'symbol') || undefined,
      bmk_product: fieldValue(form, 'bmk_product') || undefined,
      attrs: Object.keys(attrs).length > 0 ? attrs : undefined,
    };
    if (runChange('Port speichern', (current) => updatePort(current, nodeId, oldPortId, patch))) {
      state.selection = { kind: 'port', nodeId, portId };
      paintAfterSelectionChange();
    }
  }

  function applyNewPortForm(container: HTMLElement, project: Project): void {
    const nodeId = container.dataset.nodeId ?? '';
    const node = project.nodes.find((entry) => entry.id === nodeId);
    if (!node) return;
    const value = (name: string): string =>
      container.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)?.value.trim() ?? '';
    const id = value('id') || suggestPortId(node);
    const terminal = value('terminal');
    const draft = {
      id,
      direction: value('direction') as Port['direction'],
      device_type: value('device_type') || 'TERMINAL',
      label: value('label') || id,
      symbol: value('symbol') || undefined,
      attrs: terminal ? { terminal } : undefined,
    };
    if (runChange('Port anlegen', (current) => addPort(current, nodeId, draft))) {
      state.newPortOpen = false;
      state.selection = { kind: 'node', id: nodeId };
      paintAfterSelectionChange();
    }
  }

  function paintAfterSelectionChange(): void {
    // Modell hat sich bereits geändert; Auswahl und Inspector nachziehen.
    validateSelection(store.model);
    renderedSelectionKey = '';
    renderedProject = null;
    paintNav();
    paintTables();
    paintInspector(true);
    paintProblems();
    paintToolbar();
  }

  function applyDefinitionForm(form: HTMLFormElement): void {
    const kind = form.dataset.form;
    if (kind === 'system') {
      const id = form.dataset.systemId ?? '';
      const ok = runChange(`Gewerk ${id} speichern`, (current) =>
        updateSystem(current, id, {
          label: fieldValue(form, 'label'),
          color: fieldValue(form, 'color'),
        }),
      );
      if (!ok) paintInspector(true);
      return;
    }
    if (kind === 'system-new') {
      const ok = runChange('Gewerk anlegen', (current) =>
        addSystem(current, {
          id: fieldValue(form, 'id'),
          label: fieldValue(form, 'label'),
          color: fieldValue(form, 'color'),
        }),
      );
      void ok;
      return;
    }
    if (kind === 'node-type') {
      const id = form.dataset.typeId ?? '';
      const ok = runChange(`Knotentyp ${id} speichern`, (current) =>
        updateNodeType(current, id, {
          label: fieldValue(form, 'label'),
          role: fieldValue(form, 'role') as 'distribution' | 'field',
          id_prefix: fieldValue(form, 'id_prefix'),
          en81346_class: fieldValue(form, 'en81346_class'),
          default_symbol: fieldValue(form, 'default_symbol'),
          attribute_defs: attributeDefsFromForm(form),
        }),
      );
      if (!ok) paintInspector(true);
      return;
    }
    if (kind === 'node-type-new') {
      runChange('Knotentyp anlegen', (current) =>
        addNodeType(current, {
          id: fieldValue(form, 'id'),
          label: fieldValue(form, 'label'),
          role: fieldValue(form, 'role'),
          id_prefix: fieldValue(form, 'id_prefix'),
          en81346_class: fieldValue(form, 'en81346_class'),
          default_symbol: fieldValue(form, 'default_symbol'),
          attribute_defs: attributeDefsFromForm(form),
        }),
      );
    }
  }

  inspectorBody?.addEventListener('submit', (event) => {
    if (!inspectorBody) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    const kind = form.dataset.form;
    const project = store.model;
    if (kind === 'node') applyNodeForm(form);
    else if (kind === 'edge') applyEdgeForm(form, project);
    else if (kind === 'space') applySpaceForm(form, project);
    else if (kind === 'port') applyPortForm(form, project);
    else if (kind === 'project') applyProjectForm(form);
    else if (kind === 'system' || kind === 'system-new' || kind === 'node-type' || kind === 'node-type-new') {
      applyDefinitionForm(form);
    }
  });

  // ---------------------------------------------------------------------------
  // Inspector-Ereignisse: Klicks

  function loadExampleProject(): void {
    if (!store.hasExample) return;
    flushSourcePending();
    const result = store.loadExample();
    if (!result.valid) {
      const first = result.issues.find((issue) => issue.severity === 'error');
      toast('error', first ? `Beispieldaten konnten nicht geladen werden: ${first.message}` : 'Beispieldaten konnten nicht geladen werden.');
      return;
    }
    state.selection = null;
    state.panel = null;
    state.newPortOpen = false;
    state.projectImportError = null;
    state.navMode = 'spaces';
    renderedSelectionKey = '';
    renderedProject = null;
    paintAfterSelectionChange();
    const defs = resolveProjectDefinitions(store.model);
    const firstSystem = defs.systems.find((entry) => store.model.nodes.some((node) => node.system === entry.id))?.id ?? defs.systems[0]?.id;
    if (firstSystem) state.paletteSystem = firstSystem;
    toast('ok', 'Beispieldaten geladen – per Undo widerrufbar.');
  }

  function openPalettePanel(): void {
    const selection = state.selection;
    if (selection?.kind === 'node') {
      const selected = store.model.nodes.find((node) => node.id === selection.id);
      if (selected) state.paletteSystem = selected.system;
    }
    state.panel = 'node-palette';
    state.newPortOpen = false;
    state.projectImportError = null;
    paintInspector(true);
  }

  function alignPaletteToSystem(system: System): void {
    const defs = resolveProjectDefinitions(store.model);
    state.paletteSystem = defs.systemById.has(system) ? system : (defs.systems[0]?.id ?? '');
    const systemEl = $<HTMLSelectElement>('#wb-palette-system');
    if (systemEl) systemEl.value = state.paletteSystem;
    const parentEl = $<HTMLSelectElement>('#wb-palette-parent');
    if (!parentEl) return;
    const project = store.model;
    const current = project.nodes.find((node) => node.id === parentEl.value);
    const keep = current && current.system === state.paletteSystem ? current.id : undefined;
    parentEl.innerHTML = nodeSelectHtml(project, keep, {
      system: state.paletteSystem || undefined,
      includeEmpty: '— keiner (Wurzel im Gewerk) —',
      distributionOnly: true,
    });
  }

  function symbolOverrideForNewNode(type: NodeType, symbol: string | undefined): string | undefined {
    if (!symbol) return undefined;
    const defs = resolveProjectDefinitions(store.model);
    const fallback = defs.nodeTypeById.get(type)?.default_symbol?.trim() ?? '';
    return symbol.trim() === fallback ? undefined : symbol;
  }

  function pickDevice(type: NodeType, system: System, symbol: string | undefined, name: string | undefined): void {
    const project = store.model;
    const defs = resolveProjectDefinitions(project);
    if (!defs.systemById.has(system)) {
      toast('error', 'Bitte zuerst ein Gewerk in der Schema-Verwaltung anlegen.');
      return;
    }
    if (!defs.nodeTypeById.has(type)) {
      toast('error', 'Bitte zuerst einen Knotentyp in der Schema-Verwaltung anlegen.');
      return;
    }
    symbol = symbolOverrideForNewNode(type, symbol);
    alignPaletteToSystem(system);
    const roomEl = $<HTMLSelectElement>('#wb-palette-room');
    const parentEl = $<HTMLSelectElement>('#wb-palette-parent');
    const locationId = roomEl?.value ?? '';
    if (!locationId) {
      toast('error', 'Bitte zuerst einen Raum für das neue Gerät wählen (ggf. unter „+ Ort“ anlegen).');
      return;
    }
    const candidateParent = project.nodes.find((node) => node.id === parentEl?.value);
    const parentId = candidateParent && candidateParent.system === system ? candidateParent.id : undefined;
    const id = suggestNodeId(project, type);
    const ok = runChange('Gerät anlegen', (current) =>
      addNode(current, {
        id,
        type,
        system,
        location_id: locationId,
        parent_id: parentId,
        symbol,
        name,
      }),
    );
    if (ok) {
      state.panel = null;
      state.selection = { kind: 'node', id };
      paintAfterSelectionChange();
      const nameInput = inspectorBody?.querySelector<HTMLInputElement>('[data-field="name"]');
      if (nameInput) {
        nameInput.focus();
        nameInput.select();
      }
    }
  }

  inspectorBody?.addEventListener('click', (event) => {
    if (!inspectorBody) return;
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const project = store.model;
    const sel = state.selection;

    if (action === 'close-panel') {
      state.panel = null;
      state.projectImportError = null;
      paintInspector(true);
      return;
    }
    if (action === 'open-palette') {
      openPalettePanel();
      return;
    }
    if (action === 'open-project') {
      state.panel = 'project';
      state.newPortOpen = false;
      state.projectImportError = null;
      paintInspector(true);
      return;
    }
    if (action === 'open-definitions') {
      if (state.mode !== 'work') setMode('work');
      state.panel = 'definitions';
      state.newPortOpen = false;
      state.projectImportError = null;
      paintInspector(true);
      return;
    }
    if (action === 'load-example') {
      loadExampleProject();
      return;
    }
    if (action === 'pick-color') {
      const form = target.closest<HTMLFormElement>('form');
      const input = form?.querySelector<HTMLInputElement>('input[name="color"]');
      const color = target.dataset.color;
      if (input && color) {
        input.value = color;
        form?.querySelectorAll<HTMLElement>('.wb-swatch').forEach((swatch) => {
          swatch.classList.toggle('is-active', swatch.dataset.color?.toLowerCase() === color.toLowerCase());
        });
      }
      return;
    }
    if (action === 'apply-type-template') {
      const form = target.closest<HTMLFormElement>('form[data-form="node-type-new"]');
      const select = inspectorBody.querySelector<HTMLSelectElement>('#wb-type-template');
      const entry = NODE_TYPE_CATALOG.find((candidate) => candidate.id === select?.value);
      if (!form || !entry) {
        toast('error', 'Bitte zuerst eine Vorlage aus dem Startkatalog wählen.');
        return;
      }
      const setField = (name: string, value: string): void => {
        const field = form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
        if (field) field.value = value;
      };
      setField('id', entry.id);
      setField('label', entry.label);
      setField('role', entry.role);
      setField('id_prefix', entry.id_prefix ?? '');
      setField('en81346_class', entry.en81346_class ?? '');
      setField('default_symbol', entry.default_symbol ?? '');
      const attrRows = form.querySelector<HTMLElement>('.wb-attrdef-rows');
      if (attrRows) attrRows.innerHTML = attributeDefRowsHtml(entry.attribute_defs);
      const preview = form.querySelector<HTMLElement>('.wb-def-symbol-preview');
      if (preview) preview.innerHTML = symbolPreviewHtml(entry.default_symbol, '', entry.id);
      return;
    }
    if (action === 'delete-system') {
      const id = target.dataset.id ?? '';
      runChange(`Gewerk ${id} löschen`, (current) => removeSystem(current, id));
      return;
    }
    if (action === 'delete-node-type') {
      const id = target.dataset.id ?? '';
      runChange(`Knotentyp ${id} löschen`, (current) => removeNodeType(current, id));
      return;
    }
    if (action === 'add-attribute-def') {
      const form = target.closest<HTMLFormElement>('form');
      const rows = form?.querySelector<HTMLElement>('.wb-attrdef-rows');
      if (rows) {
        rows.insertAdjacentHTML(
          'beforeend',
          attributeDefRowHtml({ key: '', label: '', type: 'text' }),
        );
        rows.lastElementChild?.querySelector<HTMLInputElement>('[data-attrdef-key]')?.focus();
      }
      return;
    }
    if (action === 'remove-attribute-def') {
      target.closest<HTMLElement>('.wb-attrdef-row')?.remove();
      return;
    }
    if (action === 'export-schema') {
      exportSchemaFile();
      return;
    }
    if (action === 'import-schema') {
      $<HTMLInputElement>('#wb-schema-file')?.click();
      return;
    }
    if (action === 'new-project' || action === 'new-project-with-schema') {
      const withSchema = action === 'new-project-with-schema';
      store.newProject({}, { withSchema });
      state.projectImportError = null;
      state.schemaImportError = null;
      state.selection = null;
      state.panel = null;
      state.newPortOpen = false;
      state.navMode = 'spaces';
      state.navQuery = '';
      if (navSearch) navSearch.value = '';
      state.tableQuery = '';
      if (tableFilter) tableFilter.value = '';
      paintAfterSelectionChange();
      toast(
        'ok',
        withSchema
          ? 'Neues Projekt mit Schema angelegt – per Undo widerrufbar.'
          : 'Neues leeres Projekt angelegt – per Undo widerrufbar.',
      );
      return;
    }
    if (action === 'import-project') {
      $<HTMLInputElement>('#wb-project-file')?.click();
      return;
    }
    if (action === 'export-project') {
      const format: SourceFormat = target.dataset.format === 'json' ? 'json' : 'yaml';
      exportProjectFile(format);
      return;
    }
    if (action === 'open-new-space') {
      state.panel = 'new-space';
      state.newPortOpen = false;
      state.projectImportError = null;
      paintInspector(true);
      return;
    }
    if (action === 'open-new-edge') {
      state.panel = 'new-edge';
      state.newPortOpen = false;
      paintInspector(true);
      return;
    }
    if (action === 'select-node') {
      selectTarget({ kind: 'node', id: target.dataset.id ?? '' });
      return;
    }
    if (action === 'select-edge') {
      selectTarget({ kind: 'edge', id: target.dataset.id ?? '' });
      return;
    }
    if (action === 'select-space') {
      selectTarget({ kind: 'space', id: target.dataset.id ?? '' });
      return;
    }
    if (action === 'select-port') {
      selectTarget({ kind: 'port', nodeId: target.dataset.nodeId ?? '', portId: target.dataset.portId ?? '' });
      return;
    }
    if (action === 'toggle-new-port') {
      state.newPortOpen = !state.newPortOpen;
      paintInspector(true);
      return;
    }
    if (action === 'cancel-new-port') {
      state.newPortOpen = false;
      paintInspector(true);
      return;
    }
    if (action === 'submit-new-port') {
      const mini = target.closest<HTMLElement>('[data-mini-form="new-port"]');
      if (mini) applyNewPortForm(mini, project);
      return;
    }
    if (action === 'add-attr-row') {
      const rows = inspectorBody.querySelector<HTMLElement>('#wb-attr-rows');
      if (rows) {
        const index = rows.querySelectorAll('[data-attr-key]').length;
        const div = document.createElement('div');
        div.className = 'wb-attr-row';
        div.innerHTML = `<input type="text" data-attr-key="${index}" placeholder="Schlüssel" aria-label="Attribut-Schlüssel" /><input type="text" data-attr-value="${index}" placeholder="Freitext / Wert" aria-label="Attribut-Wert" />`;
        rows.appendChild(div);
        div.querySelector<HTMLInputElement>('input')?.focus();
        rows.scrollTop = rows.scrollHeight;
      }
      return;
    }
    if (action === 'new-edge-from-node') {
      const fromId = target.dataset.id ?? '';
      state.selection = { kind: 'node', id: fromId };
      state.panel = 'new-edge';
      paintNav();
      paintTables();
      paintInspector(true);
      return;
    }
    if (action === 'delete-node' && sel?.kind === 'node') {
      const node = project.nodes.find((entry) => entry.id === sel.id);
      if (!node) return;
      if (runChange(`Gerät ${node.id} löschen`, (current) => removeNode(current, node.id))) {
        state.selection = null;
        renderAll();
      }
      return;
    }
    if (action === 'delete-edge' && sel?.kind === 'edge') {
      if (runChange(`Kabel ${sel.id} löschen`, (current) => removeEdge(current, sel.id))) {
        state.selection = null;
        renderAll();
      }
      return;
    }
    if (action === 'delete-port' && sel?.kind === 'port') {
      if (runChange(`Port ${sel.portId} löschen`, (current) => removePort(current, sel.nodeId, sel.portId))) {
        state.selection = { kind: 'node', id: sel.nodeId };
        renderAll();
      }
      return;
    }
    if (action === 'delete-space' && sel?.kind === 'space') {
      const space = project.spaces.find((entry) => entry.id === sel.id);
      if (!space) return;
      if (runChange(`Ort ${space.id} löschen`, (current) => removeSpaceCascade(current, space.id))) {
        state.selection = null;
        renderAll();
      }
      return;
    }
    if (action === 'remember-space-parent' && sel?.kind === 'space') {
      const space = project.spaces.find((entry) => entry.id === sel.id);
      if (!space) return;
      const childKind: SpaceKind | null = space.kind === 'building' ? 'floor' : space.kind === 'floor' ? 'room' : null;
      if (!childKind) {
        toast('error', 'Unter einem Raum können keine weiteren Orte angelegt werden.');
        return;
      }
      state.panel = 'new-space';
      paintInspector(true);
      const kindEl = inspectorBody.querySelector<HTMLSelectElement>('#wb-space-kind');
      const parentEl = inspectorBody.querySelector<HTMLSelectElement>('#wb-space-parent');
      if (kindEl) kindEl.value = childKind;
      if (parentEl) parentEl.value = space.id;
      // Formular mit passender Art/Vorbelegung neu aufbauen.
      inspectorBody.innerHTML = spaceFormHtml(project, null, childKind, space.id);
      return;
    }
    if (action === 'duplicate-node' && sel?.kind === 'node') {
      const node = project.nodes.find((entry) => entry.id === sel.id);
      if (!node) return;
      const id = suggestNodeId(project, node.type);
      const ok = runChange('Gerät duplizieren', (current) =>
        addNode(current, {
          id,
          type: node.type,
          system: node.system,
          location_id: node.location_id,
          name: node.name ? `${node.name} (Kopie)` : undefined,
          symbol: node.symbol,
          parent_id: node.parent_id,
          tag: undefined,
          bmk: undefined,
          power_w: node.power_w,
          attrs: node.attrs ? structuredClone(node.attrs) : undefined,
          ports: node.ports ? structuredClone(node.ports) : undefined,
        }),
      );
      if (ok) {
        state.selection = { kind: 'node', id };
        paintAfterSelectionChange();
      }
      return;
    }
    if (action === 'remember-template' && sel?.kind === 'node') {
      const node = project.nodes.find((entry) => entry.id === sel.id);
      if (!node) return;
      const template: SessionTemplate = {
        label: `${node.type} · ${node.system}${resolveNodeSymbol(node, resolveProjectDefinitions(project)).symbol ? ` · ${resolveNodeSymbol(node, resolveProjectDefinitions(project)).symbol}` : ''}`,
        type: node.type,
        system: node.system,
        symbol: node.symbol,
        power_w: node.power_w,
        attrs: node.attrs ? structuredClone(node.attrs) : undefined,
        ports: node.ports ? structuredClone(node.ports) : undefined,
      };
      const duplicate = state.myTemplates.some(
        (entry) => entry.label === template.label && entry.symbol === template.symbol,
      );
      if (!duplicate) state.myTemplates.push(template);
      toast('ok', `Vorlage „${template.label}“ für diese Sitzung gemerkt.`);
      return;
    }
    if (action === 'pick-suggestion') {
      pickDevice(
        target.dataset.type as NodeType,
        target.dataset.system as System,
        target.dataset.symbol || undefined,
        undefined,
      );
      return;
    }
    if (action === 'pick-type') {
      const type = target.dataset.type as NodeType;
      const defs = resolveProjectDefinitions(project);
      const system: System = defs.systemById.has(state.paletteSystem)
        ? state.paletteSystem
        : (defs.systems[0]?.id ?? '');
      const symbol =
        deriveDeviceSuggestions(project).find((entry) => entry.type === type && entry.system === system)?.symbol ??
        mostCommonSymbolForType(project, type);
      pickDevice(type, system, symbol, undefined);
      return;
    }
    if (action === 'pick-template') {
      const index = Number(target.dataset.index);
      const template = state.myTemplates[index];
      if (!template) return;
      alignPaletteToSystem(template.system);
      const roomEl = $<HTMLSelectElement>('#wb-palette-room');
      const parentEl = $<HTMLSelectElement>('#wb-palette-parent');
      const locationId = roomEl?.value ?? '';
      if (!locationId) {
        toast('error', 'Bitte zuerst einen Raum wählen.');
        return;
      }
      const candidateParent = project.nodes.find((node) => node.id === parentEl?.value);
      const parentId = candidateParent && candidateParent.system === template.system ? candidateParent.id : undefined;
      const id = suggestNodeId(project, template.type);
      const ok = runChange('Gerät aus Vorlage anlegen', (current) =>
        addNode(current, {
          id,
          type: template.type,
          system: template.system,
          location_id: locationId,
          parent_id: parentId,
          symbol: template.symbol,
          power_w: template.power_w,
          attrs: template.attrs ? structuredClone(template.attrs) : undefined,
          ports: template.ports ? structuredClone(template.ports) : undefined,
        }),
      );
      if (ok) {
        state.panel = null;
        state.selection = { kind: 'node', id };
        paintAfterSelectionChange();
      }
      return;
    }
    if (action === 'new-node-in-space') {
      const roomId = target.dataset.room ?? '';
      state.selection = { kind: 'space', id: roomId };
      state.panel = 'node-palette';
      paintInspector(true);
      return;
    }
  });

  inspectorBody?.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.name !== 'symbol') return;
    refreshSymbolPreview(target);
  });

  function refreshSymbolPreview(field: HTMLElement): void {
    const form = field.closest<HTMLFormElement>('form');
    const slot = form?.querySelector<HTMLElement>('#wb-symbol-preview-slot');
    if (!form || !slot) return;
    if (form.dataset.form === 'node') {
      const defs = resolveProjectDefinitions(store.model);
      const system =
        (form.querySelector<HTMLSelectElement>('select[name="system"]')?.value as System | undefined) ??
        defs.systems[0]?.id ??
        '';
      const type = form.querySelector<HTMLSelectElement>('select[name="type"]')?.value as NodeType | undefined;
      slot.innerHTML = symbolPreviewHtml(symbolIdForNodeForm(form), system, type);
    } else if (form.dataset.form === 'port') {
      const symbolId =
        form.querySelector<HTMLInputElement>('input[name="symbol"]')?.value.trim() || undefined;
      const nodeId = form.dataset.nodeId ?? '';
      const node = store.model.nodes.find((entry) => entry.id === nodeId);
      if (node) slot.innerHTML = symbolPreviewHtml(symbolId, node.system);
    }
  }

  inspectorBody?.addEventListener('input', (event) => {
    if (!inspectorBody) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.name === 'default_symbol') {
      const form = target.closest<HTMLFormElement>('form');
      const preview = form?.querySelector<HTMLElement>('.wb-def-symbol-preview');
      if (form && preview) {
        preview.innerHTML = symbolPreviewHtml(
          target.value.trim() || undefined,
          '',
          form.dataset.typeId || undefined,
        );
      }
    }
  });

  inspectorBody?.addEventListener('change', (event) => {
    if (!inspectorBody) return;
    const target = event.target;
    if (target instanceof HTMLInputElement && target.id === 'wb-project-file') {
      void importProjectFile(target);
      return;
    }
    if (target instanceof HTMLInputElement && target.id === 'wb-schema-file') {
      void importSchemaTemplateFile(target);
      return;
    }
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.id === 'wb-node-symbol-mode') {
      const form = target.closest<HTMLFormElement>('form[data-form="node"]');
      if (form) {
        const custom = target.value === 'custom';
        const override = form.querySelector<HTMLElement>('#wb-node-symbol-override');
        const input = form.querySelector<HTMLInputElement>('input[name="symbol"]');
        if (override) override.hidden = !custom;
        if (input) input.disabled = !custom;
        refreshSymbolPreview(target);
      }
      return;
    }
    if (target.id === 'wb-palette-system') {
      alignPaletteToSystem(target.value as System);
      return;
    }
    if (target.matches('[data-attrdef-type]')) {
      const row = target.closest<HTMLElement>('.wb-attrdef-row');
      const choices = row?.querySelector<HTMLInputElement>('[data-attrdef-choices]');
      if (choices) {
        choices.disabled = target.value !== 'choice';
        choices.placeholder = target.value === 'choice' ? 'Auswahl, komma-getrennt' : 'nur bei Typ Auswahl';
      }
      return;
    }
    if (target.name === 'type' || target.name === 'system') {
      const form = target.closest<HTMLFormElement>('form[data-form="node"]');
      if (form) {
        if (target.name === 'type') {
          const nextType = target.value as NodeType;
          const rawAttrs = rawAttrsFromNodeForm(form, nextType);
          const attrsContainer = form.querySelector<HTMLElement>('#wb-node-attrs');
          if (attrsContainer) {
            attrsContainer.outerHTML = nodeAttrsSectionHtml(store.model, rawAttrs, nextType);
          }
          const inheritOption = form.querySelector<HTMLOptionElement>('#wb-node-symbol-mode option[value="inherit"]');
          if (inheritOption) {
            const defaultSymbol = resolveProjectDefinitions(store.model).nodeTypeById.get(nextType)?.default_symbol?.trim() ?? '';
            inheritOption.textContent = defaultSymbol
              ? `Typ-Standard (${defaultSymbol})`
              : 'Typ-Standard (kein Standardsymbol)';
          }
        }
        refreshSymbolPreview(target);
      }
      return;
    }
    if (target.id === 'wb-space-kind') {
      const form = target.closest<HTMLFormElement>('form[data-form="space"]');
      const parentSelect = inspectorBody.querySelector<HTMLSelectElement>('#wb-space-parent');
      if (!parentSelect) return;
      const excludeId = form?.dataset.spaceId || undefined;
      const kind = target.value as SpaceKind;
      const parentId = defaultParentSpaceId(store.model, kind, excludeId);
      parentSelect.innerHTML = spaceOptionsForParent(store.model, kind, parentId, excludeId);
      return;
    }
    if (target.name !== 'from' && target.name !== 'to') return;
    const form = target.closest<HTMLFormElement>('form[data-form="edge"]');
    if (!form) return;
    const project = store.model;
    const fromId = form.querySelector<HTMLSelectElement>('select[name="from"]')?.value ?? '';
    const toId = form.querySelector<HTMLSelectElement>('select[name="to"]')?.value ?? '';
    const fromNode = project.nodes.find((node) => node.id === fromId);
    const toNode = project.nodes.find((node) => node.id === toId);
    const fromPort = form.querySelector<HTMLSelectElement>('select[name="from_port"]');
    const toPort = form.querySelector<HTMLSelectElement>('select[name="to_port"]');
    if (fromPort && target.name === 'from') fromPort.innerHTML = portSelectHtml(fromNode, undefined);
    if (toPort && target.name === 'to') toPort.innerHTML = portSelectHtml(toNode, undefined);
    const role = form.querySelector<HTMLSelectElement>('select[name="role"]');
    const isInterface = Boolean(fromNode && toNode && fromNode.system !== toNode.system);
    if (role && fromNode && toNode) {
      if (isInterface && role.value === 'power') role.value = 'supply';
      else if (!isInterface && role.value === 'supply') role.value = 'power';
    }
    const hint = form.querySelector<HTMLElement>('#wb-edge-hint');
    if (hint) {
      const fromLabel = fromNode ? `${fromNode.id} · ${fromNode.system}` : '— wählen —';
      hint.innerHTML = `Das Gewerk der Kante wird vom Quellknoten übernommen (<strong>${escapeHtml(fromLabel)}</strong>).${isInterface ? ' Gewerkswechsel → Rolle <code>supply</code> (Schnittstelle).' : ''}`;
    }
  });

  // ---------------------------------------------------------------------------
  // Navigator-, Tabellen- und Toolbar-Ereignisse

  navBody.addEventListener('click', (event) => {
    const el = event.target as Element | null;
    const toggle = el?.closest<HTMLElement>('[data-toggle]');
    if (toggle?.dataset.toggle) {
      const key = toggle.dataset.toggle;
      if (state.collapsed.has(key)) state.collapsed.delete(key);
      else state.collapsed.add(key);
      paintNav();
      return;
    }
    const spaceBtn = el?.closest<HTMLElement>('[data-select-space]');
    if (spaceBtn?.dataset.selectSpace) {
      selectTarget({ kind: 'space', id: spaceBtn.dataset.selectSpace });
      return;
    }
    const nodeBtn = el?.closest<HTMLElement>('[data-select-node]');
    if (nodeBtn?.dataset.selectNode) {
      selectTarget({ kind: 'node', id: nodeBtn.dataset.selectNode });
    }
  });

  root.querySelectorAll<HTMLButtonElement>('[data-nav-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      state.navMode = button.dataset.navMode === 'technique' ? 'technique' : 'spaces';
      paintNav();
    });
  });

  navSearch?.addEventListener('input', () => {
    state.navQuery = navSearch.value;
    paintNav();
  });

  tableTabs?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-table-tab]');
    const next = target?.dataset.tableTab as TableId | undefined;
    if (!next || !TABLE_ORDER.includes(next) || next === state.table) return;
    state.table = next;
    state.tableQuery = '';
    paintTables();
  });

  tableFilter?.addEventListener('input', () => {
    state.tableQuery = tableFilter.value;
    paintTableBody();
  });

  tableHead?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-sort-key]');
    const key = target?.dataset.sortKey;
    if (!key) return;
    const current = state.sort[state.table] ?? null;
    state.sort[state.table] =
      current && current.key === key ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' };
    paintTableBody();
  });

  const selectRow = (row: HTMLElement): void => {
    const kind = row.dataset.rowKind as TableId | undefined;
    const id = row.dataset.rowId;
    if (!kind || !id) return;
    const selection = parseRowSelection(kind, id);
    if (selection) selectTarget(selection);
  };

  tableBody?.addEventListener('click', (event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>('[data-row-kind]');
    if (row) selectRow(row);
  });

  tableBody?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = (event.target as Element | null)?.closest<HTMLElement>('[data-row-kind]');
    if (!row) return;
    event.preventDefault();
    selectRow(row);
  });

  toolbarEl?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-action], [data-wb-mode]');
    if (!target) return;
    if (target.dataset.wbMode) {
      setMode(target.dataset.wbMode === 'source' ? 'source' : 'work');
      return;
    }
    const action = target.dataset.action;
    if (action === 'open-palette') {
      if (state.mode !== 'work') setMode('work');
      openPalettePanel();
    } else if (action === 'open-new-space') {
      state.panel = 'new-space';
      state.newPortOpen = false;
      state.projectImportError = null;
      if (state.mode !== 'work') setMode('work');
      paintInspector(true);
    } else if (action === 'open-new-edge') {
      state.panel = 'new-edge';
      state.newPortOpen = false;
      state.projectImportError = null;
      if (state.mode !== 'work') setMode('work');
      paintInspector(true);
    } else if (action === 'open-project') {
      state.panel = 'project';
      state.newPortOpen = false;
      state.projectImportError = null;
      if (state.mode !== 'work') setMode('work');
      paintInspector(true);
    } else if (action === 'open-definitions') {
      state.panel = 'definitions';
      state.newPortOpen = false;
      state.projectImportError = null;
      if (state.mode !== 'work') setMode('work');
      paintInspector(true);
    } else if (action === 'load-example') {
      loadExampleProject();
    } else if (action === 'undo') {
      if (state.mode === 'source') flushSourcePending();
      state.panel = null;
      state.newPortOpen = false;
      store.undo();
    } else if (action === 'redo') {
      if (state.mode === 'source') flushSourcePending();
      state.panel = null;
      state.newPortOpen = false;
      store.redo();
    }
  });

  // Befunde: Klick wählt Objekt + Feld; ohne Objektbezug in den Quelltext.
  problemsList.addEventListener('click', (event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>('[data-problem-index]');
    if (!row) return;
    const index = Number(row.dataset.problemIndex);
    const issue = store.draft.issues[index];
    if (!issue) return;
    const target = resolveIssueTarget(issue, store.model);
    if (target) {
      if (state.mode !== 'work') setMode('work');
      selectTarget(target, target.field);
    } else if (state.mode !== 'source') {
      setMode('source');
    }
  });

  sourcePane?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-source-format]');
    if (!target) return;
    const next = target.dataset.sourceFormat as SourceFormat | undefined;
    if (!next || next === currentFormat) return;
    flushSourcePending();
    store.convertFormat(next);
    currentFormat = store.format;
    replaceDoc(store.text);
    updateEditorLanguage();
  });

  $<HTMLButtonElement>('#btn-editor-restore')?.addEventListener('click', () => {
    if (sourceTimer !== null) {
      clearTimeout(sourceTimer);
      sourceTimer = null;
    }
    sourcePending = false;
    store.restoreOriginal();
    currentFormat = store.format;
    replaceDoc(store.text);
    updateEditorLanguage();
  });

  $<HTMLButtonElement>('#wb-open-source-issues')?.addEventListener('click', () => setMode('source'));

  workPane?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-action="open-source"]');
    if (target) setMode('source');
  });

  function setMode(next: WorkMode): void {
    if (next === state.mode) return;
    if (next === 'work') {
      flushSourcePending();
    } else {
      // Beim Wechsel in den Quelltext den aktuellen Stand zeigen.
      if (!sourcePending) {
        currentFormat = store.format;
        if (editorView.state.doc.toString() !== store.text) replaceDoc(store.text);
        updateEditorLanguage();
        paintSourceFormatButtons();
      }
    }
    state.mode = next;
    paintMode();
    paintToolbar();
    paintDraftBanner();
    const diagnostics = diagnosticsForIssues(store.draft.issues, editorView.state);
    editorView.dispatch(setDiagnostics(editorView.state, diagnostics));
    if (next === 'source') editorView.focus();
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (state.mode !== 'work') return;
    const modifier = event.metaKey || event.ctrlKey;
    if (!modifier || event.key.toLowerCase() !== 'z') return;
    const target = event.target as HTMLElement | null;
    if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
    event.preventDefault();
    if (event.shiftKey) store.redo();
    else store.undo();
  };
  window.addEventListener('keydown', onKeyDown);

  // Store-Änderungen (eigene Commands, Quelltext, Symbol-Uploads) einspielen.
  const unsubscribe = store.subscribe(() => syncFromStore());

  // Initialer Stand
  renderedProject = store.model;
  syncFromStore();
  paintMode();

  return {
    dispose: () => {
      if (disposed) return;
      const pendingText = sourcePending ? editorView.state.doc.toString() : null;
      if (sourceTimer !== null) {
        clearTimeout(sourceTimer);
        sourceTimer = null;
      }
      sourcePending = false;
      disposed = true;
      if (toastTimer !== null) clearTimeout(toastTimer);
      window.removeEventListener('keydown', onKeyDown);
      unsubscribe();
      if (pendingText !== null && (pendingText !== store.text || currentFormat !== store.format)) {
        store.updateSource(pendingText, currentFormat);
      }
      editorView.destroy();
    },
  };
}
