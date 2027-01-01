import './diagram.css';
import { formatBmkTag, resolveNodeBmk } from '../domain/bmk';
import { baseNodeSymbol, isDistributionType, resolveProjectDefinitions } from '../domain/definitions';
import { getClassLabel, getExpectedPortClass } from '../domain/en81346';
import { buildSpaceIndex, spaceDisplayName, spacePathLabel } from '../domain/spaces';
import type { SymbolEntry, SymbolManifest } from '../domain/symbols';
import type {
  Edge,
  NodeType,
  Port,
  Project,
  ProjectNode,
  Space,
  System,
} from '../domain/types';
import type { ProjectAnalysis } from '../domain/validation';
import { escapeAttribute, escapeHtml, formatDecimal } from '../render/escape';
import {
  computeDiagramLayout,
  createDefaultFilters,
  portDisplayText,
  roleLabel,
  type DiagramFilters,
  type DiagramLayout,
  type DiagramLayoutOptions,
  type DirectionSetting,
  type LayoutMode,
  type PortDetail,
  type ViewMode,
} from '../render/layout';
import { renderDiagramViewport, renderSymbolSlot, type DiagramSelection, type ViewportTransform } from '../render/svg';
import { systemStyleFor } from '../render/palette';
import { fitLayoutToCanvas, MIN_ZOOM } from '../render/viewport';
import {
  effectiveSymbolId,
  resolveSymbolDisplay,
  symbolOverrideKey,
  type SymbolAssetStore,
  type SymbolDisplay,
} from '../render/symbols';
import { systemCssClass, systemPillHtml } from './system-pill';

export interface DiagramAppContext {
  analysis: ProjectAnalysis;
  manifest: SymbolManifest | null;
  manifestIndex: Map<string, SymbolEntry>;
  symbolStore: SymbolAssetStore;
  manifestError: string | null;
  initialView: ViewMode;
  initialSystem: System;
  onShowDiagnostics: () => void;
}

interface AppState {
  viewMode: ViewMode;
  system: System;
  filters: DiagramFilters;
  collapsed: Set<string>;
  portDetail: PortDetail;
  layoutMode: LayoutMode;
  direction: DirectionSetting;
  showInterfaces: boolean;
  showCables: boolean;
  showSymbols: boolean;
  showEdgeLabels: boolean;
  overrides: Map<string, string | null>;
  selection: DiagramSelection | null;
  viewport: ViewportTransform;
}

const MAX_ZOOM = 3.5;
const LAYOUT_OPTIONS: Array<[LayoutMode, string]> = [
  ['aspect2d', 'Fläche 2D'],
  ['elk', 'Klassisch (ELK)'],
];
const DIRECTION_OPTIONS: Array<[DirectionSetting, string]> = [
  ['auto', 'Auto'],
  ['DOWN', '↓ Vertikal'],
  ['RIGHT', '→ Horizontal'],
];
const PORT_DETAIL_OPTIONS: Array<[PortDetail, string]> = [
  ['full', 'Voll'],
  ['dot', 'Punkt'],
  ['hidden', 'Aus'],
];
const PORT_DIRECTION_LABELS: Record<Port['direction'], string> = {
  in: 'eingehend',
  out: 'ausgehend',
  inout: 'bidirektional',
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatAttrValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return Number.isFinite(value) ? formatDecimal(value, 4) : String(value);
  if (typeof value === 'boolean') return value ? 'ja' : 'nein';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function attrSection(attrs: Record<string, unknown> | undefined, title: string): string {
  if (!attrs) return '';
  const entries = Object.entries(attrs).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return '';
  return `<section class="inspector-section">
    <h3 class="inspector-section-title">${escapeHtml(title)} <span class="count-badge">${entries.length}</span></h3>
    <dl class="prop-list prop-list--compact">
      ${entries
        .map(
          ([key, value]) =>
            `<div class="prop-row"><dt class="mono">${escapeHtml(key)}</dt><dd>${escapeHtml(formatAttrValue(value))}</dd></div>`,
        )
        .join('')}
    </dl>
  </section>`;
}

export function mountDiagramApp(root: HTMLElement, context: DiagramAppContext): () => void {
  const maybeProject = context.analysis.project;
  if (!maybeProject) {
    root.innerHTML = `<div class="diagram-fatal">
      <h1>Kein gültiges Projekt geladen</h1>
      <p>Das Diagramm kann erst gerendert werden, wenn die Datenprüfung fehlerfrei ist.</p>
      <button type="button" class="btn btn-primary" id="fatal-diagnostics">Daten &amp; Prüfung öffnen</button>
    </div>`;
    root.querySelector('#fatal-diagnostics')?.addEventListener('click', context.onShowDiagnostics);
    return () => undefined;
  }
  const project: Project = maybeProject;
  const defs = resolveProjectDefinitions(project);
  const systemDefs = defs.systems;
  const isKnownSystem = (system: string): boolean => defs.systemById.has(system);
  const systemLabel = (system: string): string => defs.systemById.get(system)?.label?.trim() || system;
  const typeLabel = (type: string): string => defs.nodeTypeById.get(type)?.label?.trim() || type;
  const systemPill = (system: string | null | undefined): string => systemPillHtml(project, system);

  const { manifest, manifestIndex, symbolStore, analysis } = context;

  // ---------------------------------------------------------------------------
  // Statische Projektindizes (Raumhierarchie getrennt von Technik-Hierarchie)

  const spaceIndex = buildSpaceIndex(project.spaces);
  const spaceById = spaceIndex.byId;
  const floorSpaces = project.spaces.filter((space) => space.kind === 'floor');

  const nodeById = new Map<string, ProjectNode>();
  for (const node of project.nodes) {
    if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  }
  // Technische Kinder nur innerhalb desselben Gewerkes.
  const childrenByParent = new Map<string, string[]>();
  for (const node of project.nodes) {
    if (!node.parent_id || node.parent_id === node.id) continue;
    const parent = nodeById.get(node.parent_id);
    if (parent && parent.system === node.system) {
      const list = childrenByParent.get(node.parent_id) ?? [];
      list.push(node.id);
      childrenByParent.set(node.parent_id, list);
    }
  }
  const childrenOf = (nodeId: string): string[] => {
    const node = nodeById.get(nodeId);
    if (!node) return [];
    return (childrenByParent.get(nodeId) ?? []).filter((childId) => nodeById.get(childId)?.system === node.system);
  };
  const hasChildren = (nodeId: string): boolean => childrenOf(nodeId).length > 0;
  const descendantMemo = new Map<string, number>();
  const descendantCount = (nodeId: string): number => {
    const cached = descendantMemo.get(nodeId);
    if (cached !== undefined) return cached;
    let count = 0;
    for (const childId of childrenOf(nodeId)) {
      count += 1 + descendantCount(childId);
    }
    descendantMemo.set(nodeId, count);
    return count;
  };
  const collapsibleIds = new Set(project.nodes.filter((node) => hasChildren(node.id)).map((node) => node.id));
  const distributorIdsBySystem = new Map<System, string[]>();
  for (const node of project.nodes) {
    if (isDistributionType(defs, node.type) && hasChildren(node.id)) {
      const list = distributorIdsBySystem.get(node.system) ?? [];
      list.push(node.id);
      distributorIdsBySystem.set(node.system, list);
    }
  }

  const systemCounts: Record<System, number> = Object.fromEntries(
    systemDefs.map((system) => [system.id, 0]),
  );
  const typeCounts = new Map<NodeType, number>();
  for (const node of project.nodes) {
    systemCounts[node.system] = (systemCounts[node.system] ?? 0) + 1;
    typeCounts.set(node.type, (typeCounts.get(node.type) ?? 0) + 1);
  }
  const edgeCountBySystem: Record<System, number> = Object.fromEntries(
    systemDefs.map((system) => [system.id, 0]),
  );
  const interfaceEdges: Edge[] = [];
  for (const edge of project.edges) {
    edgeCountBySystem[edge.system] = (edgeCountBySystem[edge.system] ?? 0) + 1;
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    if (from && to && from.system !== to.system) interfaceEdges.push(edge);
  }
  const ringIds = new Set(project.edges.map((edge) => edge.ring_id).filter((id): id is string => Boolean(id)));

  function floorOfRoom(room: Space): Space | null {
    const seen = new Set<string>([room.id]);
    let current: Space | undefined = room;
    while (current) {
      if (current.kind === 'floor') return current;
      const parentId: string | undefined = current.parent_id;
      if (!parentId || seen.has(parentId)) return null;
      seen.add(parentId);
      current = spaceById.get(parentId);
    }
    return null;
  }
  const floorDeviceCounts = new Map<string, number>();
  for (const node of nodeById.values()) {
    const room = spaceById.get(node.location_id);
    const floor = room ? floorOfRoom(room) : null;
    if (floor) floorDeviceCounts.set(floor.id, (floorDeviceCounts.get(floor.id) ?? 0) + 1);
  }

  const state: AppState = {
    viewMode: context.initialView,
    system: isKnownSystem(context.initialSystem)
      ? context.initialSystem
      : (systemDefs[0]?.id ?? ''),
    filters: createDefaultFilters(project),
    collapsed: new Set<string>(),
    portDetail: 'full',
    layoutMode: 'aspect2d',
    direction: 'auto',
    showInterfaces: false,
    showCables: false,
    showSymbols: true,
    showEdgeLabels: true,
    overrides: new Map<string, string | null>(),
    selection: null,
    viewport: { x: 0, y: 0, scale: 1 },
  };

  let layout: DiagramLayout | null = null;
  let layoutKey = '';
  let layoutToken = 0;
  let layoutPending = false;
  let layoutError: string | null = null;
  let viewTouched = false;
  let fitFull = false;
  let suppressClickUntil = 0;
  let pendingSelection: DiagramSelection | null = null;
  // Eigene Doppelklick-Erkennung: Ein Klick auf einen Knoten rendert das SVG neu
  // (Auswahlring), daher würde der Browser ein natives `dblclick` auf dem
  // ersetzten Zielknoten nicht mehr auslösen.
  let lastNodeClick: { nodeId: string; time: number } | null = null;

  // ---------------------------------------------------------------------------
  // Shell

  root.innerHTML = `
    <div class="diagram-app" data-view="${state.viewMode}" data-system="${escapeAttribute(state.system)}">
      <header class="diagram-topbar">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">TGA</span>
          <div class="brand-text">
            <strong>TGA-Schema-Explorer</strong>
            <span>Meilenstein 3 · Gewerke- &amp; Ortsansichten</span>
          </div>
        </div>
        <div class="topbar-project">
          <span class="topbar-project-name">${escapeHtml(project.meta.project)}</span>
          <span class="topbar-project-meta">Version ${escapeHtml(project.meta.version)} · Stand ${escapeHtml(project.meta.updated_at)}</span>
        </div>
        <div class="topbar-actions">
          <div class="view-switch" role="group" aria-label="Ansicht wählen">
            <button type="button" class="view-btn" id="btn-view-technik" data-action="switch-view" data-value="technik">Technik</button>
            <button type="button" class="view-btn" id="btn-view-ort" data-action="switch-view" data-value="ort">Ort</button>
          </div>
          <div class="view-switch" role="group" aria-label="Werkzeuge">
            <a class="view-btn" href="#editor">Editor</a>
            <a class="view-btn" href="#symbole">Symbole</a>
            <a class="view-btn" href="#berichte">Berichte</a>
          </div>
          <span class="validation-badge" id="topbar-validation"></span>
          <button type="button" class="btn btn-ghost" id="btn-diagnostics">Daten &amp; Prüfung</button>
        </div>
      </header>
      <div class="diagram-workspace">
        <aside class="diagram-sidebar" id="diagram-sidebar" aria-label="Filter und Ansicht"></aside>
        <main class="diagram-main">
          <div class="system-tabs" id="system-tabs" role="tablist" aria-label="Gewerk wählen"></div>
          <div class="diagram-canvas-wrap" id="diagram-canvas-wrap">
            <div class="diagram-canvas" id="diagram-canvas">
              <svg id="diagram-svg" class="diagram-svg" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Strukturdiagramm des Projekts"></svg>
              <div class="canvas-overlay" id="diagram-overlay" aria-live="polite"></div>
              <div class="canvas-hint" id="canvas-hint"></div>
              <div class="zoom-controls" id="zoom-controls" role="group" aria-label="Zoomsteuerung">
                <button type="button" data-action="zoom-out" title="Verkleinern" aria-label="Verkleinern">−</button>
                <span class="zoom-level" id="zoom-level">100 %</span>
                <button type="button" data-action="zoom-in" title="Vergrößern" aria-label="Vergrößern">+</button>
                <span class="zoom-divider" aria-hidden="true"></span>
                <button type="button" class="zoom-text" data-action="zoom-fit" title="Gesamtes Diagramm einpassen">Einpassen</button>
                <button type="button" class="zoom-text" data-action="zoom-reset" title="Originalgröße (100 %)">1:1</button>
              </div>
            </div>
          </div>
          <footer class="canvas-status" id="canvas-status"></footer>
        </main>
        <aside class="diagram-inspector" id="diagram-inspector" aria-label="Inspektor"></aside>
      </div>
    </div>`;

  const $ = <T extends Element>(selector: string): T | null => root.querySelector<T>(selector);
  const appEl = root.querySelector<HTMLElement>('.diagram-app')!;
  const sidebar = root.querySelector<HTMLElement>('#diagram-sidebar')!;
  const inspector = root.querySelector<HTMLElement>('#diagram-inspector')!;
  const systemTabs = root.querySelector<HTMLElement>('#system-tabs')!;
  const canvasWrap = root.querySelector<HTMLElement>('#diagram-canvas-wrap')!;
  const canvas = root.querySelector<HTMLElement>('#diagram-canvas')!;
  const svg = root.querySelector<SVGSVGElement>('#diagram-svg')!;
  const overlay = root.querySelector<HTMLElement>('#diagram-overlay')!;
  const zoomControls = root.querySelector<HTMLElement>('#zoom-controls')!;
  const topbar = root.querySelector<HTMLElement>('.diagram-topbar')!;
  const hintEl = root.querySelector<HTMLElement>('#canvas-hint')!;
  let viewportEl: SVGGElement | null = null;

  function syncHash(): void {
    const hash = state.viewMode === 'ort' ? '#ort' : `#technik/${state.system}`;
    if (window.location.hash !== hash) {
      try {
        window.history.replaceState(null, '', hash);
      } catch {
        window.location.hash = hash;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Topbar

  const issues = analysis.issues;
  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const warningCount = issues.filter((issue) => issue.severity === 'warning').length;
  const infoCount = issues.filter((issue) => issue.severity === 'info').length;
  const validationBadge = $<HTMLElement>('#topbar-validation');
  if (validationBadge) {
    const valid = analysis.valid && errorCount === 0;
    validationBadge.className = `validation-badge ${valid ? 'is-valid' : 'is-invalid'}`;
    validationBadge.innerHTML = valid
      ? `✓ Daten gültig${warningCount + infoCount > 0 ? ` · ${warningCount + infoCount} Hinweise` : ''}`
      : `✕ ${errorCount} Fehler`;
    validationBadge.title = valid
      ? 'Schema- und semantische Prüfung ohne Fehler. Details unter „Daten & Prüfung“.'
      : 'Es liegen Validierungsfehler vor.';
  }
  $<HTMLButtonElement>('#btn-diagnostics')?.addEventListener('click', context.onShowDiagnostics);

  topbar.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const actionElement = target?.closest?.('[data-action]');
    if (actionElement) handleAction(actionElement.getAttribute('data-action') ?? '', actionElement);
  });

  systemTabs.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const tab = target?.closest?.('[data-system-tab]');
    const system = tab?.getAttribute('data-system-tab');
    if (system && isKnownSystem(system)) switchSystem(system);
  });

  function paintTopbar(): void {
    appEl.dataset.view = state.viewMode;
    appEl.dataset.system = state.system;
    $<HTMLButtonElement>('#btn-view-technik')?.classList.toggle('is-active', state.viewMode === 'technik');
    $<HTMLButtonElement>('#btn-view-ort')?.classList.toggle('is-active', state.viewMode === 'ort');
    $<HTMLButtonElement>('#btn-view-technik')?.setAttribute('aria-pressed', String(state.viewMode === 'technik'));
    $<HTMLButtonElement>('#btn-view-ort')?.setAttribute('aria-pressed', String(state.viewMode === 'ort'));
    hintEl.textContent =
      state.viewMode === 'technik'
        ? 'Ziehen: verschieben · Mausrad: zoomen · Klick: auswählen · Doppelklick auf Verteiler: zu-/aufklappen · Schnittstellen-Chip: Gewerk wechseln'
        : 'Ortsansicht: Gebäude › Geschoss › Raum · Ziehen: verschieben · Mausrad: zoomen · Klick: Gerät auswählen';
  }

  function paintSystemTabs(): void {
    systemTabs.classList.toggle('is-hidden', state.viewMode !== 'technik');
    systemTabs.innerHTML = systemDefs
      .map((def) => {
        const system = def.id;
        const active = state.system === system;
        const outgoing = new Set<string>();
        for (const edge of interfaceEdges) {
          const from = nodeById.get(edge.from);
          const to = nodeById.get(edge.to);
          if (from?.system === system && to && to.system !== system) {
            outgoing.add(`→ ${systemLabel(to.system)}`);
          }
        }
        const note =
          outgoing.size > 0 ? `Schnittstellen ${[...outgoing].sort().join(' · ')}` : 'eigenständiges Gewerk';
        return `<button type="button" role="tab" class="system-tab ${systemCssClass(system)}${active ? ' is-active' : ''}" data-system-tab="${escapeAttribute(system)}" aria-selected="${active}" title="${escapeAttribute(`${system} · ${def.label || system}`)}" style="${systemStyleFor(def)}">
        <span class="system-tab-name">${escapeHtml(def.label || system)}</span>
        <span class="system-tab-count">${systemCounts[system] ?? 0} Geräte · ${edgeCountBySystem[system] ?? 0} Kabel</span>
        <span class="system-tab-note">${escapeHtml(note)}</span>
      </button>`;
      })
      .join('');
  }

  // ---------------------------------------------------------------------------
  // Symbol-Auflösung für UI

  function displayForNode(node: ProjectNode): SymbolDisplay {
    const key = symbolOverrideKey('node', node.id);
    return resolveSymbolDisplay(
      {
        symbolId: effectiveSymbolId(key, baseNodeSymbol(node, defs) ?? undefined, state.overrides),
        expectedClass: analysis.resolved?.[node.id]?.expectedClass ?? null,
        fallbackLabel: node.type,
      },
      manifestIndex,
      symbolStore,
    );
  }

  function displayForPort(node: ProjectNode, port: Port): SymbolDisplay {
    const key = symbolOverrideKey('port', node.id, port.id);
    return resolveSymbolDisplay(
      {
        symbolId: effectiveSymbolId(key, port.symbol, state.overrides),
        expectedClass: getExpectedPortClass(port.device_type),
        fallbackLabel: port.device_type,
      },
      manifestIndex,
      symbolStore,
    );
  }

  function collectPlaceholderStats(): { usages: number; ids: Set<string> } {
    let usages = 0;
    const ids = new Set<string>();
    for (const node of project.nodes) {
      const nodeDisplay = displayForNode(node);
      if (nodeDisplay.symbolId && nodeDisplay.status === 'placeholder') {
        usages += 1;
        ids.add(nodeDisplay.symbolId);
      }
      for (const port of node.ports ?? []) {
        const portDisplay = displayForPort(node, port);
        if (portDisplay.symbolId && portDisplay.status === 'placeholder') {
          usages += 1;
          ids.add(portDisplay.symbolId);
        }
      }
    }
    return { usages, ids };
  }

  // ---------------------------------------------------------------------------
  // Layout

  function canvasAspect(): number {
    const rect = canvasWrap.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return rect.width / rect.height;
    return 1.6;
  }

  function currentLayoutOptions(): DiagramLayoutOptions {
    return {
      viewMode: state.viewMode,
      system: state.system,
      filters: state.filters,
      collapsed: state.collapsed,
      portDetail: state.portDetail,
      layoutMode: state.layoutMode,
      direction: state.direction,
      showInterfaces: state.showInterfaces,
      showCables: state.showCables,
      showEdgeLabels: state.showEdgeLabels,
      canvasAspect: canvasAspect(),
    };
  }

  function currentLayoutKey(options: DiagramLayoutOptions): string {
    const aspectDependent =
      options.layoutMode === 'aspect2d' && options.viewMode === 'technik'
        ? true
        : options.direction === 'auto' || options.viewMode === 'ort';
    const aspectKey = aspectDependent ? Math.round(options.canvasAspect * 20) / 20 : 0;
    return JSON.stringify({
      viewMode: options.viewMode,
      layoutMode: options.viewMode === 'technik' ? options.layoutMode : null,
      system: options.viewMode === 'technik' ? options.system : '',
      types: options.filters.types,
      systems: options.viewMode === 'ort' ? options.filters.systems : null,
      floors: options.viewMode === 'ort' ? options.filters.floors : null,
      collapsed: options.viewMode === 'technik' ? Array.from(options.collapsed).sort() : null,
      portDetail: options.portDetail,
      direction: options.layoutMode === 'elk' ? options.direction : null,
      showInterfaces: options.showInterfaces,
      showCables: options.showCables,
      showEdgeLabels: options.viewMode === 'technik' ? options.showEdgeLabels : false,
      aspectKey,
    });
  }

  function refreshLayout(force = false): void {
    const options = currentLayoutOptions();
    const key = currentLayoutKey(options);
    if (!force && key === layoutKey && layout) {
      paint();
      return;
    }
    const token = ++layoutToken;
    layoutPending = true;
    if (!layout) paintOverlay();
    computeDiagramLayout(project, options)
      .then((result) => {
        if (token !== layoutToken) return;
        layout = result;
        layoutKey = key;
        layoutError = null;
        layoutPending = false;
        viewTouched = false;
        fitFull = false;
        if (pendingSelection) {
          if (pendingSelection.kind === 'node' && layout.visibleNodeIds.has(pendingSelection.nodeId)) {
            state.selection = pendingSelection;
            fitToCanvas(false);
            focusSelection(state.selection);
            pendingSelection = null;
          } else if (pendingSelection.kind === 'node') {
            pendingSelection = null;
          } else {
            pendingSelection = null;
          }
        } else {
          fitToCanvas(false);
        }
        paint();
      })
      .catch((error: unknown) => {
        if (token !== layoutToken) return;
        layout = null;
        layoutKey = key;
        layoutError = error instanceof Error ? error.message : String(error);
        layoutPending = false;
        paint();
      });
  }

  function fitToCanvas(full: boolean): void {
    if (!layout || layout.nodes.length === 0) {
      state.viewport = { x: 0, y: 0, scale: 1 };
      return;
    }
    const rect = canvasWrap.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : 900;
    const height = rect.height > 0 ? rect.height : 640;
    state.viewport = fitLayoutToCanvas(layout, width, height, full);
  }

  function applyViewportTransform(): void {
    if (viewportEl) {
      viewportEl.setAttribute(
        'transform',
        `translate(${state.viewport.x.toFixed(2)} ${state.viewport.y.toFixed(2)}) scale(${state.viewport.scale.toFixed(4)})`,
      );
    }
    const zoomLabel = $<HTMLElement>('#zoom-level');
    if (zoomLabel) zoomLabel.textContent = `${Math.round(state.viewport.scale * 100)} %`;
  }

  function zoomAt(px: number, py: number, factor: number): void {
    const previous = state.viewport;
    const nextScale = clamp(previous.scale * factor, MIN_ZOOM, MAX_ZOOM);
    const worldX = (px - previous.x) / previous.scale;
    const worldY = (py - previous.y) / previous.scale;
    state.viewport = {
      scale: nextScale,
      x: px - worldX * nextScale,
      y: py - worldY * nextScale,
    };
    viewTouched = true;
    applyViewportTransform();
  }

  function zoomByFactor(factor: number): void {
    const rect = canvasWrap.getBoundingClientRect();
    zoomAt(rect.width / 2, rect.height / 2, factor);
  }

  function zoomToScale(scale: number): void {
    const rect = canvasWrap.getBoundingClientRect();
    const previous = state.viewport;
    zoomAt(rect.width / 2, rect.height / 2, clamp(scale, MIN_ZOOM, MAX_ZOOM) / previous.scale);
  }

  // ---------------------------------------------------------------------------
  // Auswahl & Aktionen

  function validateSelection(): void {
    if (!state.selection) return;
    const selection = state.selection;
    if (selection.kind === 'node') {
      if (!layout?.visibleNodeIds.has(selection.nodeId)) state.selection = null;
    } else if (selection.kind === 'port') {
      if (!layout?.ports.has(`${selection.nodeId}:${selection.portId}`)) state.selection = null;
    } else if (!layout?.visibleEdgeIds.has(selection.edgeId)) {
      state.selection = null;
    }
  }

  function select(selection: DiagramSelection | null): void {
    state.selection = selection;
    paint();
  }

  /** Holt eine über den Inspektor ausgewählte Entität ins Blickfeld, falls sie außerhalb liegt. */
  function focusSelection(selection: DiagramSelection | null): void {
    if (!selection || !layout) return;
    let point: { x: number; y: number } | null = null;
    if (selection.kind === 'node') {
      const node = layout.nodes.find((candidate) => candidate.id === selection.nodeId);
      if (node) point = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
    } else if (selection.kind === 'port') {
      const port = layout.ports.get(`${selection.nodeId}:${selection.portId}`);
      if (port) point = { x: port.x + port.width / 2, y: port.y + port.height / 2 };
    } else {
      const edge = layout.edges.find((candidate) => candidate.id === selection.edgeId);
      if (edge && edge.points.length > 0) {
        const first = edge.points[0]!;
        const last = edge.points[edge.points.length - 1]!;
        point = { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 };
      }
    }
    if (!point) return;
    const rect = canvasWrap.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const scale = state.viewport.scale;
    const screenX = state.viewport.x + point.x * scale;
    const screenY = state.viewport.y + point.y * scale;
    const margin = 44;
    if (screenX < margin || screenY < margin || screenX > rect.width - margin || screenY > rect.height - margin) {
      state.viewport = {
        scale,
        x: rect.width / 2 - point.x * scale,
        y: rect.height / 2 - point.y * scale,
      };
      viewTouched = true;
      applyViewportTransform();
    }
  }

  function switchView(viewMode: ViewMode): void {
    if (viewMode === state.viewMode) return;
    state.viewMode = viewMode;
    state.selection = null;
    pendingSelection = null;
    lastNodeClick = null;
    syncHash();
    refreshLayout(true);
  }

  function switchSystem(system: System): void {
    if (!isKnownSystem(system)) return;
    if (state.system === system && state.viewMode === 'technik') return;
    state.system = system;
    state.viewMode = 'technik';
    state.selection = null;
    lastNodeClick = null;
    syncHash();
    refreshLayout(true);
  }

  function goToNode(nodeId: string, system: System, options: { pending?: boolean } = {}): void {
    if (state.viewMode !== 'technik' || state.system !== system) {
      pendingSelection = { kind: 'node', nodeId };
      if (state.system === system && state.viewMode !== 'technik') {
        state.viewMode = 'technik';
        state.selection = null;
        syncHash();
        refreshLayout(true);
      } else {
        state.system = system;
        state.viewMode = 'technik';
        state.selection = null;
        lastNodeClick = null;
        syncHash();
        refreshLayout(true);
      }
      return;
    }
    if (layout?.visibleNodeIds.has(nodeId)) {
      state.selection = { kind: 'node', nodeId };
      paint();
      focusSelection(state.selection);
    } else {
      pendingSelection = { kind: 'node', nodeId };
      const node = nodeById.get(nodeId);
      if (node && state.filters.types[node.type] === false) {
        state.filters.types[node.type] = true;
        refreshLayout(true);
      } else {
        pendingSelection = null;
      }
      void options;
    }
  }

  function toggleCollapse(nodeId: string): void {
    if (!collapsibleIds.has(nodeId)) return;
    if (state.collapsed.has(nodeId)) state.collapsed.delete(nodeId);
    else state.collapsed.add(nodeId);
    refreshLayout();
  }

  function resetView(): void {
    state.filters = createDefaultFilters(project);
    state.collapsed.clear();
    state.portDetail = 'full';
    state.layoutMode = 'aspect2d';
    state.direction = 'auto';
    state.showInterfaces = false;
    state.showCables = false;
    state.showSymbols = true;
    state.showEdgeLabels = true;
    state.overrides.clear();
    state.selection = null;
    pendingSelection = null;
    refreshLayout(true);
  }

  function collapseDistributors(): void {
    const ids = distributorIdsBySystem.get(state.system) ?? [];
    state.collapsed = new Set(ids);
    refreshLayout(true);
  }

  function handleAction(action: string, element: Element): void {
    switch (action) {
      case 'switch-view': {
        const value = element.getAttribute('data-value');
        if (value === 'technik' || value === 'ort') switchView(value);
        return;
      }
      case 'switch-system': {
        const value = element.getAttribute('data-value');
        if (value && isKnownSystem(value)) switchSystem(value);
        return;
      }
      case 'goto-node': {
        const nodeId = element.getAttribute('data-node-id');
        const system = element.getAttribute('data-system');
        if (nodeId && system && isKnownSystem(system)) goToNode(nodeId, system);
        return;
      }
      case 'port-detail': {
        const value = element.getAttribute('data-value') as PortDetail | null;
        if (value && value !== state.portDetail && ['full', 'dot', 'hidden'].includes(value)) {
          state.portDetail = value;
          refreshLayout();
        }
        return;
      }
      case 'layout-mode': {
        const value = element.getAttribute('data-value') as LayoutMode | null;
        if (value && value !== state.layoutMode && (value === 'aspect2d' || value === 'elk')) {
          state.layoutMode = value;
          refreshLayout(true);
        }
        return;
      }
      case 'direction': {
        const value = element.getAttribute('data-value') as DirectionSetting | null;
        if (value && value !== state.direction && ['auto', 'DOWN', 'RIGHT'].includes(value)) {
          state.direction = value;
          refreshLayout();
        }
        return;
      }
      case 'collapse-distributors':
        collapseDistributors();
        return;
      case 'expand-all':
        if (state.collapsed.size > 0) {
          state.collapsed.clear();
          refreshLayout(true);
        }
        return;
      case 'reset-view':
        resetView();
        return;
      case 'toggle-collapse': {
        const nodeId = element.getAttribute('data-node-id');
        if (nodeId) toggleCollapse(nodeId);
        return;
      }
      case 'clear-selection':
        select(null);
        return;
      case 'select-node': {
        const nodeId = element.getAttribute('data-node-id');
        if (nodeId && layout?.visibleNodeIds.has(nodeId)) {
          select({ kind: 'node', nodeId });
          focusSelection(state.selection);
        }
        return;
      }
      case 'select-port': {
        const nodeId = element.getAttribute('data-node-id');
        const portId = element.getAttribute('data-port-id');
        if (nodeId && portId && layout?.ports.has(`${nodeId}:${portId}`)) {
          select({ kind: 'port', nodeId, portId });
          focusSelection(state.selection);
        }
        return;
      }
      case 'select-edge': {
        const edgeId = element.getAttribute('data-edge-id');
        if (edgeId && layout?.visibleEdgeIds.has(edgeId)) {
          select({ kind: 'edge', edgeId });
          focusSelection(state.selection);
        }
        return;
      }
      case 'reset-symbol': {
        const key = element.getAttribute('data-symbol-key');
        if (key && state.overrides.delete(key)) paint();
        return;
      }
      case 'zoom-in':
        zoomByFactor(1.25);
        return;
      case 'zoom-out':
        zoomByFactor(0.8);
        return;
      case 'zoom-fit':
        fitFull = true;
        fitToCanvas(true);
        viewTouched = false;
        applyViewportTransform();
        return;
      case 'zoom-reset':
        zoomToScale(1);
        return;
      default:
        return;
    }
  }

  function handleSymbolSelect(selectElement: HTMLSelectElement): void {
    const key = selectElement.dataset.symbolKey;
    if (!key) return;
    const value = selectElement.value;
    const original = selectElement.dataset.symbolOriginal ?? '';
    if (value === original) {
      state.overrides.delete(key);
    } else {
      state.overrides.set(key, value === '' ? null : value);
    }
    paint();
  }

  // ---------------------------------------------------------------------------
  // Sidebar

  function checkboxRow(attributes: string, checked: boolean, content: string): string {
    return `<label class="check-row">
      <input type="checkbox" ${attributes} ${checked ? 'checked' : ''} />
      <span class="check-content">${content}</span>
    </label>`;
  }

  function segmented(
    action: string,
    current: string,
    entries: Array<[string, string]>,
    ariaLabel: string,
  ): string {
    return `<div class="segmented" role="group" aria-label="${escapeAttribute(ariaLabel)}">
      ${entries
        .map(
          ([value, label]) =>
            `<button type="button" class="seg-btn${value === current ? ' is-active' : ''}" data-action="${escapeAttribute(action)}" data-value="${escapeAttribute(value)}" aria-pressed="${value === current}">${escapeHtml(label)}</button>`,
        )
        .join('')}
    </div>`;
  }

  function paintSidebar(): void {
    const isTechnik = state.viewMode === 'technik';
    const presentTypes = [...new Set([...defs.nodeTypes.map((def) => def.id), ...project.nodes.map((node) => node.type)])].filter(
      (type) => (typeCounts.get(type) ?? 0) > 0,
    );
    const distributors = distributorIdsBySystem.get(state.system) ?? [];
    const systemsSection = isTechnik
      ? ''
      : `<div class="sidebar-heading">Filter <span class="sidebar-heading-note">blendet Geräte &amp; Kabel aus</span></div>
        <section class="control-section">
          <div class="control-label">Gewerke</div>
          ${systemDefs
            .filter((def) => (systemCounts[def.id] ?? 0) > 0)
            .map((def) =>
              checkboxRow(
                `data-filter="system" data-value="${escapeAttribute(def.id)}"`,
                state.filters.systems[def.id] !== false,
                `${systemPill(def.id)}<span class="check-count" title="Geräte">${systemCounts[def.id] ?? 0}</span>`,
              ),
            )
            .join('')}
        </section>
        ${
          floorSpaces.length > 0
            ? `<section class="control-section">
                <div class="control-label">Geschosse</div>
                ${floorSpaces
                  .map((floor) =>
                    checkboxRow(
                      `data-filter="floor" data-value="${escapeAttribute(floor.id)}"`,
                      state.filters.floors[floor.id] !== false,
                      `<span class="level-name">${escapeHtml(spaceDisplayName(floor))}</span><span class="mono check-id">${escapeHtml(floor.code?.trim() || floor.id)}</span><span class="check-count">${floorDeviceCounts.get(floor.id) ?? 0}</span>`,
                    ),
                  )
                  .join('')}
              </section>`
            : ''
        }`;

    sidebar.innerHTML = `
      <div class="sidebar-scroll">
        <div class="sidebar-heading">Ansicht <span class="sidebar-heading-note">${isTechnik ? `Gewerk ${escapeHtml(systemLabel(state.system) || '—')}` : 'Ortsansicht'}</span></div>
        <section class="control-section">
          <label class="switch-row">
            <input type="checkbox" data-toggle="symbols" ${state.showSymbols ? 'checked' : ''} />
            <span>Symbole anzeigen</span>
          </label>
          ${
            isTechnik
              ? `<label class="switch-row">
                  <input type="checkbox" data-toggle="edgeLabels" ${state.showEdgeLabels ? 'checked' : ''} />
                  <span>Kantenbeschriftung</span>
                </label>
                <label class="switch-row">
                  <input type="checkbox" data-toggle="interfaces" ${state.showInterfaces ? 'checked' : ''} />
                  <span>Schnittstellen-Overlay</span>
                </label>
                <div class="control-field">
                  <span class="control-label">Port-Details</span>
                  ${segmented('port-detail', state.portDetail, PORT_DETAIL_OPTIONS, 'Port-Detailtiefe')}
                </div>
                <div class="control-field">
                  <span class="control-label">Layout</span>
                  ${segmented('layout-mode', state.layoutMode, LAYOUT_OPTIONS, 'Layout-Modus')}
                </div>
                ${
                  state.layoutMode === 'elk'
                    ? `<div class="control-field">
                        <span class="control-label">Layout-Richtung</span>
                        ${segmented('direction', state.direction, DIRECTION_OPTIONS, 'Layout-Richtung')}
                      </div>`
                    : ''
                }`
              : `<label class="switch-row">
                  <input type="checkbox" data-toggle="cables" ${state.showCables ? 'checked' : ''} />
                  <span>Kabel anzeigen</span>
                </label>`
          }
        </section>

        ${isTechnik ? '<div class="sidebar-heading">Filter <span class="sidebar-heading-note">blendet Elementtypen aus</span></div>' : ''}
        ${systemsSection}

        <section class="control-section">
          <div class="control-label">Elementtypen</div>
          <div class="type-grid">
            ${presentTypes
              .map((type) =>
                checkboxRow(
                  `data-filter="type" data-value="${type}"`,
                  state.filters.types[type] !== false,
                  `<span class="type-chip" title="${escapeAttribute(`${type} · ${typeLabel(type)}`)}">${escapeHtml(typeLabel(type))}</span><span class="check-count">${typeCounts.get(type) ?? 0}</span>`,
                ),
              )
              .join('')}
          </div>
        </section>

        ${
          isTechnik
            ? `<div class="sidebar-heading">Gruppen</div>
              <section class="control-section">
                <div class="button-stack">
                  <button type="button" class="btn btn-small" data-action="collapse-distributors" ${distributors.length === 0 ? 'disabled' : ''}>Verteiler zuklappen</button>
                  <button type="button" class="btn btn-small" data-action="expand-all" ${state.collapsed.size === 0 ? 'disabled' : ''}>Alles aufklappen</button>
                  <button type="button" class="btn btn-small btn-link" data-action="reset-view">Filter &amp; Ansicht zurücksetzen</button>
                </div>
              </section>`
            : `<div class="sidebar-heading">Ansicht</div>
              <section class="control-section">
                <div class="button-stack">
                  <button type="button" class="btn btn-small btn-link" data-action="reset-view">Filter &amp; Ansicht zurücksetzen</button>
                </div>
              </section>`
        }

        ${
          context.manifestError
            ? `<div class="sidebar-warning"><strong>Manifest nicht geladen:</strong> ${escapeHtml(context.manifestError)}</div>`
            : ''
        }
        <p class="sidebar-footnote">Symbol IDs werden aus <code>public/symbols/manifest.json</code> geladen. Fehlende Dateien erscheinen als gestrichelter TODO-Platzhalter.</p>
      </div>`;
  }

  // ---------------------------------------------------------------------------
  // Inspector

  function symbolSectionHtml(node: ProjectNode, port?: Port): string {
    const isPort = port !== undefined;
    const key = symbolOverrideKey(isPort ? 'port' : 'node', node.id, port?.id);
    const original = isPort ? port?.symbol : (baseNodeSymbol(node, defs) ?? undefined);
    const effective = effectiveSymbolId(key, original, state.overrides);
    const expectedClass = isPort ? getExpectedPortClass(port.device_type) : (analysis.resolved?.[node.id]?.expectedClass ?? null);
    const fallbackLabel = isPort ? port.device_type : node.type;
    const display = resolveSymbolDisplay(
      { symbolId: effective, expectedClass, fallbackLabel },
      manifestIndex,
      symbolStore,
    );
    const entry = display.symbolId ? manifestIndex.get(display.symbolId) : undefined;
    const overrideActive = state.overrides.has(key);
    const entries = manifest?.symbols ?? [];
    const hasManifest = entries.length > 0;

    const meta: string[] = [];
    if (display.symbolId) meta.push(`ID: ${display.symbolId}`);
    if (entry) {
      meta.push(`Klasse -${entry.en81346_class} (${getClassLabel(entry.en81346_class) ?? 'unbekannt'})`);
      meta.push(entry.norm_ref ? `Norm-Ref: ${entry.norm_ref}` : 'Norm-Ref: nicht hinterlegt');
      meta.push(entry.file ? `Datei: ${entry.file}` : 'Datei: keine');
    }

    let selectHtml = '<p class="hint">Symbolauswahl nicht verfügbar – Manifest nicht geladen.</p>';
    if (hasManifest) {
      const known = new Set(entries.map((candidate) => candidate.id));
      const options: string[] = ['<option value="">— kein Symbol —</option>'];
      if (effective && !known.has(effective)) {
        options.push(`<option value="${escapeAttribute(effective)}" selected>${escapeHtml(effective)} (nicht im Manifest)</option>`);
      }
      for (const candidate of entries) {
        const selected = candidate.id === effective ? ' selected' : '';
        options.push(
          `<option value="${escapeAttribute(candidate.id)}"${selected}>${escapeHtml(candidate.id)} · ${escapeHtml(candidate.label)}${candidate.status === 'missing' ? ' (fehlt)' : ''}</option>`,
        );
      }
      selectHtml = `<select class="symbol-select" data-symbol-key="${escapeAttribute(key)}" data-symbol-original="${escapeAttribute(original ?? '')}" aria-label="Symbol auswählen">${options.join('')}</select>`;
    }
    const badge =
      display.status === 'asset'
        ? '<span class="badge symbol-ok">vorhanden</span>'
        : `<span class="badge symbol-missing" title="${escapeAttribute(display.title)}">TODO-Platzhalter</span>`;
    const resetHtml = overrideActive
      ? `<button type="button" class="btn btn-small" data-action="reset-symbol" data-symbol-key="${escapeAttribute(key)}">Standard wiederherstellen</button>`
      : '';

    return `<section class="inspector-section">
      <h3 class="inspector-section-title">Symbol</h3>
      <div class="symbol-block ${systemCssClass(node.system)}" style="${systemStyleFor(defs.systemById.get(node.system))}">
        <svg class="symbol-preview" width="46" height="46" viewBox="0 0 46 46" role="img" aria-label="${escapeAttribute(display.title)}">${renderSymbolSlot(display, 0, 0, 46)}</svg>
        <div class="symbol-text">
          <div class="symbol-label">${escapeHtml(display.label)}</div>
          <div class="symbol-badges">${badge}${overrideActive ? '<span class="badge badge-derived">lokal geändert</span>' : ''}</div>
          ${meta.map((line) => `<div class="symbol-meta mono">${escapeHtml(line)}</div>`).join('')}
        </div>
      </div>
      ${selectHtml}
      <div class="symbol-controls">${resetHtml}</div>
      ${
        display.status === 'placeholder'
          ? `<p class="hint hint-warn">${escapeHtml(display.title)}</p>`
          : isPort && node.symbol !== undefined
            ? '<p class="hint">Port-Symbole sind kompakte Anschluss-Icons und keine pixelgenauen Kantenanker.</p>'
            : ''
      }
    </section>`;
  }

  function attrChips(port: Port): string {
    const attrs = port.attrs;
    if (!attrs) return '';
    const entries = Object.entries(attrs).filter(([, value]) => value !== undefined);
    if (entries.length === 0) return '';
    return `<section class="inspector-section">
      <h3 class="inspector-section-title">Attribute <span class="count-badge">${entries.length}</span></h3>
      <dl class="prop-list prop-list--compact">
        ${entries
          .map(
            ([key, value]) =>
              `<div class="prop-row"><dt class="mono">${escapeHtml(key)}</dt><dd>${escapeHtml(formatAttrValue(value))}</dd></div>`,
          )
          .join('')}
      </dl>
    </section>`;
  }

  function nodeLinkHtml(nodeId: string, suffix = ''): string {
    const node = nodeById.get(nodeId);
    if (!node) return `<span class="mono">${escapeHtml(nodeId)}</span>`;
    const label = `${escapeHtml(node.id)}${node.name ? ` · ${escapeHtml(node.name)}` : ''}`;
    if (layout?.visibleNodeIds.has(nodeId)) {
      return `<button type="button" class="link-btn" data-action="select-node" data-node-id="${escapeAttribute(nodeId)}">${label}${suffix}</button>`;
    }
    if (state.viewMode === 'technik' && node.system !== state.system) {
      return `<button type="button" class="link-btn link-btn--cross" title="In Gewerk ${escapeAttribute(node.system)} wechseln" data-action="goto-node" data-node-id="${escapeAttribute(nodeId)}" data-system="${escapeAttribute(node.system)}">${label}${suffix} <span class="cross-hint">↗ ${escapeHtml(node.system)}</span></button>`;
    }
    return `<span class="link-btn is-disabled" title="Durch Filter ausgeblendet">${label}${suffix}</span>`;
  }

  function renderOverviewInspector(): string {
    const placeholderStats = collectPlaceholderStats();
    const manifestMissing =
      manifest?.symbols.filter((entry) => entry.status === 'missing').length ?? null;
    const roomCount = project.spaces.filter((space) => space.kind === 'room').length;
    const cards = [
      ['Knoten sichtbar', `${layout?.nodes.length ?? 0} / ${project.nodes.length}`],
      ['Kanten sichtbar', `${layout?.edges.length ?? 0} / ${project.edges.length}`],
      ['Ports sichtbar', `${layout?.ports.size ?? 0}`],
      ['Räume / Ringe', `${roomCount} / ${ringIds.size}`],
      ['Schnittstellen', `${interfaceEdges.length}`],
      ['Platzhalter', `${placeholderStats.usages} Verwendung${placeholderStats.usages === 1 ? '' : 'en'} · ${placeholderStats.ids.size} ID${placeholderStats.ids.size === 1 ? '' : 's'}`],
      ['Im Manifest fehlend', manifestMissing === null ? '—' : `${manifestMissing} Symbol${manifestMissing === 1 ? '' : 'e'}`],
    ];
    return `<div class="inspector-scroll">
      <div class="inspector-head">
        <span class="eyebrow-tag">Übersicht</span>
      </div>
      <h2 class="inspector-title">Projektübersicht</h2>
      <p class="inspector-id mono">${escapeHtml(project.meta.project)} · v${escapeHtml(project.meta.version)}</p>
      ${project.meta.description ? `<p class="inspector-desc">${escapeHtml(project.meta.description)}</p>` : ''}
      <section class="inspector-section">
        <div class="overview-grid overview-grid--wide">
          ${cards
            .map(
              ([label, value]) =>
                `<div class="overview-card"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`,
            )
            .join('')}
        </div>
      </section>
      <section class="inspector-section">
        <h3 class="inspector-section-title">Bedienung</h3>
        <ul class="help-list">
          <li><strong>Technik</strong>: je Gewerk eigene Ansicht (Register oben); Geräte mit Raumangabe, ohne Gebäude-Container.</li>
          <li><strong>Ort</strong>: Gebäude › Geschoss › Raum mit Geräten; Kabel optional zuschaltbar.</li>
          <li>Schnittstellen-Badges (<span class="mono">← GMA · BMZ-01</span>) oder Geisterkarten wechseln ins andere Gewerk.</li>
          <li>Klick auf <strong>Gerät, Port oder Kante</strong> öffnet Details; Doppelklick auf Verteiler klappt zu/auf.</li>
        </ul>
      </section>
      <section class="inspector-section">
        <h3 class="inspector-section-title">Gewerke-Legende</h3>
        <div class="legend-list">
          ${systemDefs
            .map(
              (def) =>
                `<span class="legend-item">${systemPill(def.id)} <span class="muted">${systemCounts[def.id] ?? 0} Geräte · ${edgeCountBySystem[def.id] ?? 0} Kabel</span></span>`,
            )
            .join('')}${systemDefs.length === 0 ? '<span class="muted">Keine Gewerke definiert.</span>' : ''}
        </div>
      </section>
      <p class="hint">Symbolzuordnungen im Inspektor gelten für diese Vorschau. Dauerhaftes Bearbeiten, Symbol-Uploads mit Manifest-Export und Reports findest du über die Navigation (Editor, Symbole, Berichte).</p>
    </div>`;
  }

  function renderNodeInspector(node: ProjectNode): string {
    const info = analysis.resolved?.[node.id];
    const room = spaceById.get(node.location_id);
    const resolved = info ?? resolveNodeBmk(node, room ?? node.location_id);
    const bmk = resolved.bmk;
    const tagSource = info?.tagSource ?? resolved.tagSource;
    const expectedClass = info?.expectedClass ?? null;
    const originalChildren = childrenOf(node.id);
    const visibleChildren = originalChildren.filter((childId) => layout?.visibleNodeIds.has(childId));
    const collapsed = state.collapsed.has(node.id);
    const bmkHtml = `<div class="bmk-box">
      <div class="bmk-tag mono">${escapeHtml(formatBmkTag(bmk))}</div>
      <div class="bmk-parts">
        <span><em>Funktion</em><b>${escapeHtml(bmk.function)}</b></span>
        <span><em>Ort</em><b>${escapeHtml(bmk.location)}</b></span>
        <span><em>Produkt</em><b>${escapeHtml(bmk.product)}</b></span>
      </div>
    </div>`;

    const rows: Array<[string, string]> = [];
    rows.push([
      'Raum',
      room
        ? `${escapeHtml(spacePathLabel(room, spaceById))} <span class="mono muted">(${escapeHtml(node.location_id)})</span>`
        : `<span class="mono">${escapeHtml(node.location_id)}</span>`,
    ]);
    if (node.parent_id) rows.push(['Übergeordnet (Technik)', nodeLinkHtml(node.parent_id)]);
    rows.push([
      'EN-81346-Klasse',
      expectedClass
        ? `<span class="mono">-${escapeHtml(expectedClass)}</span> ${escapeHtml(getClassLabel(expectedClass) ?? '')}`
        : '<span class="muted">— (nicht bestimmt)</span>',
    ]);
    rows.push([
      'Technische Kinder',
      `${originalChildren.length}${visibleChildren.length !== originalChildren.length ? ` (${visibleChildren.length} sichtbar)` : ''}`,
    ]);
    if (typeof node.power_w === 'number') rows.push(['Leistung', `${escapeHtml(formatDecimal(node.power_w, 2))} W`]);
    if (node.ports?.length) rows.push(['Ports', `${node.ports.length}`]);

    const portLinks = (node.ports ?? [])
      .map((port) => {
        const visible = layout?.ports.has(`${node.id}:${port.id}`) ?? false;
        return visible
          ? `<button type="button" class="link-chip" data-action="select-port" data-node-id="${escapeAttribute(node.id)}" data-port-id="${escapeAttribute(port.id)}"><span class="mono">${escapeHtml(port.id)}</span><span>${escapeHtml(port.device_type)}</span><span class="muted">${escapeHtml(port.label)}</span></button>`
          : `<span class="link-chip is-disabled" title="Port ist ausgeblendet oder abgeklemmt"><span class="mono">${escapeHtml(port.id)}</span><span>${escapeHtml(port.device_type)}</span></span>`;
      })
      .join('');

    const childLinks = visibleChildren.map((childId) => nodeLinkHtml(childId)).join('');

    // Schnittstellen zu anderen Gewerken
    const interfaceRows = project.edges
      .filter((edge) => {
        if (edge.from === edge.to) return false;
        const from = nodeById.get(edge.from);
        const to = nodeById.get(edge.to);
        if (!from || !to || from.system === to.system) return false;
        return edge.from === node.id || edge.to === node.id;
      })
      .map((edge) => {
        const outgoing = edge.from === node.id;
        const otherId = outgoing ? edge.to : edge.from;
        const other = nodeById.get(otherId);
        if (!other) return '';
        return `<button type="button" class="interface-link" data-action="goto-node" data-node-id="${escapeAttribute(other.id)}" data-system="${escapeAttribute(other.system)}">
          <span class="interface-link-dir">${outgoing ? '→' : '←'}</span>
          ${systemPill(other.system)}
          <span class="mono">${escapeHtml(other.id)}</span>
          <span class="muted">${escapeHtml(roleLabel(edge.role))} · ${escapeHtml(edge.id)}</span>
        </button>`;
      })
      .join('');

    const ringEdgeIds = project.edges
      .filter((edge) => edge.ring_id && (edge.from === node.id || edge.to === node.id))
      .map((edge) => edge.id);
    const ringLinks = ringEdgeIds
      .map((edgeId) =>
        layout?.visibleEdgeIds.has(edgeId)
          ? `<button type="button" class="link-chip" data-action="select-edge" data-edge-id="${escapeAttribute(edgeId)}"><span class="mono">${escapeHtml(edgeId)}</span><span class="muted">${escapeHtml(project.edges.find((edge) => edge.id === edgeId)?.ring_id ?? '')}</span></button>`
          : `<span class="link-chip is-disabled"><span class="mono">${escapeHtml(edgeId)}</span></span>`,
      )
      .join('');

    return `<div class="inspector-scroll">
      <div class="inspector-head">
        <span class="badge type-badge">${escapeHtml(node.type)}</span>
        ${systemPill(node.system)}
        <button type="button" class="icon-btn" data-action="clear-selection" title="Auswahl aufheben" aria-label="Auswahl aufheben">×</button>
      </div>
      <h2 class="inspector-title">${escapeHtml(node.name?.trim() || node.id)}</h2>
      <p class="inspector-id mono">${escapeHtml(node.id)}</p>
      <section class="inspector-section">
        <h3 class="inspector-section-title">BMK &amp; Tag</h3>
        ${bmkHtml}
        <div class="tag-line">
          <span class="mono">${escapeHtml(resolved.tag)}</span>
          <span class="badge ${tagSource === 'derived' ? 'source-derived' : 'source-explicit'}">${tagSource === 'derived' ? 'abgeleitet' : 'explizit'}</span>
        </div>
      </section>
      <section class="inspector-section">
        <h3 class="inspector-section-title">Eigenschaften</h3>
        <dl class="prop-list">
          ${rows.map(([label, value]) => `<div class="prop-row"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`).join('')}
        </dl>
      </section>
      ${
        interfaceRows
          ? `<section class="inspector-section">
              <h3 class="inspector-section-title">Schnittstellen <span class="count-badge">${interfaceRows.split('class="interface-link"').length - 1}</span></h3>
              <div class="interface-list">${interfaceRows}</div>
            </section>`
          : ''
      }
      ${
        originalChildren.length > 0
          ? `<section class="inspector-section">
              <div class="section-actions">
                <button type="button" class="btn btn-full" data-action="toggle-collapse" data-node-id="${escapeAttribute(node.id)}">
                  ${collapsed ? '▸ Aufklappen' : '▾ Zuklappen'} <span class="muted">(${descendantCount(node.id)} Elemente)</span>
                </button>
              </div>
              ${childLinks ? `<div class="link-grid-label">Sichtbare technische Kinder</div><div class="link-grid">${childLinks}</div>` : '<p class="hint">Alle Kinder sind durch Filter oder Zuklappen ausgeblendet.</p>'}
            </section>`
          : ''
      }
      ${ringLinks ? `<section class="inspector-section"><h3 class="inspector-section-title">Ringkanten <span class="count-badge">${ringEdgeIds.length}</span></h3><div class="link-grid">${ringLinks}</div></section>` : ''}
      ${portLinks ? `<section class="inspector-section"><h3 class="inspector-section-title">Ports <span class="count-badge">${node.ports?.length ?? 0}</span></h3><div class="link-grid">${portLinks}</div></section>` : ''}
      ${symbolSectionHtml(node)}
      ${attrSection(node.attrs, 'Attribute')}
      ${attrSection(node.bim_ref, 'BIM-Referenz')}
    </div>`;
  }

  function renderPortInspector(node: ProjectNode, port: Port): string {
    const expectedClass = getExpectedPortClass(port.device_type);
    const incidentEdges = project.edges.filter(
      (edge) => (edge.from === node.id && edge.from_port === port.id) || (edge.to === node.id && edge.to_port === port.id),
    );
    const rows: Array<[string, string]> = [
      ['Knoten', nodeLinkHtml(node.id)],
      ['Richtung', `${escapeHtml(PORT_DIRECTION_LABELS[port.direction])} <span class="mono muted">(${escapeHtml(port.direction)})</span>`],
      ['Gerätetyp', `<span class="mono">${escapeHtml(port.device_type)}</span>`],
      ['Beschriftung', escapeHtml(portDisplayText(port))],
      ['BMK-Produkt', port.bmk_product ? `<span class="mono">${escapeHtml(port.bmk_product)}</span>` : '<span class="muted">—</span>'],
      ['EN-81346-Klasse', expectedClass ? `<span class="mono">-${escapeHtml(expectedClass)}</span> ${escapeHtml(getClassLabel(expectedClass) ?? '')}` : '<span class="muted">—</span>'],
    ];
    return `<div class="inspector-scroll">
      <div class="inspector-head">
        <span class="badge type-badge">PORT</span>
        ${systemPill(node.system)}
        <button type="button" class="icon-btn" data-action="clear-selection" title="Auswahl aufheben" aria-label="Auswahl aufheben">×</button>
      </div>
      <h2 class="inspector-title">Port ${escapeHtml(port.id)}</h2>
      <p class="inspector-id mono">${escapeHtml(node.id)} · ${escapeHtml(port.device_type)}</p>
      <section class="inspector-section">
        <h3 class="inspector-section-title">Anschluss</h3>
        <dl class="prop-list">
          ${rows.map(([label, value]) => `<div class="prop-row"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`).join('')}
        </dl>
      </section>
      ${symbolSectionHtml(node, port)}
      ${attrChips(port)}
      ${
        incidentEdges.length > 0
          ? `<section class="inspector-section">
              <h3 class="inspector-section-title">Verbundene Kanten <span class="count-badge">${incidentEdges.length}</span></h3>
              <div class="link-grid">
                ${incidentEdges
                  .map((edge) =>
                    layout?.visibleEdgeIds.has(edge.id)
                      ? `<button type="button" class="link-chip" data-action="select-edge" data-edge-id="${escapeAttribute(edge.id)}"><span class="mono">${escapeHtml(edge.id)}</span><span class="muted">${escapeHtml(edge.tag ?? '')}</span></button>`
                      : `<span class="link-chip is-disabled"><span class="mono">${escapeHtml(edge.id)}</span></span>`,
                  )
                  .join('')}
              </div>
            </section>`
          : ''
      }
    </div>`;
  }

  function renderEdgeInspector(edge: Edge): string {
    const reserve = typeof edge.attrs?.reserve_pct === 'number' ? edge.attrs.reserve_pct : null;
    const total = reserve !== null ? edge.length_m * (1 + reserve / 100) : null;
    const fromNode = nodeById.get(edge.from);
    const toNode = nodeById.get(edge.to);
    const isInterface = Boolean(fromNode && toNode && fromNode.system !== toNode.system);
    const endpoint = (nodeId: string, portId: string | undefined): string => {
      const portChip = portId
        ? layout?.ports.has(`${nodeId}:${portId}`)
          ? ` <button type="button" class="inline-port" data-action="select-port" data-node-id="${escapeAttribute(nodeId)}" data-port-id="${escapeAttribute(portId)}">${escapeHtml(portId)}</button>`
          : ` <span class="inline-port is-disabled">${escapeHtml(portId)}</span>`
        : '';
      return `${nodeLinkHtml(nodeId)}${portChip}`;
    };
    const rows: Array<[string, string]> = [
      ['ID', `<span class="mono">${escapeHtml(edge.id)}</span>`],
      ['Tag', edge.tag ? `<span class="mono">${escapeHtml(edge.tag)}</span>` : '<span class="muted">—</span>'],
      ['Gewerk (Kabel)', systemPill(edge.system)],
      ['Rolle', edge.role ? `${escapeHtml(roleLabel(edge.role))} <span class="mono muted">(${escapeHtml(edge.role)})</span>` : '<span class="muted">—</span>'],
      ['Ring', edge.ring_id ? `<span class="badge ring-badge">${escapeHtml(edge.ring_id)}</span>` : '<span class="muted">—</span>'],
      ['Kabeltyp', `<span class="mono">${escapeHtml(edge.cable_type)}</span>`],
      ['Länge', `${escapeHtml(formatDecimal(edge.length_m, 2))} m`],
      ['Reserve', reserve !== null ? `${escapeHtml(formatDecimal(reserve, 2))} %` : '<span class="muted">—</span>'],
      ['Länge inkl. Reserve', total !== null ? `${escapeHtml(formatDecimal(total, 2))} m` : '<span class="muted">—</span>'],
    ];
    if (isInterface) {
      rows.splice(3, 0, [
        'Schnittstelle',
        `${fromNode ? systemPill(fromNode.system) : '?'} → ${toNode ? systemPill(toNode.system) : '?'} <span class="muted">(Fremdgewerks-Verbindung)</span>`,
      ]);
    }
    return `<div class="inspector-scroll">
      <div class="inspector-head">
        <span class="badge type-badge">KANTE</span>
        ${systemPill(edge.system)}
        ${edge.ring_id ? `<span class="badge ring-badge">Ring ${escapeHtml(edge.ring_id)}</span>` : ''}
        <button type="button" class="icon-btn" data-action="clear-selection" title="Auswahl aufheben" aria-label="Auswahl aufheben">×</button>
      </div>
      <h2 class="inspector-title">${escapeHtml(edge.tag?.trim() || edge.id)}</h2>
      <p class="inspector-id mono">${escapeHtml(edge.id)} · ${escapeHtml(edge.from)}${edge.from_port ? `:${escapeHtml(edge.from_port)}` : ''} → ${escapeHtml(edge.to)}${edge.to_port ? `:${escapeHtml(edge.to_port)}` : ''}</p>
      <section class="inspector-section">
        <h3 class="inspector-section-title">Verbindung</h3>
        <div class="connection-row">
          <span class="connection-label">Von</span>
          <div class="connection-value">${endpoint(edge.from, edge.from_port)}</div>
        </div>
        <div class="connection-row">
          <span class="connection-label">Nach</span>
          <div class="connection-value">${endpoint(edge.to, edge.to_port)}</div>
        </div>
      </section>
      <section class="inspector-section">
        <h3 class="inspector-section-title">Eigenschaften</h3>
        <dl class="prop-list">
          ${rows.map(([label, value]) => `<div class="prop-row"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`).join('')}
        </dl>
      </section>
      ${attrSection(edge.attrs, 'Attribute')}
      <p class="hint">Kanten werden über <code>from</code>/<code>to</code> und optionale Ports referenziert; <code>ring_id</code> kennzeichnet geschlossene Ringe, Fremdgewerks-Kanten sind Schnittstellen.</p>
    </div>`;
  }

  function paintInspector(): void {
    const selection = state.selection;
    if (!selection || !layout) {
      inspector.innerHTML = renderOverviewInspector();
      return;
    }
    if (selection.kind === 'node') {
      const node = nodeById.get(selection.nodeId);
      inspector.innerHTML = node ? renderNodeInspector(node) : renderOverviewInspector();
      return;
    }
    if (selection.kind === 'port') {
      const node = nodeById.get(selection.nodeId);
      const port = node?.ports?.find((candidate) => candidate.id === selection.portId);
      inspector.innerHTML = node && port ? renderPortInspector(node, port) : renderOverviewInspector();
      return;
    }
    const edge = project.edges.find((candidate) => candidate.id === selection.edgeId);
    inspector.innerHTML = edge ? renderEdgeInspector(edge) : renderOverviewInspector();
  }

  // ---------------------------------------------------------------------------
  // Canvas

  function paintSvg(): void {
    if (!layout) {
      svg.innerHTML = '';
      viewportEl = null;
      return;
    }
    svg.innerHTML = renderDiagramViewport({
      layout,
      resolved: analysis.resolved,
      manifestIndex,
      store: symbolStore,
      overrides: state.overrides,
      selection: state.selection,
      showSymbols: state.showSymbols,
      showEdgeLabels: state.showEdgeLabels,
      portDetail: state.portDetail,
      viewport: state.viewport,
      definitions: defs,
    });
    viewportEl = svg.querySelector<SVGGElement>('#diagram-viewport');
    applyViewportTransform();
  }

  function paintOverlay(): void {
    let html = '';
    if (layoutError) {
      html = `<div class="canvas-message canvas-message--error"><strong>Layout konnte nicht berechnet werden.</strong><span>${escapeHtml(layoutError)}</span></div>`;
    } else if (!layout) {
      html = `<div class="canvas-message"><span class="spinner" aria-hidden="true"></span><span>${layoutPending ? 'Diagramm wird berechnet …' : 'Diagramm wird geladen …'}</span></div>`;
    } else if (systemDefs.length === 0) {
      html = `<div class="canvas-message"><strong>Noch keine Gewerke und Knotentypen definiert.</strong><span>Lege im <a href="#editor">Editor</a> Gewerke an und füge danach Betriebsmittel hinzu – oder lade dort die Beispieldaten.</span></div>`;
    } else if (layout.nodes.length === 0) {
      html = `<div class="canvas-message"><strong>Keine Geräte sichtbar.</strong><span>Passe die Filter links an oder setze sie zurück.</span><button type="button" class="btn btn-small" data-action="reset-view">Filter zurücksetzen</button></div>`;
    }
    overlay.innerHTML = html;
    overlay.classList.toggle('has-message', html.length > 0);
    canvas.classList.toggle('is-empty', Boolean(layout && layout.nodes.length === 0));
  }

  function paintStatus(): void {
    const status = $<HTMLElement>('#canvas-status');
    if (!status) return;
    if (!layout) {
      status.innerHTML = `<span>${layoutError ? 'Layout fehlgeschlagen' : 'Layout wird berechnet …'}</span>`;
      return;
    }
    const hiddenParts: string[] = [];
    if (layout.hiddenNodeCount > 0) hiddenParts.push(`${layout.hiddenNodeCount} Geräte`);
    if (layout.hiddenEdgeCount > 0) hiddenParts.push(`${layout.hiddenEdgeCount} Kanten`);
    const ringText = layout.rings.length > 0 ? ` · ${layout.rings.length} Ringkette${layout.rings.length === 1 ? '' : 'n'}` : '';
    const ghostText = layout.ghostNodeIds.size > 0 ? ` · ${layout.ghostNodeIds.size} Schnittstellenkarten` : '';
    const viewText = state.viewMode === 'technik' ? `Gewerk ${systemLabel(state.system)}` : 'Ortsansicht';
    status.innerHTML = `<span class="status-left"><strong>${viewText}</strong> · <strong>${layout.nodes.length - layout.ghostNodeIds.size}</strong> / ${layout.totalNodes} Geräte · <strong>${layout.edges.length}</strong> / ${layout.totalEdges} Kanten · <strong>${layout.ports.size}</strong> Ports${ringText}${ghostText}</span>
      <span class="status-right">${
        hiddenParts.length > 0 ? `${hiddenParts.join(' und ')} ausgeblendet` : 'Alle Elemente sichtbar'
      }${layout.collapsedHiddenCount > 0 ? ` · ${layout.collapsedHiddenCount} durch Zuklappen verborgen` : ''}</span>`;
  }

  function paint(): void {
    validateSelection();
    paintTopbar();
    paintSystemTabs();
    paintSidebar();
    paintSvg();
    paintInspector();
    paintStatus();
    paintOverlay();
  }

  // ---------------------------------------------------------------------------
  // Events

  sidebar.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const actionElement = target?.closest?.('[data-action]');
    if (actionElement) handleAction(actionElement.getAttribute('data-action') ?? '', actionElement);
  });

  sidebar.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement | null;
    if (!input) return;
    const filter = input.dataset.filter;
    const value = input.dataset.value ?? '';
    if (filter === 'system') {
      state.filters.systems[value as System] = input.checked;
      refreshLayout();
    } else if (filter === 'type') {
      state.filters.types[value as NodeType] = input.checked;
      refreshLayout();
    } else if (filter === 'floor') {
      state.filters.floors[value] = input.checked;
      refreshLayout();
    } else if (input.dataset.toggle === 'symbols') {
      state.showSymbols = input.checked;
      paint();
    } else if (input.dataset.toggle === 'edgeLabels') {
      state.showEdgeLabels = input.checked;
      // Labels sind Teil des ELK-Layouts (Platzreservierung) → Relayout wie beim
      // Richtungswechsel; die Label-Ebene wird beim Zeichnen entsprechend gefiltert.
      refreshLayout();
    } else if (input.dataset.toggle === 'interfaces') {
      state.showInterfaces = input.checked;
      refreshLayout();
    } else if (input.dataset.toggle === 'cables') {
      state.showCables = input.checked;
      refreshLayout();
    }
  });

  inspector.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const actionElement = target?.closest?.('[data-action]');
    if (actionElement) handleAction(actionElement.getAttribute('data-action') ?? '', actionElement);
  });

  inspector.addEventListener('change', (event) => {
    const target = event.target as HTMLSelectElement | null;
    if (target instanceof HTMLSelectElement && target.classList.contains('symbol-select')) {
      handleSymbolSelect(target);
    }
  });

  zoomControls.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const actionElement = target?.closest?.('[data-action]');
    if (actionElement) handleAction(actionElement.getAttribute('data-action') ?? '', actionElement);
  });

  overlay.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    const actionElement = target?.closest?.('[data-action]');
    if (actionElement) handleAction(actionElement.getAttribute('data-action') ?? '', actionElement);
  });

  svg.addEventListener('click', (event) => {
    if (performance.now() < suppressClickUntil) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const target = event.target as Element | null;
    if (!target) return;
    const actionElement = target.closest('[data-action]');
    if (actionElement) {
      lastNodeClick = null;
      handleAction(actionElement.getAttribute('data-action') ?? '', actionElement);
      return;
    }
    // Schnittstellen-Chip: ins Fremdgewerk wechseln (und dort das Partnergerät wählen).
    const chip = target.closest('[data-interface-edge]');
    if (chip) {
      lastNodeClick = null;
      const otherSystem = chip.getAttribute('data-other-system');
      const otherNode = chip.getAttribute('data-other-node');
      if (otherSystem && isKnownSystem(otherSystem)) {
        goToNode(otherNode ?? '', otherSystem);
      }
      return;
    }
    const entity = target.closest('[data-entity]');
    if (!entity) {
      lastNodeClick = null;
      select(null);
      return;
    }
    const kind = entity.getAttribute('data-entity');
    if (kind === 'node') {
      const nodeId = entity.getAttribute('data-node-id');
      if (!nodeId) return;
      // Geisterkarte des Schnittstellen-Overlays: Gewerk wechseln.
      if (entity.getAttribute('data-ghost') === 'true') {
        lastNodeClick = null;
        const otherSystem = entity.getAttribute('data-other-system');
        if (otherSystem && isKnownSystem(otherSystem)) goToNode(nodeId, otherSystem);
        return;
      }
      const now = performance.now();
      if (
        state.viewMode === 'technik' &&
        collapsibleIds.has(nodeId) &&
        nodeById.get(nodeId)?.system === state.system &&
        lastNodeClick &&
        lastNodeClick.nodeId === nodeId &&
        now - lastNodeClick.time <= 400
      ) {
        lastNodeClick = null;
        toggleCollapse(nodeId);
        return;
      }
      lastNodeClick = { nodeId, time: now };
      select({ kind: 'node', nodeId });
    } else if (kind === 'port') {
      lastNodeClick = null;
      const nodeId = entity.getAttribute('data-node-id');
      const portId = entity.getAttribute('data-port-id');
      if (nodeId && portId) select({ kind: 'port', nodeId, portId });
    } else if (kind === 'edge') {
      lastNodeClick = null;
      const edgeId = entity.getAttribute('data-edge-id');
      if (edgeId) select({ kind: 'edge', edgeId });
    }
  });

  // Pan: startet erst nach einer kleinen Bewegung, damit Klicks auf
  // Geräte/Ports/Kanten nicht verloren gehen.
  let drag: {
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    panning: boolean;
  } | null = null;

  svg.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: state.viewport.x,
      originY: state.viewport.y,
      panning: false,
    };
  });

  svg.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.panning) {
      if (Math.hypot(dx, dy) <= 4) return;
      drag.panning = true;
      try {
        svg.setPointerCapture(event.pointerId);
      } catch {
        /* Pointer Capture ist nicht überall verfügbar */
      }
      svg.classList.add('is-panning');
    }
    state.viewport = { ...state.viewport, x: drag.originX + dx, y: drag.originY + dy };
    applyViewportTransform();
  });

  const finishDrag = (event: PointerEvent): void => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const wasPanning = drag.panning;
    drag = null;
    svg.classList.remove('is-panning');
    if (wasPanning) {
      suppressClickUntil = performance.now() + 220;
      try {
        svg.releasePointerCapture(event.pointerId);
      } catch {
        /* ignorieren */
      }
    }
  };
  svg.addEventListener('pointerup', finishDrag);
  svg.addEventListener('pointercancel', finishDrag);

  canvas.addEventListener(
    'wheel',
    (event) => {
      if (!layout || layout.nodes.length === 0) return;
      event.preventDefault();
      const rect = canvasWrap.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 0.5 : 0.0015;
      const factor = clamp(Math.exp(-event.deltaY * unit), 0.6, 1.6);
      zoomAt(event.clientX - rect.left, event.clientY - rect.top, factor);
    },
    { passive: false },
  );

  const resizeObserver = new ResizeObserver(() => {
    if (!layout || layout.nodes.length === 0) return;
    if (!viewTouched) {
      fitToCanvas(fitFull);
      applyViewportTransform();
    }
  });
  resizeObserver.observe(canvasWrap);

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && state.selection) {
      select(null);
    }
  };
  window.addEventListener('keydown', handleKeyDown);

  // Initiales Zeichnen
  syncHash();
  paintTopbar();
  paintSystemTabs();
  paintSidebar();
  paintInspector();
  paintStatus();
  refreshLayout(true);

  return () => {
    layoutToken += 1;
    resizeObserver.disconnect();
    window.removeEventListener('keydown', handleKeyDown);
  };
}
