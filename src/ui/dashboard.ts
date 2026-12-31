import { buildNodeTree, buildSpaceTree, type ProjectTreeNode, type SpaceTreeNode } from '../domain/hierarchy';
import { countBySeverity, type ValidationIssue } from '../domain/issues';
import { buildSpaceIndex, spaceDisplayName, spaceLocationLabel, spacePathLabel } from '../domain/spaces';
import { computeProjectStats } from '../domain/stats';
import type { SymbolManifest, SymbolTableRow, SymbolTableStatus } from '../domain/symbols';
import { resolveProjectDefinitions } from '../domain/definitions';
import type { Project } from '../domain/types';
import type { ProjectAnalysis } from '../domain/validation';
import { systemPillHtml } from './system-pill';

export interface DashboardModel {
  analysis: ProjectAnalysis;
  manifest: SymbolManifest | null;
  manifestError: string | null;
  symbolRows: SymbolTableRow[];
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNumber(value: number): string {
  return value.toLocaleString('de-DE', { maximumFractionDigits: 2 });
}

function severityLabel(severity: ValidationIssue['severity']): string {
  if (severity === 'error') return 'Fehler';
  if (severity === 'warning') return 'Warnung';
  return 'Hinweis';
}

function renderIssues(issues: ValidationIssue[]): string {
  if (issues.length === 0) {
    return '<p class="empty-ok">Keine Befunde – Schema und semantische Prüfungen sind fehlerfrei.</p>';
  }
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Schwere</th><th>Code</th><th>Meldung</th><th>Pfad / Position</th></tr>
        </thead>
        <tbody>
          ${issues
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
            .join('')}
        </tbody>
      </table>
    </div>`;
}

function renderSpaceNode(node: SpaceTreeNode, deviceCounts: Map<string, number>): string {
  const { space } = node;
  const code = space.code?.trim();
  const childHtml =
    node.children.length > 0
      ? `<ul>${node.children.map((child) => renderSpaceNode(child, deviceCounts)).join('')}</ul>`
      : '';
  return `
    <li class="tree-item">
      <div class="tree-row" style="--depth:${node.depth}">
        <span class="node-id">${escapeHtml(space.id)}</span>
        <span class="badge type-badge">${escapeHtml(space.kind.toUpperCase())}</span>
        <span class="node-name">${escapeHtml(spaceDisplayName(space))}</span>
        ${code ? `<span class="mini-tag">Code ${escapeHtml(code)}</span>` : ''}
        <span class="node-meta mono">${deviceCounts.get(space.id) ?? 0} Geräte</span>
      </div>
      ${childHtml}
    </li>`;
}

function renderSpaceTree(project: Project): string {
  const tree = buildSpaceTree(project.spaces);
  const spaceIndex = buildSpaceIndex(project.spaces);
  const counts = new Map<string, number>();
  for (const node of project.nodes) {
    let current = spaceIndex.byId.get(node.location_id);
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      counts.set(current.id, (counts.get(current.id) ?? 0) + 1);
      current = current.parent_id ? spaceIndex.byId.get(current.parent_id) : undefined;
    }
  }
  return `<ul class="tree-root">${tree.map((node) => renderSpaceNode(node, counts)).join('')}</ul>`;
}

function renderTreeNode(
  project: Project,
  node: ProjectTreeNode,
  resolved: ProjectAnalysis['resolved'],
  roomLabels: ReadonlyMap<string, string>,
): string {
  const info = resolved?.[node.node.id];
  const tag = info?.tag ?? node.node.tag ?? '';
  const tagMarker =
    info?.tagSource === 'derived' ? '<span class="mini-tag" title="automatisch abgeleitet">auto</span>' : '';
  const childHtml =
    node.children.length > 0
      ? `<ul>${node.children.map((child) => renderTreeNode(project, child, resolved, roomLabels)).join('')}</ul>`
      : '';
  return `
    <li class="tree-item">
      <div class="tree-row" style="--depth:${node.depth}">
        <span class="node-id">${escapeHtml(node.node.id)}</span>
        <span class="badge type-badge">${escapeHtml(node.node.type)}</span>
        ${systemPillHtml(project, node.node.system)}
        <span class="node-name">${escapeHtml(node.node.name ?? '')}</span>
        <span class="node-meta mono" title="Raum">${escapeHtml(roomLabels.get(node.node.location_id) ?? node.node.location_id)}</span>
        <span class="node-meta mono">${escapeHtml(tag)} ${tagMarker}</span>
      </div>
      ${childHtml}
    </li>`;
}

function renderTechnicalTrees(project: Project, analysis: ProjectAnalysis): string {
  const spaceIndex = buildSpaceIndex(project.spaces);
  const roomLabels = new Map<string, string>();
  for (const space of project.spaces) {
    roomLabels.set(space.id, spaceLocationLabel(space));
  }
  const defs = resolveProjectDefinitions(project);
  const systemIds = defs.systems.map((system) => system.id);
  for (const node of project.nodes) {
    if (!systemIds.includes(node.system)) systemIds.push(node.system);
  }
  const sections = systemIds
    .filter((system) => project.nodes.some((node) => node.system === system))
    .map((system) => {
      const tree = buildNodeTree(project, system);
      const count = project.nodes.filter((node) => node.system === system).length;
      return `<div class="tech-tree-group">
        <h3 class="tech-tree-title">${systemPillHtml(project, system)} <span class="muted">${count} Geräte · technische Baugruppen (parent_id innerhalb des Gewerks)</span></h3>
        ${
          tree.length > 0
            ? `<div class="tree-wrap"><ul class="tree-root">${tree
                .map((node) => renderTreeNode(project, node, analysis.resolved, roomLabels))
                .join('')}</ul></div>`
            : '<p class="panel-hint">Keine Geräte in diesem Gewerk.</p>'
        }
      </div>`;
    })
    .join('');
  void spaceIndex;
  return sections;
}

function renderStats(project: Project, symbolRows: SymbolTableRow[]): string {
  const defs = resolveProjectDefinitions(project);
  const stats = computeProjectStats(project);
  const missingSymbols = symbolRows.filter((row) => row.tableStatus === 'missing').length;
  const unusedSymbols = symbolRows.filter((row) => row.tableStatus === 'unused').length;
  const cards = [
    { label: 'Geräte (technisch)', value: stats.nodeCount },
    { label: 'Kanten / Kabel', value: stats.edgeCount },
    { label: 'Ports', value: stats.portCount },
    { label: 'Räume / Strukturräume', value: stats.roomCount, hint: `${stats.spaceCount} Spaces` },
    { label: 'Ringe', value: stats.ringCount },
    { label: 'Schnittstellen', value: stats.interfaceEdgeCount },
    { label: 'Fehlende Symbole', value: missingSymbols, tone: missingSymbols > 0 ? 'warn' : '' },
    { label: 'Ungenutzte Symbole', value: unusedSymbols },
  ];
  return `
    <section class="stat-grid" aria-label="Kennzahlen">
      ${cards
        .map(
          (card) => `<div class="stat-card ${card.tone ?? ''}">
            <span class="stat-value">${formatNumber(card.value)}</span>
            <span class="stat-label">${escapeHtml(card.label)}</span>
            ${card.hint ? `<span class="stat-hint">${escapeHtml(card.hint)}</span>` : ''}
          </div>`,
        )
        .join('')}
    </section>
    <section class="panel">
      <h2>Verteilung nach Gewerk</h2>
      ${
        defs.systems.length === 0
          ? '<p class="panel-hint">Keine Gewerke definiert.</p>'
          : `<div class="system-bars">
        ${defs.systems
          .map((def) => {
            const nodeCount = stats.nodesBySystem[def.id] ?? 0;
            const edgeCount = stats.edgesBySystem[def.id] ?? 0;
            return `<div class="system-bar-row">
              ${systemPillHtml(project, def.id)}
              <span class="system-counts"><strong>${nodeCount}</strong> Geräte · <strong>${edgeCount}</strong> Kabel</span>
            </div>`;
          })
          .join('')}
      </div>`
      }
    </section>`;
}

function renderEdges(project: Project): string {
  const nodeById = new Map(project.nodes.map((node) => [node.id, node]));
  return `
    <details class="panel" open>
      <summary><h2>Kanten &amp; Kabel <span class="count-badge">${project.edges.length}</span></h2></summary>
      <p class="panel-hint">
        <code>ring_id</code> kennzeichnet geschlossene Ringe; Kanten zwischen verschiedenen Gewerken sind Schnittstellen
        (Kabel gehören zum <code>system</code> der Kante, z. B. ELT-Versorgung → GMA/GA).
      </p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>ID</th><th>Tag</th><th>Von</th><th>Port</th><th>Nach</th><th>Port</th>
              <th>Gewerk</th><th>Rolle</th><th>Ring</th><th>Schnittstelle</th>
              <th>Kabeltyp</th><th class="num">Länge (m)</th><th class="num">Reserve</th>
            </tr>
          </thead>
          <tbody>
            ${project.edges
              .map((edge) => {
                const reserve = edge.attrs?.reserve_pct;
                const from = nodeById.get(edge.from);
                const to = nodeById.get(edge.to);
                const isInterface = Boolean(from && to && from.system !== to.system);
                return `<tr${isInterface ? ' class="row-interface"' : ''}>
                  <td class="mono">${escapeHtml(edge.id)}</td>
                  <td class="mono">${escapeHtml(edge.tag ?? '—')}</td>
                  <td class="mono">${escapeHtml(edge.from)}</td>
                  <td class="mono">${escapeHtml(edge.from_port ?? '—')}</td>
                  <td class="mono">${escapeHtml(edge.to)}</td>
                  <td class="mono">${escapeHtml(edge.to_port ?? '—')}</td>
                  <td>${systemPillHtml(project, edge.system)}</td>
                  <td>${escapeHtml(edge.role ?? '—')}</td>
                  <td>${edge.ring_id ? `<span class="badge ring-badge">${escapeHtml(edge.ring_id)}</span>` : '<span class="muted">—</span>'}</td>
                  <td>${isInterface && from && to ? `${systemPillHtml(project, from.system)} → ${systemPillHtml(project, to.system)}` : '<span class="muted">—</span>'}</td>
                  <td class="mono">${escapeHtml(edge.cable_type)}</td>
                  <td class="num">${formatNumber(edge.length_m)}</td>
                  <td class="num">${typeof reserve === 'number' ? `${formatNumber(reserve)} %` : '—'}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </details>`;
}

function symbolStatusBadge(status: SymbolTableStatus): string {
  const label = status === 'ok' ? 'ok' : status === 'missing' ? 'missing' : 'unused';
  return `<span class="badge symbol-${status}">${label}</span>`;
}

function renderSymbols(project: Project, symbolRows: SymbolTableRow[], manifest: SymbolManifest | null): string {
  if (!manifest) {
    return `
      <section class="panel">
        <h2>Symbolbibliothek</h2>
        <p class="empty-warn">Kein gültiges Manifest geladen – Symbolprüfung nicht verfügbar.</p>
      </section>`;
  }
  const presentCount = manifest.symbols.filter((symbol) => symbol.status === 'present').length;
  const missingCount = manifest.symbols.filter((symbol) => symbol.status === 'missing').length;
  return `
    <details class="panel" open>
      <summary>
        <h2>Symbolbibliothek <span class="count-badge">${manifest.symbols.length}</span></h2>
      </summary>
      <p class="panel-hint">
        Manifest v${escapeHtml(manifest.version)}: ${presentCount} present, ${missingCount} missing.
      </p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Status</th><th>ID</th><th>Gewerk</th><th>Label</th><th>Klasse</th><th class="num">Verwendungen</th><th>Datei</th></tr>
          </thead>
          <tbody>
            ${symbolRows
              .map(
                (row) => `<tr class="${row.tableStatus === 'missing' ? 'row-warn' : ''}">
                  <td>${symbolStatusBadge(row.tableStatus)}</td>
                  <td class="mono">${escapeHtml(row.id)}</td>
                  <td>${row.system ? systemPillHtml(project, row.system) : '<span class="muted">—</span>'}</td>
                  <td>${escapeHtml(row.label)}</td>
                  <td class="mono">${escapeHtml(row.en81346_class ?? '—')}</td>
                  <td class="num">${row.usageCount}</td>
                  <td class="mono muted">${escapeHtml(row.file ?? '—')}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </details>`;
}

function renderBmkTable(project: Project, analysis: ProjectAnalysis): string {
  if (!analysis.resolved) return '';
  const resolved = analysis.resolved;
  const spaceIndex = buildSpaceIndex(project.spaces);
  return `
    <details class="panel">
      <summary><h2>BMK- und Tag-Auflösung <span class="count-badge">${project.nodes.length}</span></h2></summary>
      <p class="panel-hint">Die Ortskennung wird aus dem zugeordneten Raum (<code>location_id</code>) abgeleitet: Raumcode, ersatzweise Raum-ID.</p>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Gerät</th><th>Typ</th><th>Raum</th><th>Tag</th><th>Tag-Quelle</th><th>BMK</th><th>BMK-Quelle</th><th>Klasse</th></tr>
          </thead>
          <tbody>
            ${project.nodes
              .map((node) => {
                const info = resolved[node.id];
                if (!info) return '';
                const bmkText = `=${info.bmk.function}+${info.bmk.location}-${info.bmk.product}`;
                const space = spaceIndex.byId.get(node.location_id);
                const room = space ? `${spacePathLabel(space, spaceIndex.byId)} (${spaceLocationLabel(space)})` : node.location_id;
                return `<tr>
                  <td class="mono">${escapeHtml(node.id)}</td>
                  <td>${escapeHtml(node.type)}</td>
                  <td>${escapeHtml(room)}</td>
                  <td class="mono">${escapeHtml(info.tag)}</td>
                  <td><span class="badge ${info.tagSource === 'derived' ? 'source-derived' : 'source-explicit'}">${info.tagSource === 'derived' ? 'abgeleitet' : 'explizit'}</span></td>
                  <td class="mono">${escapeHtml(bmkText)}</td>
                  <td><span class="badge ${info.bmkSource === 'explicit' ? 'source-explicit' : 'source-derived'}">${info.bmkSource === 'explicit' ? 'explizit' : info.bmkSource === 'mixed' ? 'gemischt' : 'abgeleitet'}</span></td>
                  <td class="mono">${escapeHtml(info.expectedClass ?? '—')}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </details>`;
}

export function renderDashboard(root: HTMLElement, model: DashboardModel): void {
  const { analysis, manifest, manifestError, symbolRows } = model;
  const counts = countBySeverity(analysis.issues);
  const project = analysis.project;

  root.innerHTML = `
    <div class="page-shell">
      <header class="app-header">
        <div>
          <p class="eyebrow">Meilenstein 3 · Daten &amp; Prüfung (Schema v2)</p>
          <h1>TGA-Schema-Explorer</h1>
          <p class="subtitle">Attributierte Gebäudestrukturen · getrennte Raum- und Technikhierarchie · Gewerke mit Schnittstellen · lokal im Browser</p>
        </div>
        <span class="offline-badge">lokal / offline</span>
      </header>

      ${
        manifestError
          ? `<div class="alert alert-warn"><strong>Manifest-Hinweis:</strong> ${escapeHtml(manifestError)}</div>`
          : ''
      }

      <section class="panel status-panel ${analysis.valid ? 'status-valid' : 'status-invalid'}">
        <div class="status-headline">
          <span class="status-icon">${analysis.valid ? '✓' : '!'}</span>
          <div>
            <h2>${analysis.valid ? 'Beispieldatensatz gültig' : 'Validierung fehlgeschlagen'}</h2>
            <p>
              ${analysis.valid
                ? `Projekt „${escapeHtml(project?.meta.project ?? '')}“ · Version ${escapeHtml(project?.meta.version ?? '')} · Stand ${escapeHtml(project?.meta.updated_at ?? '')}`
                : 'Bitte die gemeldeten Fehler beheben.'}
            </p>
          </div>
          <div class="issue-counts">
            <span class="badge severity-error">${counts.error} Fehler</span>
            <span class="badge severity-warning">${counts.warning} Warnungen</span>
            <span class="badge severity-info">${counts.info} Hinweise</span>
          </div>
        </div>
        ${project?.meta.description ? `<p class="panel-hint">${escapeHtml(project.meta.description)}</p>` : ''}
        ${renderIssues(analysis.issues)}
      </section>

      ${
        project
          ? `
            ${renderStats(project, symbolRows)}

            <section class="panel">
              <h2>Raumhierarchie <span class="count-badge">${project.spaces.length} Räume/Strukturen</span></h2>
              <p class="panel-hint">
                Getrennt von der Technik: <code>spaces</code> bilden Gebäude → Geschoss → Raum über <code>parent_id</code>.
                Geräte tragen ihren Raum über <code>location_id</code>.
              </p>
              <div class="tree-wrap">${renderSpaceTree(project)}</div>
            </section>

            <section class="panel">
              <h2>Technische Struktur je Gewerk <span class="count-badge">${project.nodes.length} Geräte</span></h2>
              <p class="panel-hint">
                Jedes Gewerk bildet eine eigene technische Hierarchie (<code>parent_id</code> nur innerhalb desselben Gewerks).
                <span class="mini-tag">auto</span> kennzeichnet aus dem Raum abgeleitete Tags.
              </p>
              ${renderTechnicalTrees(project, analysis)}
            </section>

            ${renderEdges(project)}
            ${renderSymbols(project, symbolRows, manifest)}
            ${renderBmkTable(project, analysis)}
          `
          : ''
      }

      <footer class="app-footer">
        <span>Datenbasis: <code>src/data/examples/project.yaml</code> · Schema: JSON Schema 2020-12 (Version 2.0)</span>
        <span>Keine externen Schriften, Skripte oder CDNs</span>
      </footer>
    </div>`;

  document.title = project
    ? `TGA-Schema-Explorer · ${project.meta.project}`
    : 'TGA-Schema-Explorer';
}
