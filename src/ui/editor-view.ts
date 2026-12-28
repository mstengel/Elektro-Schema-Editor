import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import type { ProjectStore } from '../app-store';
import type { SourceFormat } from '../domain/parse';
import { countBySeverity, type ValidationIssue } from '../domain/issues';
import type { Project, System } from '../domain/types';
import { escapeHtml } from '../render/escape';
import { projectInfoOf, renderTopbar, updateValidationBadge } from './app-nav';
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

type SideTabId = 'tables' | 'issues';

interface EditorViewState {
  sideTab: SideTabId;
  table: TableId;
  query: string;
  sort: Partial<Record<TableId, TableSortState | null>>;
}

function createEditorState(): EditorViewState {
  return {
    sideTab: 'tables',
    table: 'nodes',
    query: '',
    sort: { nodes: null, edges: null, ports: null, spaces: null },
  };
}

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

function issuePosition(issue: ValidationIssue): string {
  if (issue.line) {
    return `Zeile ${issue.line}${issue.column ? `, Spalte ${issue.column}` : ''}`;
  }
  return issue.path ?? '—';
}

function issuesTableHtml(issues: readonly ValidationIssue[]): string {
  if (issues.length === 0) {
    return '<p class="m3-check-ok">✓ Keine Befunde – das Projekt ist schema- und semantisch gültig.</p>';
  }
  return `<div class="table-wrap">
      <table class="m3-table m3-issue-table">
        <thead><tr><th>Schwere</th><th>Code</th><th>Meldung</th><th>Pfad / Position</th></tr></thead>
        <tbody>
          ${issues
            .map(
              (issue) => `<tr>
                <td><span class="badge severity-${issue.severity}">${severityLabel(issue.severity)}</span></td>
                <td><code>${escapeHtml(issue.code)}</code></td>
                <td>${escapeHtml(issue.message)}</td>
                <td class="mono muted">${escapeHtml(issuePosition(issue))}</td>
              </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>`;
}

/**
 * Editor-Ansicht (M3): CodeMirror-6-Editor mit YAML/JSON-Umschaltung,
 * debounctem Live-Update, Fehlerliste und sortier-/filterbarer Tabellenansicht.
 * Bei ungültigem Entwurf bleibt das zuletzt gültige Projekt aktiv.
 */
export function mountEditorView(
  root: HTMLElement,
  options: { store: ProjectStore; system: System },
): { dispose: () => void } {
  const { store } = options;
  const ui = createEditorState();
  let tables: Record<TableId, TableModel> | null = null;
  let renderedProject: Project | null = null;

  root.innerHTML = `<div class="m3-app">
    ${renderTopbar({
      active: 'editor',
      project: projectInfoOf(store.analysis),
      analysis: store.draft,
      system: options.system,
      subtitle: 'Meilenstein 3 · YAML/JSON-Editor & Tabellen',
    })}
    <main class="editor-layout" id="editor-layout">
      <section class="editor-pane" aria-label="Quelltext-Editor">
        <div class="editor-toolbar">
          <div class="m3-segmented" role="group" aria-label="Quellformat">
            <button type="button" class="m3-seg-btn" id="btn-editor-format-yaml" data-editor-format="yaml">YAML</button>
            <button type="button" class="m3-seg-btn" id="btn-editor-format-json" data-editor-format="json">JSON</button>
          </div>
          <button type="button" class="btn btn-small" id="btn-editor-restore">Beispieldaten wiederherstellen</button>
          <span class="editor-state" id="editor-state" aria-live="polite"></span>
          <span class="editor-update-note" id="editor-update-note"></span>
        </div>
        <div class="editor-cm" id="editor-cm"></div>
        <div class="editor-errorbar" id="editor-errorbar" aria-live="polite"></div>
      </section>
      <section class="editor-side" aria-label="Tabellen und Fehler">
        <div class="m3-side-tabs" role="tablist">
          <button type="button" class="m3-side-tab is-active" data-side-tab="tables" role="tab" aria-selected="true">Tabellen</button>
          <button type="button" class="m3-side-tab" data-side-tab="issues" role="tab" aria-selected="false">Fehler <span class="badge" id="issue-count-badge">0</span></button>
        </div>
        <div id="side-tables" class="editor-side-body">
          <div class="m3-table-tabs" role="tablist" aria-label="Tabelle wählen" id="table-tabs"></div>
          <div class="m3-table-tools">
            <input type="search" id="table-filter" placeholder="Zeilen filtern (z. B. ELT, Raum, Typ) …" autocomplete="off" aria-label="Tabelle filtern" />
            <span class="m3-table-count" id="table-count"></span>
          </div>
          <div class="table-wrap m3-table-wrap">
            <table class="m3-table m3-data-table">
              <thead id="table-thead"></thead>
              <tbody id="table-tbody"></tbody>
            </table>
          </div>
          <p class="m3-hint m3-table-hint">Tabellen zeigen das zuletzt gültige Projekt. Spaltenköpfe sortieren, das Suchfeld filtert über alle Spalten.</p>
        </div>
        <div id="side-issues" class="editor-side-body" hidden>
          <div id="issues-summary" class="issues-summary"></div>
          <div id="issues-list"></div>
        </div>
      </section>
    </main>
  </div>`;

  const $ = <T extends Element>(selector: string): T | null => root.querySelector<T>(selector);
  const editorHost = $<HTMLElement>('#editor-cm');
  if (!editorHost) {
    return { dispose: () => undefined };
  }

  const badgeEl = $<HTMLElement>('#topbar-validation');
  const stateEl = $<HTMLElement>('#editor-state');
  const noteEl = $<HTMLElement>('#editor-update-note');
  const errorbarEl = $<HTMLElement>('#editor-errorbar');
  const yamlBtn = $<HTMLButtonElement>('#btn-editor-format-yaml');
  const jsonBtn = $<HTMLButtonElement>('#btn-editor-format-json');
  const restoreBtn = $<HTMLButtonElement>('#btn-editor-restore');
  const issueBadge = $<HTMLElement>('#issue-count-badge');
  const issuesSummary = $<HTMLElement>('#issues-summary');
  const issuesList = $<HTMLElement>('#issues-list');
  const tableTabs = $<HTMLElement>('#table-tabs');
  const tableFilter = $<HTMLInputElement>('#table-filter');
  const tableCount = $<HTMLElement>('#table-count');
  const tableHead = $<HTMLElement>('#table-thead');
  const tableBody = $<HTMLElement>('#table-tbody');

  const language = new Compartment();
  let currentFormat: SourceFormat = store.format;
  let suppressChanges = false;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const editorView: EditorView = new EditorView({
    parent: editorHost,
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
    pending = true;
    if (noteEl) noteEl.textContent = 'Änderung wird geprüft …';
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      flushPending();
    }, DEBOUNCE_MS);
  }

  function flushPending(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending || disposed) return;
    pending = false;
    const text = editorView.state.doc.toString();
    if (text === store.text && currentFormat === store.format) {
      syncFromStore();
      return;
    }
    store.updateSource(text, currentFormat);
  }

  // ---------------------------------------------------------------------------
  // Tabellenansicht

  function ensureTables(): Record<TableId, TableModel> | null {
    const project = store.analysis.project;
    if (!project) return null;
    if (!tables || renderedProject !== project) {
      tables = buildProjectTables(project);
      renderedProject = project;
    }
    return tables;
  }

  function paintTableTabs(models: Record<TableId, TableModel>): void {
    if (!tableTabs) return;
    tableTabs.innerHTML = TABLE_ORDER.map((id) => {
      const active = id === ui.table;
      const count = models[id].rows.length;
      return `<button type="button" role="tab" class="m3-table-tab${active ? ' is-active' : ''}" data-table-tab="${id}" aria-selected="${active}">${escapeHtml(TABLE_LABELS[id])} <span class="m3-tab-count">${count}</span></button>`;
    }).join('');
  }

  function paintTableBody(): void {
    const models = ensureTables();
    if (!models || !tableHead || !tableBody) return;
    const model = models[ui.table];
    const sort = ui.sort[ui.table] ?? null;
    const { rows, total } = queryTable(model, ui.query, sort);
    if (tableFilter && tableFilter.value !== ui.query) tableFilter.value = ui.query;
    if (tableCount) {
      tableCount.textContent =
        rows.length === total
          ? `${total} ${total === 1 ? 'Zeile' : 'Zeilen'}`
          : `${rows.length} von ${total} Zeilen`;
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
      tableBody.innerHTML = `<tr><td class="m3-empty-cell" colspan="${model.columns.length}">Keine Zeilen für „${escapeHtml(ui.query)}“.</td></tr>`;
      return;
    }
    tableBody.innerHTML = rows
      .map(
        (row) =>
          `<tr>${row.cells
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
    if (!models) return;
    paintTableTabs(models);
    paintTableBody();
  }

  // ---------------------------------------------------------------------------
  // Status, Befunde, Topbar

  function paintStatus(): void {
    const draft = store.draft;
    const counts = countBySeverity(draft.issues);
    const valid = draft.valid && draft.project !== null && counts.error === 0;
    if (yamlBtn) yamlBtn.classList.toggle('is-active', currentFormat === 'yaml');
    if (jsonBtn) jsonBtn.classList.toggle('is-active', currentFormat === 'json');
    if (restoreBtn) restoreBtn.disabled = !store.canRestoreOriginal;
    if (noteEl) {
      noteEl.textContent = pending ? 'Änderung wird geprüft …' : 'Live-Update · 300 ms';
    }
    if (stateEl) {
      stateEl.className = `editor-state ${valid ? 'is-valid' : 'is-invalid'}`;
      stateEl.textContent = valid
        ? '✓ Gültig – Diagramm und Auswertungen nutzen diesen Stand.'
        : `✕ Ungültig – letztes gültiges Projekt (${store.analysis.project?.meta.updated_at ?? '—'}) bleibt aktiv.`;
    }
    if (errorbarEl) {
      if (valid && draft.issues.length === 0) {
        errorbarEl.className = 'editor-errorbar is-valid';
        errorbarEl.innerHTML = '<span class="editor-error-summary">✓ Keine Fehler oder Warnungen.</span>';
      } else if (valid) {
        errorbarEl.className = 'editor-errorbar is-warning';
        errorbarEl.innerHTML = `<span class="editor-error-summary">✓ Gültig · ${counts.warning} ${counts.warning === 1 ? 'Warnung' : 'Warnungen'}, ${counts.info} Hinweise</span><button type="button" class="btn btn-small" data-side-tab-link="issues">Befunde anzeigen</button>`;
      } else {
        errorbarEl.className = 'editor-errorbar is-invalid';
        errorbarEl.innerHTML = `<span class="editor-error-summary">✕ ${counts.error} ${counts.error === 1 ? 'Fehler' : 'Fehler'}, ${counts.warning} ${counts.warning === 1 ? 'Warnung' : 'Warnungen'} – Änderungen werden erst mit gültigem Stand übernommen.</span><button type="button" class="btn btn-small" data-side-tab-link="issues">Befunde anzeigen</button>`;
      }
    }
    if (issueBadge) {
      issueBadge.textContent = String(draft.issues.length);
      issueBadge.className = `badge ${draft.issues.length === 0 ? 'symbol-ok' : valid ? 'severity-warning' : 'severity-error'}`;
    }
    if (issuesSummary) {
      issuesSummary.textContent =
        draft.issues.length === 0
          ? 'Keine Befunde.'
          : `${counts.error} Fehler · ${counts.warning} Warnungen · ${counts.info} Hinweise (Entwurf)`;
    }
    if (issuesList) issuesList.innerHTML = issuesTableHtml(draft.issues);
    updateValidationBadge(badgeEl, draft);
    const info = projectInfoOf(store.analysis);
    const nameEl = $<HTMLElement>('.topbar-project-name');
    const metaEl = $<HTMLElement>('.topbar-project-meta');
    if (info && nameEl) nameEl.textContent = info.name;
    if (info && metaEl) metaEl.textContent = `Version ${info.version} · Stand ${info.updatedAt}`;
  }

  function syncFromStore(): void {
    if (disposed) return;
    if (!pending) currentFormat = store.format;
    // Diagnostics an den Editor melden (nur bei Zeilenangaben).
    const diagnostics = diagnosticsForIssues(store.draft.issues, editorView.state);
    editorView.dispatch(setDiagnostics(editorView.state, diagnostics));
    paintStatus();
    paintTables();
  }

  // ---------------------------------------------------------------------------
  // Ereignisse

  function switchFormat(target: SourceFormat): void {
    if (target === currentFormat) return;
    flushPending();
    currentFormat = target;
    store.convertFormat(target);
    currentFormat = store.format;
    replaceDoc(store.text);
    updateEditorLanguage();
    paintStatus();
  }

  function restoreOriginal(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = false;
    store.restoreOriginal();
    currentFormat = store.format;
      replaceDoc(store.text);
    updateEditorLanguage();
    paintStatus();
  }

  function setSideTab(next: SideTabId): void {
    ui.sideTab = next;
    root.querySelectorAll<HTMLButtonElement>('[data-side-tab]').forEach((button) => {
      const active = button.dataset.sideTab === next;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    const tablesPane = $<HTMLElement>('#side-tables');
    const issuesPane = $<HTMLElement>('#side-issues');
    if (tablesPane) tablesPane.hidden = next !== 'tables';
    if (issuesPane) issuesPane.hidden = next !== 'issues';
  }

  yamlBtn?.addEventListener('click', () => switchFormat('yaml'));
  jsonBtn?.addEventListener('click', () => switchFormat('json'));
  restoreBtn?.addEventListener('click', restoreOriginal);

  root.querySelector<HTMLElement>('.m3-side-tabs')?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-side-tab]');
    const next = target?.dataset.sideTab as SideTabId | undefined;
    if (next === 'tables' || next === 'issues') setSideTab(next);
  });

  errorbarEl?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-side-tab-link]');
    if (!target) return;
    setSideTab('issues');
  });

  tableTabs?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-table-tab]');
    const next = target?.dataset.tableTab as TableId | undefined;
    if (!next || !TABLE_ORDER.includes(next) || next === ui.table) return;
    ui.table = next;
    ui.query = '';
    paintTables();
  });

  tableFilter?.addEventListener('input', () => {
    ui.query = tableFilter.value;
    paintTableBody();
  });

  tableHead?.addEventListener('click', (event) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-sort-key]');
    const key = target?.dataset.sortKey;
    if (!key) return;
    const current = ui.sort[ui.table] ?? null;
    ui.sort[ui.table] =
      current && current.key === key
        ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'asc' };
    paintTableBody();
  });

  // Store-Änderungen (z. B. eigenes Live-Update) aktualisieren Status, Befunde,
  // Diagnostik und Tabellen; der Editorinhalt bleibt unangetastet.
  const unsubscribe = store.subscribe(() => syncFromStore());

  // Initialer Stand
  paintTables();
  syncFromStore();

  return {
    dispose: () => {
      if (disposed) return;
      const pendingText = pending ? editorView.state.doc.toString() : null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending = false;
      disposed = true;
      unsubscribe();
      if (pendingText !== null && (pendingText !== store.text || currentFormat !== store.format)) {
        store.updateSource(pendingText, currentFormat);
      }
      editorView.destroy();
    },
  };
}
