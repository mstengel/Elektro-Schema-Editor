import { readSymbolUploadFile, type ProjectStore } from '../app-store';
import {
  buildSymbolTable,
  type SymbolTableRow,
  type SymbolTableStatus,
} from '../domain/symbols';
import { resolveProjectDefinitions } from '../domain/definitions';
import type { Project, System } from '../domain/types';
import { escapeAttribute, escapeHtml } from '../render/escape';
import { systemStyleFor } from '../render/palette';
import { resolveSymbolDisplay } from '../render/symbols';
import { renderSymbolSlot } from '../render/svg';
import { projectInfoOf, renderTopbar } from './app-nav';
import { systemPillHtml } from './system-pill';

export type SymbolStatusFilter = 'all' | SymbolTableStatus;

export interface SymbolsViewState {
  filter: SymbolStatusFilter;
  system: 'all' | System;
  query: string;
  scrollTop: number;
  notice: { kind: 'ok' | 'error'; text: string } | null;
}

export function createSymbolsViewState(): SymbolsViewState {
  return { filter: 'all', system: 'all', query: '', scrollTop: 0, notice: null };
}

const STATUS_LABELS: Record<SymbolTableStatus, string> = {
  ok: 'ok',
  missing: 'missing',
  unused: 'unused',
};

const STATUS_FILTERS: Array<[SymbolStatusFilter, string]> = [
  ['all', 'Alle'],
  ['ok', 'ok'],
  ['missing', 'missing'],
  ['unused', 'unused'],
];

function filteredRows(rows: readonly SymbolTableRow[], state: SymbolsViewState): SymbolTableRow[] {
  const query = state.query.trim().toLowerCase();
  const tokens = query.split(/\s+/).filter((token) => token.length > 0);
  return rows.filter((row) => {
    if (state.filter !== 'all' && row.tableStatus !== state.filter) return false;
    if (state.system !== 'all' && row.system !== state.system) return false;
    if (tokens.length === 0) return true;
    const haystack = [row.id, row.label, row.system ?? '', row.en81346_class ?? '', row.file ?? '']
      .join(' ')
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

function previewHtml(project: Project, row: SymbolTableRow, store: ProjectStore): string {
  const display = resolveSymbolDisplay(
    {
      symbolId: row.id,
      expectedClass: row.en81346_class,
      fallbackLabel: row.label,
    },
    store.manifestIndex,
    store.symbolStore,
  );
  const defs = resolveProjectDefinitions(project);
  const def = row.system ? defs.systemById.get(row.system) : defs.systemById.get('COMMON');
  const systemClass = row.system ? ' sys-unknown' : ' sys-COMMON';
  return `<svg class="symbol-tile-svg${systemClass}" style="${systemStyleFor(def)}" viewBox="0 0 64 64" role="img" aria-label="Vorschau ${escapeAttribute(row.label)}">${renderSymbolSlot(display, 2, 2, 60)}</svg>`;
}

function renderCard(project: Project, row: SymbolTableRow, store: ProjectStore): string {
  const uploaded = store.uploadList.some((upload) => upload.symbolId === row.id);
  const usageLabel = row.usageCount === 1 ? '1× verwendet' : `${row.usageCount}× verwendet`;
  const note =
    row.source === 'project'
      ? '<div class="symbol-card-note">Nur im Projekt referenziert – noch nicht im Manifest.</div>'
      : '';
  return `<article class="symbol-card symbol-card--${row.tableStatus}" data-symbol-card="${escapeAttribute(row.id)}">
    <div class="symbol-tile" title="${escapeAttribute(row.label)}">${previewHtml(project, row, store)}</div>
    <div class="symbol-card-body">
      <div class="symbol-card-head">
        <code class="symbol-card-id">${escapeHtml(row.id)}</code>
        <span class="badge symbol-${row.tableStatus}" data-symbol-status>${STATUS_LABELS[row.tableStatus]}</span>
      </div>
      <div class="symbol-card-label">${escapeHtml(row.label)}</div>
      <div class="symbol-card-meta">
        ${systemPillHtml(project, row.system)}
        <span class="symbol-meta-chip" title="EN 81346-Kennbuchstabe">-${escapeHtml(row.en81346_class ?? '?')}</span>
        <span class="symbol-meta-chip" title="Verwendungen im Projekt">${escapeHtml(usageLabel)}</span>
        ${uploaded ? '<span class="badge symbol-ok symbol-local">lokal zugeordnet</span>' : ''}
      </div>
      ${note}
      <dl class="symbol-card-props">
        <div><dt>Norm-Referenz</dt><dd>${escapeHtml(row.norm_ref ?? '—')}</dd></div>
        <div><dt>Datei</dt><dd class="mono">${escapeHtml(row.file ?? '—')}</dd></div>
        <div><dt>Format</dt><dd>${escapeHtml(row.format)}</dd></div>
      </dl>
      <div class="symbol-card-actions">
        <label class="btn btn-small symbol-upload-btn" title="Lokale SVG- oder PNG-Datei zuordnen">
          ${uploaded ? 'Andere Datei wählen' : 'SVG/PNG zuordnen'}
          <input type="file" accept=".svg,.png,image/svg+xml,image/png" data-symbol-upload="${escapeAttribute(row.id)}" aria-label="Datei für ${escapeAttribute(row.id)} wählen" hidden />
        </label>
        ${uploaded ? `<button type="button" class="btn btn-small" data-symbol-remove="${escapeAttribute(row.id)}">Zuordnung entfernen</button>` : ''}
      </div>
    </div>
  </article>`;
}

/**
 * Symbole-Tab: Übersicht aller Symbol-IDs aus Manifest und Projekt mit
 * Statusfilter, Vorschau in Gewerkefarben, lokalem Upload und Manifest-Export.
 * Der Zustand bleibt über Store-Neurender (z. B. nach einem Upload) erhalten.
 */
export function mountSymbolsView(
  root: HTMLElement,
  options: { store: ProjectStore; state: SymbolsViewState; system: System },
): { dispose: () => void } {
  const { store, state } = options;

  const renderShell = (): void => {
    const previousScroll = root.querySelector<HTMLElement>('#symbols-scroll')?.scrollTop;
    if (previousScroll !== undefined) state.scrollTop = previousScroll;
    const analysis = store.analysis;
    const manifest = store.manifest;
    const project = analysis.project;
    const rows = project && manifest ? buildSymbolTable(project, manifest) : [];
    const defs = project ? resolveProjectDefinitions(project) : null;
    if (state.system !== 'all' && !defs?.systemById.has(state.system)) {
      state.system = 'all';
    }
    const filterSystems = defs?.systems ?? [];
    const counts: Record<SymbolStatusFilter, number> = {
      all: rows.length,
      ok: rows.filter((row) => row.tableStatus === 'ok').length,
      missing: rows.filter((row) => row.tableStatus === 'missing').length,
      unused: rows.filter((row) => row.tableStatus === 'unused').length,
    };

    root.innerHTML = `<div class="m3-app">
      ${renderTopbar({
        active: 'symbole',
        project: projectInfoOf(analysis),
        analysis,
        system: options.system,
        subtitle: 'Meilenstein 3 · Symbolbibliothek & Manifest',
      })}
      <main class="m3-main" id="symbols-scroll">
        <div class="m3-head">
          <div>
            <h1>Symbolbibliothek</h1>
            <p class="m3-sub">Symbole aus <code>manifest.json</code> und Projekt · Vorschau in Gewerkefarben · lokale Zuordnung für diese Sitzung</p>
          </div>
          <div class="m3-head-actions">
            <button type="button" class="btn btn-primary" id="btn-download-manifest"${manifest ? '' : ' disabled'}>manifest.json herunterladen</button>
          </div>
        </div>
        <div id="symbols-notice"></div>
        ${
          manifest
            ? `<section class="m3-panel m3-filter-panel">
                ${store.manifestLoadError ? `<div class="alert alert-warn">Manifest-Hinweis: ${escapeHtml(store.manifestLoadError)}</div>` : ''}
                <div class="m3-filter-row">
                  <div class="m3-chip-group" role="group" aria-label="Status filtern">
                    ${STATUS_FILTERS.map(
                      ([value, label]) =>
                        `<button type="button" class="m3-chip${state.filter === value ? ' is-active' : ''}" data-symbol-filter="${value}" aria-pressed="${state.filter === value}">${escapeHtml(label)} <span class="m3-chip-count">${counts[value]}</span></button>`,
                    ).join('')}
                  </div>
                  <label class="m3-field">Gewerk
                    <select id="symbols-system-filter" aria-label="Gewerk filtern">
                      <option value="all"${state.system === 'all' ? ' selected' : ''}>Alle Gewerke</option>
                      ${filterSystems
                        .map(
                          (def) =>
                            `<option value="${escapeAttribute(def.id)}"${state.system === def.id ? ' selected' : ''}>${escapeHtml(def.label || def.id)}</option>`,
                        )
                        .join('')}
                    </select>
                  </label>
                  <label class="m3-field m3-field--grow">Suche
                    <input type="search" id="symbols-search" placeholder="ID, Bezeichnung, Datei …" value="${escapeAttribute(state.query)}" />
                  </label>
                </div>
                <p class="m3-hint">Fehlende Symbole lassen sich hier direkt durch eine lokale <code>SVG</code>- oder <code>PNG</code>-Datei ersetzen. Die Zuordnung gilt sofort für Canvas, Vorschau und Missing-Symbols-Report; mit „manifest.json herunterladen“ exportierst du das aktualisierte Manifest.</p>
              </section>
              <div class="m3-result-line" id="symbols-result-line"></div>
              <div class="symbol-grid" id="symbols-grid"></div>`
            : `<section class="m3-panel"><div class="alert alert-warn">Kein gültiges Symbol-Manifest geladen. ${escapeHtml(store.manifestLoadError ?? '')}</div></section>`
        }
      </main>
    </div>`;

    const scroller = root.querySelector<HTMLElement>('#symbols-scroll');
    if (scroller) scroller.scrollTop = state.scrollTop;

    const grid = root.querySelector<HTMLElement>('#symbols-grid');
    const resultLine = root.querySelector<HTMLElement>('#symbols-result-line');
    const renderGrid = (): void => {
      if (!grid) return;
      const visible = filteredRows(rows, state);
      if (resultLine) {
        resultLine.textContent = `${visible.length} von ${rows.length} Symbolen · ${counts.missing} fehlend, ${counts.unused} ungenutzt`;
      }
      grid.innerHTML =
        visible.length > 0
          ? project ? visible.map((row) => renderCard(project, row, store)).join('') : ''
          : '<p class="m3-empty">Keine Symbole für die aktuellen Filter.</p>';
    };
    renderGrid();

    const noticeEl = root.querySelector<HTMLElement>('#symbols-notice');
    const paintNotice = (): void => {
      if (!noticeEl) return;
      if (!state.notice) {
        noticeEl.innerHTML = '';
        return;
      }
      noticeEl.innerHTML = `<div class="alert ${state.notice.kind === 'ok' ? 'alert-ok' : 'alert-error'}" role="status">${escapeHtml(state.notice.text)}</div>`;
    };
    paintNotice();

    // Manifest-Download (Blob, rein lokal)
    root.querySelector<HTMLButtonElement>('#btn-download-manifest')?.addEventListener('click', () => {
      const blob = new Blob([store.manifestJson()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'manifest.json';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      state.notice = { kind: 'ok', text: 'manifest.json wurde mit den aktuellen Symbolzuordnungen erstellt.' };
      paintNotice();
    });

    root.querySelectorAll<HTMLButtonElement>('[data-symbol-filter]').forEach((button) => {
      button.addEventListener('click', () => {
        state.filter = (button.dataset.symbolFilter ?? 'all') as SymbolStatusFilter;
        root.querySelectorAll<HTMLButtonElement>('[data-symbol-filter]').forEach((other) => {
          const active = other === button;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-pressed', String(active));
        });
        renderGrid();
      });
    });

    root.querySelector<HTMLSelectElement>('#symbols-system-filter')?.addEventListener('change', (event) => {
      const value = (event.target as HTMLSelectElement).value;
      state.system = value === 'all' ? 'all' : (value as System);
      renderGrid();
    });

    root.querySelector<HTMLInputElement>('#symbols-search')?.addEventListener('input', (event) => {
      state.query = (event.target as HTMLInputElement).value;
      renderGrid();
    });

    grid?.addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement | null;
      if (!input || input.dataset.symbolUpload === undefined) return;
      const symbolId = input.dataset.symbolUpload;
      const file = input.files?.[0];
      if (!file) return;
      void (async () => {
        try {
          const { format, asset } = await readSymbolUploadFile(file);
          state.notice = {
            kind: 'ok',
            text: `„${file.name}“ wurde ${symbolId} zugeordnet (${format.toUpperCase()}, gilt für diese Sitzung).`,
          };
          // Löst über den Store ein Neurendern der Ansicht aus.
          store.assignSymbolUpload(symbolId, file.name, format, asset);
        } catch (error) {
          state.notice = {
            kind: 'error',
            text: error instanceof Error ? error.message : String(error),
          };
          paintNotice();
          input.value = '';
        }
      })();
    });

    grid?.addEventListener('click', (event) => {
      const target = (event.target as Element | null)?.closest<HTMLElement>('[data-symbol-remove]');
      if (!target) return;
      const symbolId = target.dataset.symbolRemove;
      if (!symbolId) return;
      state.notice = { kind: 'ok', text: `Lokale Zuordnung für „${symbolId}“ wurde entfernt.` };
      store.removeSymbolUpload(symbolId);
    });
  };

  renderShell();

  const unsubscribe = store.subscribe(() => {
    // Store-Änderungen (z. B. Upload) rendern die Ansicht komplett neu.
    renderShell();
  });

  return {
    dispose: () => {
      unsubscribe();
      const scroller = root.querySelector<HTMLElement>('#symbols-scroll');
      if (scroller) state.scrollTop = scroller.scrollTop;
    },
  };
}
