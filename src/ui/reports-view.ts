import type { ProjectStore } from '../app-store';
import {
  buildBillOfMaterials,
  buildCableList,
  buildIdsLightChecks,
  buildMissingSymbolsReport,
  buildPowerBalance,
  type CableListRow,
  type MissingSymbolRow,
  type PowerBalanceRow,
  type QualityCheckCategory,
} from '../domain/reports';
import type { ValidationIssue } from '../domain/issues';
import { resolveProjectDefinitions } from '../domain/definitions';
import type { Project, System } from '../domain/types';
import { escapeAttribute, escapeHtml } from '../render/escape';
import { projectInfoOf, renderTopbar } from './app-nav';
import { systemPillHtml } from './system-pill';

export type ReportSectionId = 'cables' | 'power' | 'bom' | 'missing' | 'quality';

export interface ReportsViewState {
  section: ReportSectionId;
  system: 'all' | System;
  scrollTop: number;
}

export function createReportsViewState(): ReportsViewState {
  return { section: 'cables', system: 'all', scrollTop: 0 };
}

const SECTIONS: Array<{ id: ReportSectionId; label: string; hint: string }> = [
  {
    id: 'cables',
    label: 'Kabelliste',
    hint: 'Summe length_m netto und inkl. Reservezuschlag (attrs.reserve_pct), gruppiert nach Gewerk und Kabeltyp; Ring- und Schnittstellenkanten gekennzeichnet.',
  },
  {
    id: 'power',
    label: 'Leistungsbilanz',
    hint: 'Rekursive Summation von power_w entlang der Versorgungsbäume (power/supply) bis zu UV und HVP; Schnittstellenversorgung aus anderen Gewerken wird dem aufnehmenden Knoten zugerechnet.',
  },
  {
    id: 'bom',
    label: 'Stückliste',
    hint: 'Knoten (inkl. eingebauter Komponenten) und Ports gruppiert nach Gewerk, Raum (spaces-Pfad) und Typ bzw. Gerätetyp.',
  },
  {
    id: 'missing',
    label: 'Missing Symbols',
    hint: 'Alle im Projekt genutzten Knoten und Ports, deren Symbol auf einen Platzhalter fällt – mit en81346_class, norm_ref und Verwendungszähler.',
  },
  {
    id: 'quality',
    label: 'Qualitäts-Checks',
    hint: 'IDS-light-Prüfungen: doppelte Tags/BMKs, BMK-Kennbuchstabe vs. Typ, verwaiste Kanten, Pflichtattribute, Raum-/Systemkonflikte, unmarkierte Zyklen und fehlerhafte Ringe.',
  },
];

const MISSING_REASONS: Record<MissingSymbolRow['reason'], string> = {
  unassigned: 'Kein Symbol zugewiesen',
  'unknown-symbol': 'Nicht im Manifest',
  'manifest-missing': 'Im Manifest fehlend',
  'file-not-loaded': 'Datei nicht geladen',
};

function formatNumber(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded.toLocaleString('de-DE', { maximumFractionDigits: 3 });
}

function severityLabel(severity: ValidationIssue['severity']): string {
  if (severity === 'error') return 'Fehler';
  if (severity === 'warning') return 'Warnung';
  return 'Hinweis';
}

function issueRowsHtml(issues: ValidationIssue[]): string {
  return issues
    .map((issue) => {
      const position = issue.line
        ? `Zeile ${issue.line}${issue.column ? `, Spalte ${issue.column}` : ''}`
        : (issue.path ?? '—');
      return `<tr>
        <td><span class="badge severity-${issue.severity}">${severityLabel(issue.severity)}</span></td>
        <td><code>${escapeHtml(issue.code)}</code></td>
        <td>${escapeHtml(issue.message)}</td>
        <td class="mono muted">${escapeHtml(position)}</td>
      </tr>`;
    })
    .join('');
}

function emptyRow(colspan: number, text = 'Keine Einträge für den aktuellen Filter.'): string {
  return `<tr><td class="m3-empty-cell" colspan="${colspan}">${escapeHtml(text)}</td></tr>`;
}

// ---------------------------------------------------------------------------
// Kabelliste

interface CableTotals {
  count: number;
  netLengthM: number;
  reserveLengthM: number;
  grossLengthM: number;
  ringEdgeCount: number;
  interfaceEdgeCount: number;
}

function sumCableTotals(rows: readonly CableListRow[]): CableTotals {
  const totals: CableTotals = {
    count: 0,
    netLengthM: 0,
    reserveLengthM: 0,
    grossLengthM: 0,
    ringEdgeCount: 0,
    interfaceEdgeCount: 0,
  };
  for (const row of rows) {
    totals.count += row.count;
    totals.netLengthM += row.netLengthM;
    totals.reserveLengthM += row.reserveLengthM;
    totals.grossLengthM += row.grossLengthM;
    totals.ringEdgeCount += row.ringEdgeCount;
    totals.interfaceEdgeCount += row.interfaceEdgeCount;
  }
  return totals;
}

function renderCableSection(project: Project, rows: CableListRow[], totals: CableTotals): string {
  const body =
    rows.length > 0
      ? rows
          .map(
            (row) => `<tr>
              <td>${systemPillHtml(project, row.system)}</td>
              <td><code>${escapeHtml(row.cableType)}</code></td>
              <td class="num">${formatNumber(row.count)}</td>
              <td class="num">${formatNumber(row.netLengthM)}</td>
              <td class="num">${formatNumber(row.reserveLengthM)}</td>
              <td class="num">${formatNumber(row.grossLengthM)}</td>
              <td class="num">${row.ringEdgeCount > 0 ? `<span class="badge m3-badge-ring">${row.ringEdgeCount}× Ring</span>` : '—'}</td>
              <td class="num">${row.interfaceEdgeCount > 0 ? `<span class="badge m3-badge-iface">${row.interfaceEdgeCount}× Schnittstelle</span>` : '—'}</td>
            </tr>`,
          )
          .join('')
      : emptyRow(8);
  return `<div class="m3-stat-row">
      <div class="m3-stat"><span class="m3-stat-label">Kabel gesamt</span><span class="m3-stat-value">${formatNumber(totals.count)}</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Netto-Länge</span><span class="m3-stat-value">${formatNumber(totals.netLengthM)} m</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Reservezuschlag</span><span class="m3-stat-value">${formatNumber(totals.reserveLengthM)} m</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Brutto-Länge (inkl. Reserve)</span><span class="m3-stat-value">${formatNumber(totals.grossLengthM)} m</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Ringkanten</span><span class="m3-stat-value">${formatNumber(totals.ringEdgeCount)}</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Schnittstellenkanten</span><span class="m3-stat-value">${formatNumber(totals.interfaceEdgeCount)}</span></div>
    </div>
    <div class="table-wrap">
      <table class="m3-table">
        <thead>
          <tr>
            <th>Gewerk</th>
            <th>Kabeltyp</th>
            <th class="num">Kabel</th>
            <th class="num">Netto (m)</th>
            <th class="num">Reserve (m)</th>
            <th class="num">Gesamt (m)</th>
            <th class="num">Ring</th>
            <th class="num">Schnittstelle</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
        <tfoot>
          <tr>
            <td colspan="2"><strong>Summe</strong></td>
            <td class="num"><strong>${formatNumber(totals.count)}</strong></td>
            <td class="num"><strong>${formatNumber(totals.netLengthM)}</strong></td>
            <td class="num"><strong>${formatNumber(totals.reserveLengthM)}</strong></td>
            <td class="num"><strong>${formatNumber(totals.grossLengthM)}</strong></td>
            <td class="num"><strong>${formatNumber(totals.ringEdgeCount)}</strong></td>
            <td class="num"><strong>${formatNumber(totals.interfaceEdgeCount)}</strong></td>
          </tr>
        </tfoot>
      </table>
    </div>`;
}

// ---------------------------------------------------------------------------
// Leistungsbilanz

function renderPowerSection(
  project: Project,
  rows: PowerBalanceRow[],
  totalPowerW: number,
  rootCount: number,
  system: 'all' | System,
): string {
  const body =
    rows.length > 0
      ? rows
          .map((row) => {
            const source = row.sourceNodeId
              ? `${row.sourceNodeId} (${row.sourceSystem ?? '—'})`
              : '—';
            return `<tr>
              <td><code>${escapeHtml(row.nodeId)}</code></td>
              <td>${escapeHtml(row.name ?? '—')}</td>
              <td><span class="badge type-badge">${escapeHtml(row.type)}</span></td>
              <td>${systemPillHtml(project, row.system)}</td>
              <td class="num">${formatNumber(row.ownPowerW)}</td>
              <td class="num"><strong>${formatNumber(row.aggregatePowerW)}</strong></td>
              <td>${escapeHtml(row.suppliedViaEdgeId ?? '—')}</td>
              <td>${escapeHtml(source)}</td>
              <td>${row.isInterfaceFeed ? '<span class="badge m3-badge-iface">ja</span>' : '—'}</td>
              <td>${row.isSupplyRoot ? '<span class="badge m3-badge-root">Wurzel</span>' : '—'}</td>
              <td class="num">${formatNumber(row.childCount)}</td>
            </tr>`;
          })
          .join('')
      : emptyRow(11);
  const filterNote =
    system === 'all'
      ? 'Gesamtleistung über alle Versorgungswurzeln (ohne Doppelzählung über Schnittstellen).'
      : `Einspeisung/Aggregat im Gewerk ${system}; Quellen in anderen Gewerken sind als Schnittstellenversorgung ausgewiesen.`;
  return `<div class="m3-stat-row">
      <div class="m3-stat"><span class="m3-stat-label">${system === 'all' ? 'Gesamtleistung (Wurzeln)' : `Leistung ${system}`}</span><span class="m3-stat-value">${formatNumber(totalPowerW)} W</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Versorgungswurzeln</span><span class="m3-stat-value">${formatNumber(rootCount)}</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Bilanzierte Knoten</span><span class="m3-stat-value">${formatNumber(rows.length)}</span></div>
    </div>
    <p class="m3-hint">${escapeHtml(filterNote)}</p>
    <div class="table-wrap">
      <table class="m3-table">
        <thead>
          <tr>
            <th>Knoten</th>
            <th>Name</th>
            <th>Typ</th>
            <th>Gewerk</th>
            <th class="num">Eigene Leistung (W)</th>
            <th class="num">Aggregat (W)</th>
            <th>Versorgt über Kante</th>
            <th>Quelle</th>
            <th>Schnittstelle</th>
            <th>Wurzel</th>
            <th class="num">Kinder</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

// ---------------------------------------------------------------------------
// Stückliste

function renderBomSection(
  project: Project,
  system: 'all' | System,
): string {
  const report = buildBillOfMaterials(project);
  const nodeRows = report.nodes.filter((row) => system === 'all' || row.system === system);
  const portRows = report.ports.filter((row) => system === 'all' || row.system === system);
  const nodeTotal = nodeRows.reduce((sum, row) => sum + row.count, 0);
  const portTotal = portRows.reduce((sum, row) => sum + row.count, 0);
  const nodeBody =
    nodeRows.length > 0
      ? nodeRows
          .map(
            (row) => `<tr>
              <td>${systemPillHtml(project, row.system)}</td>
              <td>${escapeHtml(row.roomPath)} <span class="mono muted">(${escapeHtml(row.locationId)})</span></td>
              <td><span class="badge type-badge">${escapeHtml(row.type)}</span></td>
              <td class="num">${formatNumber(row.count)}</td>
            </tr>`,
          )
          .join('')
      : emptyRow(4);
  const portBody =
    portRows.length > 0
      ? portRows
          .map(
            (row) => `<tr>
              <td>${systemPillHtml(project, row.system)}</td>
              <td>${escapeHtml(row.roomPath)} <span class="mono muted">(${escapeHtml(row.locationId)})</span></td>
              <td><span class="badge type-badge">${escapeHtml(row.deviceType)}</span></td>
              <td class="num">${formatNumber(row.count)}</td>
            </tr>`,
          )
          .join('')
      : emptyRow(4);
  return `<div class="m3-stat-row">
      <div class="m3-stat"><span class="m3-stat-label">Knoten</span><span class="m3-stat-value">${formatNumber(nodeTotal)}</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Ports</span><span class="m3-stat-value">${formatNumber(portTotal)}</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Knoten-Gruppen</span><span class="m3-stat-value">${formatNumber(nodeRows.length)}</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Port-Gruppen</span><span class="m3-stat-value">${formatNumber(portRows.length)}</span></div>
    </div>
    <h3 class="m3-subhead">Knoten (inkl. eingebauter Komponenten)</h3>
    <div class="table-wrap">
      <table class="m3-table">
        <thead><tr><th>Gewerk</th><th>Raum (spaces-Pfad)</th><th>Typ</th><th class="num">Anzahl</th></tr></thead>
        <tbody>${nodeBody}</tbody>
      </table>
    </div>
    <h3 class="m3-subhead">Ports</h3>
    <div class="table-wrap">
      <table class="m3-table">
        <thead><tr><th>Gewerk</th><th>Raum (spaces-Pfad)</th><th>Gerätetyp</th><th class="num">Anzahl</th></tr></thead>
        <tbody>${portBody}</tbody>
      </table>
    </div>`;
}

// ---------------------------------------------------------------------------
// Missing Symbols

function usageSummary(row: MissingSymbolRow, system: 'all' | System): string {
  const usages = row.usages.filter((usage) => system === 'all' || usage.system === system);
  const bySystem = new Map<string, number>();
  for (const usage of usages) {
    const key = `${usage.system} · ${usage.kind === 'node' ? 'Knoten' : 'Ports'}`;
    bySystem.set(key, (bySystem.get(key) ?? 0) + 1);
  }
  const parts = [...bySystem.entries()].map(([key, count]) => `${key}: ${count}×`);
  const sample = usages
    .slice(0, 4)
    .map((usage) => (usage.kind === 'port' ? `${usage.nodeId}.${usage.portId ?? '?'}` : usage.nodeId));
  return `${parts.join(', ')}${usages.length > 4 ? ` · z. B. ${sample.join(', ')} …` : usages.length > 0 ? ` · ${sample.join(', ')}` : ''}`;
}

function renderMissingSection(
  rows: MissingSymbolRow[],
  totalUsages: number,
  system: 'all' | System,
): string {
  const visible = rows.filter(
    (row) => system === 'all' || row.usages.some((usage) => usage.system === system),
  );
  const visibleUsages = visible.reduce(
    (sum, row) => sum + row.usages.filter((usage) => system === 'all' || usage.system === system).length,
    0,
  );
  const body =
    visible.length > 0
      ? visible
          .map(
            (row) => `<tr>
              <td>${row.symbolId ? `<code>${escapeHtml(row.symbolId)}</code>` : '<span class="muted">—</span>'}</td>
              <td>${escapeHtml(row.label)}</td>
              <td><span class="badge symbol-missing">${escapeHtml(MISSING_REASONS[row.reason])}</span></td>
              <td><span class="badge type-badge">-${escapeHtml(row.en81346Class ?? '?')}</span></td>
              <td class="mono">${escapeHtml(row.normRef ?? '—')}</td>
              <td class="num">${formatNumber(row.usages.filter((usage) => system === 'all' || usage.system === system).length)}</td>
              <td class="m3-usage-cell">${escapeHtml(usageSummary(row, system))}</td>
            </tr>`,
          )
          .join('')
      : emptyRow(7, 'Keine fehlenden Symbole – alle verwendeten Symbole sind vorhanden.');
  return `<div class="m3-stat-row">
      <div class="m3-stat"><span class="m3-stat-label">Fehlende Symbol-IDs</span><span class="m3-stat-value">${formatNumber(visible.length)}</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Betroffene Verwendungen</span><span class="m3-stat-value">${formatNumber(system === 'all' ? totalUsages : visibleUsages)}</span></div>
    </div>
    <div class="table-wrap">
      <table class="m3-table">
        <thead>
          <tr>
            <th>Symbol-ID</th>
            <th>Bezeichnung</th>
            <th>Grund</th>
            <th>Klasse</th>
            <th>Norm-Referenz</th>
            <th class="num">Verwendungen</th>
            <th>Vorkommen</th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>
    <p class="m3-hint">Lokale Uploads im <a href="#symbole">Symbole-Tab</a> beheben fehlende Symbole sofort für diese Sitzung.</p>`;
}

// ---------------------------------------------------------------------------
// Qualitäts-Checks

function renderQualityCategory(category: QualityCheckCategory): string {
  const badge = category.passed
    ? '<span class="badge symbol-ok">bestanden</span>'
    : `<span class="badge severity-error">${category.issues.length} ${category.issues.length === 1 ? 'Befund' : 'Befunde'}</span>`;
  const content = category.passed
    ? '<p class="m3-check-ok">✓ Keine Auffälligkeiten.</p>'
    : `<div class="table-wrap">
        <table class="m3-table">
          <thead><tr><th>Schwere</th><th>Code</th><th>Meldung</th><th>Pfad / Position</th></tr></thead>
          <tbody>${issueRowsHtml(category.issues)}</tbody>
        </table>
      </div>`;
  return `<section class="m3-check-card ${category.passed ? 'is-passed' : 'has-issues'}" data-quality-category="${escapeAttribute(category.id)}">
    <header class="m3-check-head">
      <div>
        <h3>${escapeHtml(category.label)} ${badge}</h3>
        <p class="m3-hint">${escapeHtml(category.description)}</p>
      </div>
    </header>
    ${content}
  </section>`;
}

function renderQualitySection(project: Project, store: ProjectStore): string {
  const report = buildIdsLightChecks(project, store.manifest ? { manifest: store.manifest } : {});
  const passed = report.categories.filter((category) => category.passed).length;
  return `<div class="m3-stat-row">
      <div class="m3-stat"><span class="m3-stat-label">Prüfkategorien bestanden</span><span class="m3-stat-value">${passed} / ${report.categories.length}</span></div>
      <div class="m3-stat"><span class="m3-stat-label">Befunde gesamt</span><span class="m3-stat-value">${report.totalIssues}</span></div>
    </div>
    <p class="m3-hint">Die Qualitätsprüfung gilt immer für das gesamte Projekt (unabhängig vom Gewerkefilter).</p>
    ${report.categories.map((category) => renderQualityCategory(category)).join('')}`;
}

/**
 * Reports-Tab: Live-Auswertungen (Kabelliste, Leistungsbilanz, Stückliste,
 * Missing Symbols, IDS-light-Checks) mit Gewerkefilter. Reine Berechnung über
 * `src/domain/reports.ts`, Neuberechnung bei jeder Store-Änderung.
 */
export function mountReportsView(
  root: HTMLElement,
  options: { store: ProjectStore; state: ReportsViewState; system: System },
): { dispose: () => void } {
  const { store, state } = options;

  const render = (): void => {
    const previousScroll = root.querySelector<HTMLElement>('#reports-scroll')?.scrollTop;
    if (previousScroll !== undefined) state.scrollTop = previousScroll;
    const analysis = store.analysis;
    const project = analysis.project;
    const manifest = store.manifest;
    const defs = project ? resolveProjectDefinitions(project) : null;
    if (state.system !== 'all' && !defs?.systemById.has(state.system)) {
      state.system = 'all';
    }
    const systemFilter = state.system;
    const filterSystems = defs?.systems ?? [];

    let content = '';
    let sectionCounts: Partial<Record<ReportSectionId, string>> = {};
    if (!project) {
      content = '<section class="m3-panel"><div class="alert alert-warn">Kein gültiges Projekt geladen – Auswertungen sind erst mit gültigen Daten verfügbar.</div></section>';
    } else {
      const cableAll = buildCableList(project);
      const cableRows = cableAll.rows.filter((row) => systemFilter === 'all' || row.system === systemFilter);
      const cableTotals = systemFilter === 'all' ? cableAll.totals : sumCableTotals(cableRows);
      const powerAll = buildPowerBalance(project);
      const powerRows = powerAll.rows.filter((row) => systemFilter === 'all' || row.system === systemFilter);
      const powerTotal =
        systemFilter === 'all'
          ? powerAll.totalPowerW
          : powerRows
              .filter(
                (row) =>
                  row.isSupplyRoot ||
                  (row.isInterfaceFeed && row.sourceSystem !== null && row.sourceSystem !== systemFilter),
              )
              .reduce((sum, row) => sum + row.aggregatePowerW, 0);
      const powerRoots =
        systemFilter === 'all'
          ? powerAll.rootCount
          : powerRows.filter(
              (row) =>
                row.isSupplyRoot ||
                (row.isInterfaceFeed && row.sourceSystem !== null && row.sourceSystem !== systemFilter),
            ).length;
      const missing = buildMissingSymbolsReport(
        project,
        manifest,
        manifest ? { loadedSymbolIds: store.loadedSymbolIds() } : {},
      );
      const quality = buildIdsLightChecks(project, manifest ? { manifest } : {});

      sectionCounts = {
        cables: `${cableTotals.count}`,
        power: `${formatNumber(powerTotal)} W`,
        bom: `${project.nodes.length}/${project.nodes.reduce((sum, node) => sum + (node.ports?.length ?? 0), 0)}`,
        missing: `${missing.rows.length}`,
        quality: `${quality.totalIssues}`,
      };

      switch (state.section) {
        case 'cables':
          content = renderCableSection(project, cableRows, cableTotals);
          break;
        case 'power':
          content = renderPowerSection(project, powerRows, powerTotal, powerRoots, systemFilter);
          break;
        case 'bom':
          content = renderBomSection(project, systemFilter);
          break;
        case 'missing':
          content = renderMissingSection(missing.rows, missing.totalUsages, systemFilter);
          break;
        case 'quality':
          content = renderQualitySection(project, store);
          break;
      }
    }

    const activeSection = SECTIONS.find((section) => section.id === state.section) ?? SECTIONS[0]!;
    root.innerHTML = `<div class="m3-app">
      ${renderTopbar({
        active: 'berichte',
        project: projectInfoOf(analysis),
        analysis,
        system: options.system,
        subtitle: 'Meilenstein 3 · Live-Auswertungen & Qualitätsprüfung',
      })}
      <main class="m3-main" id="reports-scroll">
        <div class="m3-head">
          <div>
            <h1>Berichte &amp; Auswertungen</h1>
            <p class="m3-sub">Kabelliste · Leistungsbilanz · Stückliste · Missing Symbols · IDS-light-Checks – deterministisch aus dem aktuellen Projekt berechnet</p>
          </div>
          <div class="m3-head-actions">
            <label class="m3-field">Gewerk
              <select id="reports-system-filter" aria-label="Gewerk filtern">
                <option value="all"${systemFilter === 'all' ? ' selected' : ''}>Alle Gewerke</option>
                ${filterSystems
                  .map(
                    (def) =>
                      `<option value="${escapeAttribute(def.id)}"${systemFilter === def.id ? ' selected' : ''}>${escapeHtml(def.label || def.id)}</option>`,
                  )
                  .join('')}
              </select>
            </label>
          </div>
        </div>
        <nav class="m3-report-tabs" aria-label="Berichtsart wählen" role="tablist">
          ${SECTIONS.map(
            (section) => `<button type="button" role="tab" class="m3-report-tab${section.id === state.section ? ' is-active' : ''}" data-report-section="${section.id}" aria-selected="${section.id === state.section}">
              <span>${escapeHtml(section.label)}</span>
              ${sectionCounts[section.id] !== undefined ? `<span class="m3-tab-count">${escapeHtml(sectionCounts[section.id] ?? '')}</span>` : ''}
            </button>`,
          ).join('')}
        </nav>
        <section class="m3-panel m3-report-panel" data-report-panel="${activeSection.id}">
          <p class="m3-hint m3-report-hint">${escapeHtml(activeSection.hint)}</p>
          ${content}
        </section>
      </main>
    </div>`;

    const scroller = root.querySelector<HTMLElement>('#reports-scroll');
    if (scroller) scroller.scrollTop = state.scrollTop;

    root.querySelector<HTMLSelectElement>('#reports-system-filter')?.addEventListener('change', (event) => {
      const value = (event.target as HTMLSelectElement).value;
      state.system = value === 'all' ? 'all' : (value as System);
      render();
    });
    root.querySelectorAll<HTMLButtonElement>('[data-report-section]').forEach((button) => {
      button.addEventListener('click', () => {
        const next = button.dataset.reportSection as ReportSectionId | undefined;
        if (!next || next === state.section) return;
        state.section = next;
        state.scrollTop = 0;
        render();
      });
    });
  };

  render();
  const unsubscribe = store.subscribe(render);

  return {
    dispose: () => {
      unsubscribe();
      const scroller = root.querySelector<HTMLElement>('#reports-scroll');
      if (scroller) state.scrollTop = scroller.scrollTop;
    },
  };
}
