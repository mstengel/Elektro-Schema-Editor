import { resolveNodeBmk } from '../domain/bmk';
import { baseNodeSymbol, type ResolvedProjectDefinitions } from '../domain/definitions';
import { getExpectedPortClass } from '../domain/en81346';
import type { SymbolEntry } from '../domain/symbols';
import type { Edge, Port, ProjectNode } from '../domain/types';
import type { ResolvedNodeInfo } from '../domain/validation';
import { escapeAttribute, escapeHtml, formatCoord, formatDecimal } from './escape';
import { systemStyleFor } from './palette';
import {
  EMBEDDED_ROW_HEIGHT,
  GROUP_BAR_HEIGHT,
  PORT_BAR_HEIGHT,
  cardBadgeWidth,
  edgeLabelLines,
  embeddedPanelHeight,
  embeddedRowText,
  interfaceBadgeText,
  interfaceFooterHeight,
  measureEdgeTagPill,
  portDisplayText,
  type DiagramLayout,
  type LayoutContainer,
  type LayoutEdge,
  type LayoutGroup,
  type LayoutNode,
  type LayoutPoint,
  type LayoutPort,
  type PortDetail,
} from './layout';
import {
  effectiveSymbolId,
  resolveSymbolDisplay,
  symbolOverrideKey,
  type SymbolAssetLookup,
  type SymbolDisplay,
} from './symbols';

export type DiagramSelection =
  | { kind: 'node'; nodeId: string }
  | { kind: 'port'; nodeId: string; portId: string }
  | { kind: 'edge'; edgeId: string };

export interface ViewportTransform {
  x: number;
  y: number;
  scale: number;
}

export interface DiagramRenderOptions {
  layout: DiagramLayout;
  resolved: Record<string, ResolvedNodeInfo> | null;
  manifestIndex: ReadonlyMap<string, SymbolEntry>;
  store: SymbolAssetLookup | null;
  overrides: ReadonlyMap<string, string | null>;
  selection: DiagramSelection | null;
  showSymbols: boolean;
  showEdgeLabels: boolean;
  portDetail: PortDetail;
  viewport: ViewportTransform;
  /** Aufgelöste Projektdefinitionen für Gewerksfarben (optional für Altaufrufer). */
  definitions?: ResolvedProjectDefinitions;
}

interface RenderContext {
  options: DiagramRenderOptions;
  nodeDisplays: Map<string, SymbolDisplay>;
  portDisplays: Map<string, SymbolDisplay>;
}

function sysStyle(context: RenderContext, system: string | null | undefined): string {
  const def = system ? context.options.definitions?.systemById.get(system) : undefined;
  return ` style="${systemStyleFor(def)}"`;
}

function nodeDisplay(node: ProjectNode, context: RenderContext): SymbolDisplay {
  const cached = context.nodeDisplays.get(node.id);
  if (cached) return cached;
  const { options } = context;
  const key = symbolOverrideKey('node', node.id);
  const display = resolveSymbolDisplay(
    {
      symbolId: effectiveSymbolId(
        key,
        options.definitions ? (baseNodeSymbol(node, options.definitions) ?? undefined) : (node.symbol ?? undefined),
        options.overrides,
      ),
      expectedClass: options.resolved?.[node.id]?.expectedClass ?? null,
      fallbackLabel: node.type,
    },
    options.manifestIndex,
    options.store,
  );
  context.nodeDisplays.set(node.id, display);
  return display;
}

function portDisplay(node: ProjectNode, port: Port, context: RenderContext): SymbolDisplay {
  const key = symbolOverrideKey('port', node.id, port.id);
  const cached = context.portDisplays.get(key);
  if (cached) return cached;
  const { options } = context;
  const display = resolveSymbolDisplay(
    {
      symbolId: effectiveSymbolId(key, port.symbol, options.overrides),
      expectedClass: getExpectedPortClass(port.device_type),
      fallbackLabel: port.device_type,
    },
    options.manifestIndex,
    options.store,
  );
  context.portDisplays.set(key, display);
  return display;
}

export function renderSymbolSlot(
  display: SymbolDisplay,
  x: number,
  y: number,
  size: number,
  compact = false,
): string {
  const variant = compact ? ' symbol-slot--mini' : '';
  const radius = compact ? 4 : Math.min(6, size * 0.2);
  const inset = compact ? 1.5 : 3;
  if (display.status === 'asset' && display.asset) {
    if (display.asset.format === 'svg') {
      return `<g class="symbol-slot symbol-slot--asset${variant}" transform="translate(${formatCoord(x)},${formatCoord(y)})">
        <rect class="slot-bg" width="${size}" height="${size}" rx="${radius}"/>
        <svg x="${inset}" y="${inset}" width="${size - inset * 2}" height="${size - inset * 2}" viewBox="${escapeAttribute(display.asset.viewBox)}" aria-hidden="true">${display.asset.inner}</svg>
      </g>`;
    }
    const imageInset = compact ? 1 : 2;
    return `<g class="symbol-slot symbol-slot--asset${variant}" transform="translate(${formatCoord(x)},${formatCoord(y)})">
      <rect class="slot-bg" width="${size}" height="${size}" rx="${radius}"/>
      <image x="${imageInset}" y="${imageInset}" width="${size - imageInset * 2}" height="${size - imageInset * 2}" href="${escapeAttribute(display.asset.href)}" preserveAspectRatio="xMidYMid meet"/>
    </g>`;
  }
  const letter = display.classLetter && display.classLetter !== '?' ? `-${display.classLetter}` : '?';
  const frameInset = compact ? 1 : 1.2;
  return `<g class="symbol-slot symbol-slot--placeholder${variant}" transform="translate(${formatCoord(x)},${formatCoord(y)})">
    <title>${escapeHtml(display.title)}</title>
    <rect class="slot-bg" width="${size}" height="${size}" rx="${radius}"/>
    <rect class="placeholder-frame" x="${frameInset}" y="${frameInset}" width="${size - frameInset * 2}" height="${size - frameInset * 2}" rx="${compact ? 3 : 4.8}"/>
    <text class="placeholder-class" x="${size / 2}" y="${compact ? size / 2 + 2.7 : size / 2 + 0.5}" text-anchor="middle">${escapeHtml(letter)}</text>
    <text class="placeholder-todo" x="${size / 2}" y="${compact ? size - 1.9 : size - 4.2}" text-anchor="middle">TODO</text>
  </g>`;
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function nodeTooltip(layoutNode: LayoutNode, tag: string, text: string): string {
  const node = layoutNode.node;
  const name = node.name?.trim() || node.id;
  const room = layoutNode.roomName ? `${layoutNode.roomLabel} (${layoutNode.roomName})` : layoutNode.roomLabel;
  return `${name} (${node.id}) · ${node.type} · ${node.system} · Raum ${room}\n${text}\n${tag}`;
}

function interfaceFooter(layoutNode: LayoutNode, height: number, context: RenderContext): string {
  if (layoutNode.interfaces.length === 0) return '';
  const rowH = 18;
  const total = layoutNode.interfaces.length * rowH + 6;
  const startY = height - total + 4;
  const width = layoutNode.width - 16;
  return layoutNode.interfaces
    .map((badge, index) => {
      const y = startY + index * rowH;
      const text = interfaceBadgeText(badge);
      return `<g class="interface-chip interface-chip--${badge.direction} sys-${badge.otherNodeSystem}" data-interface-edge="${escapeAttribute(badge.edgeId)}" data-other-system="${escapeAttribute(badge.otherNodeSystem)}" data-other-node="${escapeAttribute(badge.otherNodeId)}" data-direction="${badge.direction}"${badge.portId ? ` data-port-id="${escapeAttribute(badge.portId)}"` : ''} transform="translate(8,${formatCoord(y)})" role="button"${sysStyle(context, badge.otherNodeSystem)}>
        <title>${escapeHtml(
          `Schnittstelle ${badge.edgeId}: ${layoutNode.node.system} → ${badge.otherNodeSystem} · ${badge.otherNodeName}${badge.role ? ` (${badge.role})` : ''} – klicken, um ins Gewerk ${badge.otherNodeSystem} zu wechseln`,
        )}</title>
        <rect class="interface-chip-bg" width="${formatCoord(width)}" height="16" rx="5"/>
        <text class="interface-chip-text" x="7" y="11.4">${escapeHtml(truncate(text, Math.max(8, Math.floor((width - 14) / 5.9))))}</text>
      </g>`;
    })
    .join('');
}

function renderInterfaceGroup(group: LayoutGroup): string {
  return `<g class="interface-group" data-group-id="${escapeAttribute(group.id)}" transform="translate(${formatCoord(group.x)},${formatCoord(group.y)})">
    <rect class="interface-group-card" width="${formatCoord(group.width)}" height="${formatCoord(group.height)}" rx="12"/>
    <text class="interface-group-title" x="16" y="21">${escapeHtml(group.label)}</text>
  </g>`;
}

function renderTechnikNode(layoutNode: LayoutNode, context: RenderContext): string {
  const { options } = context;
  const node = layoutNode.node;
  const info = options.resolved?.[node.id];
  const tag = info?.tag ?? resolveNodeBmk(node, layoutNode.roomLabel || node.location_id).tag;
  const name = node.name?.trim() || node.id;
  const display = nodeDisplay(node, context);
  const selected = options.selection?.kind === 'node' && options.selection.nodeId === node.id;
  const width = layoutNode.width;
  const height = layoutNode.height;
  const slotSize = 28;
  const textX = options.showSymbols ? 46 : 14;
  const footerHeight = interfaceFooterHeight(layoutNode.interfaces.length);
  // In der Flächenansicht reserviert jede Karte mit Ports (aufgeklappt wie
  // zugeklappt) eine eigene Portleiste am unteren Kartenrand (24 px).
  const portReserve =
    context.options.layout.layoutMode === 'aspect2d' && layoutNode.ports.length > 0
      ? PORT_BAR_HEIGHT
      : 0;
  const contentHeight = height - footerHeight - portReserve;
  const slotY = (contentHeight - slotSize) / 2;
  const embeddedNodes = layoutNode.collapsed
    ? []
    : (layoutNode.embeddedIds ?? [])
        .map((id) => context.options.layout.nodes.find((candidate) => candidate.id === id))
        .filter((candidate): candidate is LayoutNode => Boolean(candidate));
  const embeddedHeight = embeddedPanelHeight(embeddedNodes.length);
  // Strukturkarten der Flächenansicht tragen am Kartenfuß eine Leiste mit
  // Summen-Badge (links) und Zuklapp-Schalter (rechts).
  const badgeText =
    context.options.layout.layoutMode === 'aspect2d' && !layoutNode.collapsed
      ? layoutNode.badgeText
      : undefined;
  const groupBarHeight = badgeText ? GROUP_BAR_HEIGHT : 0;
  const groupBarTop = contentHeight - groupBarHeight;
  const embeddedPanelTop = contentHeight - groupBarHeight - embeddedHeight;
  const embeddedMarkup = embeddedNodes
    .map((child) => {
      const childNode = child.node;
      const childName = childNode.name?.trim() || childNode.id;
      const childTag = context.options.resolved?.[childNode.id]?.tag ?? resolveNodeBmk(childNode, child.roomLabel || childNode.location_id).tag;
      const childDisplay = nodeDisplay(childNode, context);
      const childSelected =
        context.options.selection?.kind === 'node' && context.options.selection.nodeId === childNode.id;
      const rowWidth = Math.max(24, width - 20);
      const rowX = formatCoord(child.x - layoutNode.x);
      const rowY = formatCoord(child.y - layoutNode.y);
      const textX = context.options.showSymbols ? 28 : 8;
      const maxChars = Math.max(8, Math.floor((rowWidth - textX - 6) / 6.1));
      const tooltip = `${childName} (${childNode.id}) · ${childNode.type} · ${childNode.system} · Raum ${child.roomName}\nIn ${node.id} integriert\n${childTag}`;
      return `<g class="embedded-node sys-${childNode.system}${childSelected ? ' is-selected' : ''}" data-entity="node" data-node-id="${escapeAttribute(childNode.id)}" transform="translate(${rowX},${rowY})" role="button"${sysStyle(context, childNode.system)}>
        <title>${escapeHtml(tooltip)}</title>
        <rect class="embedded-node-bg" width="${formatCoord(rowWidth)}" height="${EMBEDDED_ROW_HEIGHT}" rx="6"/>
        ${context.options.showSymbols ? renderSymbolSlot(childDisplay, 6, (EMBEDDED_ROW_HEIGHT - 16) / 2, 16) : ''}
        <text class="embedded-node-text" x="${textX}" y="16.4">${escapeHtml(truncate(embeddedRowText(childNode), maxChars))}</text>
      </g>`;
    })
    .join('');
  const subline = layoutNode.collapsed
    ? `▸ ${node.type} · ${layoutNode.collapsedHiddenCount} ${
        layoutNode.collapsedHiddenCount === 1 ? 'Element' : 'Elemente'
      } eingeklappt`
    : `${node.type} · ${layoutNode.roomLabel}`;
  const tooltip = nodeTooltip(
    layoutNode,
    tag,
    layoutNode.collapsed
      ? `${layoutNode.collapsedHiddenCount} eingeklappte Elemente – zum Aufklappen auf den Pfeil klicken oder doppelklicken`
      : options.showSymbols
        ? `${display.label}${display.status === 'placeholder' ? ' (Platzhalter)' : ''}`
        : '',
  );
  const tagY = layoutNode.collapsed ? 19 : 18;
  const nameY = layoutNode.collapsed ? 36 : 34;
  const subY = layoutNode.collapsed ? 54 : 49;
  const badgeWidth = badgeText ? cardBadgeWidth(badgeText) : 0;
  const structureBar =
    badgeText && badgeWidth > 0
      ? `<g class="structure-bar">
          <g class="structure-badge">
            <rect class="structure-badge-bg" x="10" y="${formatCoord(groupBarTop + 4)}" width="${formatCoord(badgeWidth)}" height="20" rx="10"/>
            <text class="structure-badge-text" x="${formatCoord(10 + badgeWidth / 2)}" y="${formatCoord(groupBarTop + 17.6)}" text-anchor="middle">${escapeHtml(badgeText)}</text>
          </g>
          <g class="collapse-toggle collapse-toggle--collapse" data-action="toggle-collapse" data-node-id="${escapeAttribute(node.id)}" transform="translate(${formatCoord(width - 32)}, ${formatCoord(groupBarTop + 3)})" role="button" aria-label="Container ${escapeAttribute(name)} zuklappen">
            <title>Container zuklappen</title>
            <rect class="collapse-button" width="22" height="22" rx="6"/>
            <path class="collapse-glyph" d="M6 11 H16"/>
          </g>
        </g>`
      : '';
  const expandCaret = layoutNode.collapsed
    ? `<g class="collapse-toggle collapse-toggle--expand" data-action="toggle-collapse" data-node-id="${escapeAttribute(node.id)}" transform="translate(${formatCoord(width - 32)}, 25)" role="button" aria-label="Container ${escapeAttribute(name)} aufklappen">
        <rect class="collapse-button" width="22" height="22" rx="6"/>
        <path class="collapse-glyph" d="M9.5 6.2 L15 11 L9.5 15.8 Z"/>
      </g>`
    : '';
  const structureClass = layoutNode.collapsed || badgeText ? ' node-leaf--structure' : '';

  return `<g class="diagram-node node-leaf${layoutNode.collapsed ? ' node-leaf--collapsed' : ''}${structureClass} sys-${node.system}${selected ? ' is-selected' : ''}" data-entity="node" data-node-id="${escapeAttribute(node.id)}" transform="translate(${formatCoord(layoutNode.x)},${formatCoord(layoutNode.y)})"${sysStyle(context, node.system)}>
    <title>${escapeHtml(tooltip)}</title>
    ${selected ? `<rect class="selection-ring" x="-3.5" y="-3.5" width="${width + 7}" height="${height + 7}" rx="13"/>` : ''}
    <rect class="node-card" width="${width}" height="${height}" rx="10"/>
    <rect class="node-accent" x="0" y="9" width="3.5" height="${Math.max(12, contentHeight - 18)}" rx="1.75"/>
    ${options.showSymbols ? renderSymbolSlot(display, 11, slotY, slotSize) : ''}
    <text class="node-tag" x="${textX}" y="${tagY}">${escapeHtml(tag)}</text>
    <text class="node-name" x="${textX}" y="${nameY}">${escapeHtml(name)}</text>
    <text class="node-sub${layoutNode.collapsed ? ' node-sub--collapsed' : ''}" x="${textX}" y="${subY}">${escapeHtml(subline)}</text>
    ${expandCaret}
    ${
      embeddedNodes.length > 0
        ? `<line class="embedded-divider" x1="10" x2="${formatCoord(width - 10)}" y1="${formatCoord(embeddedPanelTop)}" y2="${formatCoord(embeddedPanelTop)}"/>${embeddedMarkup}`
        : ''
    }
    ${structureBar}
    ${interfaceFooter(layoutNode, height - portReserve, context)}
  </g>`;
}

/** Ghost-Knoten des Schnittstellen-Overlays: kompakte Fremdgewerks-Karte. */
function renderGhostNode(layoutNode: LayoutNode, context: RenderContext): string {
  const { options } = context;
  const node = layoutNode.node;
  const selected = options.selection?.kind === 'node' && options.selection.nodeId === node.id;
  const name = node.name?.trim() || node.id;
  const width = layoutNode.width;
  const height = layoutNode.height;
  const tooltip = `${name} (${node.id}) · ${node.type} · Gewerk ${node.system} · Raum ${layoutNode.roomLabel}\nSchnittstelle – klicken, um in Gewerk ${node.system} zu wechseln`;
  return `<g class="diagram-node node-ghost sys-${node.system}${selected ? ' is-selected' : ''}" data-entity="node" data-node-id="${escapeAttribute(node.id)}" data-other-system="${escapeAttribute(node.system)}" data-ghost="true" transform="translate(${formatCoord(layoutNode.x)},${formatCoord(layoutNode.y)})"${sysStyle(context, node.system)}>
    <title>${escapeHtml(tooltip)}</title>
    ${selected ? `<rect class="selection-ring" x="-3.5" y="-3.5" width="${width + 7}" height="${height + 7}" rx="13"/>` : ''}
    <rect class="node-card node-card--ghost" width="${width}" height="${height}" rx="10"/>
    <text class="node-tag" x="12" y="18">${escapeHtml(node.id)}</text>
    <text class="node-name" x="12" y="35">${escapeHtml(name)}</text>
    <text class="node-sub" x="12" y="50">${escapeHtml(`↗ ${node.system} · ${layoutNode.roomLabel}`)}</text>
  </g>`;
}

/** Kompakte Gerätekarte der Ortsansicht (Farbe nach Gewerk). */
function renderOrtDevice(layoutNode: LayoutNode, context: RenderContext): string {
  const { options } = context;
  const node = layoutNode.node;
  const display = nodeDisplay(node, context);
  const selected = options.selection?.kind === 'node' && options.selection.nodeId === node.id;
  const width = layoutNode.width;
  const height = layoutNode.height;
  const name = node.name?.trim() || node.id;
  const info = options.resolved?.[node.id];
  const tag = info?.tag ?? resolveNodeBmk(node, layoutNode.roomLabel || node.location_id).tag;
  const slotSize = 22;
  const textX = options.showSymbols ? 40 : 10;
  const maxChars = Math.max(10, Math.floor((width - textX - 8) / 6.2));
  const tooltip = nodeTooltip(layoutNode, tag, `${node.type} · ${node.system}`);
  return `<g class="diagram-node node-leaf node-ort-device sys-${node.system}${selected ? ' is-selected' : ''}" data-entity="node" data-node-id="${escapeAttribute(node.id)}" transform="translate(${formatCoord(layoutNode.x)},${formatCoord(layoutNode.y)})"${sysStyle(context, node.system)}>
    <title>${escapeHtml(tooltip)}</title>
    ${selected ? `<rect class="selection-ring" x="-3" y="-3" width="${width + 6}" height="${height + 6}" rx="11"/>` : ''}
    <rect class="node-card ort-device-card" width="${width}" height="${height}" rx="8"/>
    <rect class="node-accent" x="0" y="8" width="3" height="${height - 16}" rx="1.5"/>
    ${options.showSymbols ? renderSymbolSlot(display, 9, (height - slotSize) / 2, slotSize) : ''}
    <text class="node-name ort-device-name" x="${textX}" y="23">${escapeHtml(truncate(node.id, maxChars))}</text>
    <text class="node-sub ort-device-sub" x="${textX}" y="39">${escapeHtml(truncate(name, maxChars))}</text>
    <text class="node-ort-sys" x="${width - 8}" y="52" text-anchor="end">${escapeHtml(node.system)}</text>
  </g>`;
}

function renderContainer(container: LayoutContainer): string {
  const { width, height } = container;
  const header = container.kind === 'building' ? 36 : container.kind === 'floor' ? 28 : 26;
  return `<g class="ort-container ort-container--${container.kind}" data-space-id="${escapeAttribute(container.id)}" transform="translate(${formatCoord(container.x)},${formatCoord(container.y)})">
    <rect class="ort-container-card" width="${formatCoord(width)}" height="${formatCoord(height)}" rx="10"/>
    <rect class="ort-container-header" width="${formatCoord(width)}" height="${header}" rx="10"/>
    <rect class="ort-container-header-fill" y="${header - 10}" width="${formatCoord(width)}" height="10"/>
    <text class="ort-container-title" x="14" y="${container.kind === 'building' ? 24 : 19}">${escapeHtml(container.label)}</text>
    <text class="ort-container-sub" x="${formatCoord(width - 14)}" y="${container.kind === 'building' ? 24 : 19}" text-anchor="end">${escapeHtml(container.sublabel)}</text>
  </g>`;
}

function pathData(points: LayoutPoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${formatCoord(point.x)} ${formatCoord(point.y)}`)
    .join(' ');
}

function edgeTooltip(edge: Edge): string {
  const from = `${edge.from}${edge.from_port ? `:${edge.from_port}` : ''}`;
  const to = `${edge.to}${edge.to_port ? `:${edge.to_port}` : ''}`;
  const ring = edge.ring_id ? ` · Ring ${edge.ring_id}` : '';
  return `${edge.id}${edge.tag ? ` · ${edge.tag}` : ''} · ${edge.system}${edge.role ? ` · ${edge.role}` : ''}${ring}\n${from} → ${to}\n${edge.cable_type} · ${formatDecimal(edge.length_m)} m`;
}

function renderEdge(layoutEdge: LayoutEdge, context: RenderContext): string {
  const { options } = context;
  const { edge, points, kind } = layoutEdge;
  const selected = options.selection?.kind === 'edge' && options.selection.edgeId === edge.id;
  if (points.length < 2) return '';
  const d = pathData(points);
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const showAnchors = kind === 'edge' || kind === 'interface-overlay';
  const endpointDots =
    (showAnchors && !layoutEdge.fromPort
      ? `<circle class="edge-anchor" cx="${formatCoord(first.x)}" cy="${formatCoord(first.y)}" r="3.4"/>`
      : '') +
    (showAnchors && !layoutEdge.toPort
      ? `<circle class="edge-anchor" cx="${formatCoord(last.x)}" cy="${formatCoord(last.y)}" r="3.4"/>`
      : '');
  const systemClass = edge.system;
  const extraClass =
    kind === 'interface-overlay'
      ? ' edge-interface-overlay'
      : kind === 'cable' || kind === 'cable-interface'
        ? ' edge-cable'
        : '';
  return `<g class="diagram-edge sys-${systemClass} kind-${kind}${extraClass}${selected ? ' is-selected' : ''}" data-entity="edge" data-edge-id="${escapeAttribute(edge.id)}"${sysStyle(context, edge.system)}>
    <title>${escapeHtml(edgeTooltip(edge))}</title>
    <path class="edge-hit" d="${d}"/>
    ${selected ? `<path class="edge-halo" d="${d}"/>` : ''}
    <path class="edge-line" d="${d}"/>
    ${endpointDots}
  </g>`;
}

function pathPointAt(points: LayoutPoint[], fraction: number): LayoutPoint | null {
  if (points.length === 0) return null;
  if (points.length === 1) return points[0]!;
  const segmentLengths: number[] = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    segmentLengths.push(length);
    total += length;
  }
  if (total === 0) return points[0]!;
  let remaining = total * Math.min(1, Math.max(0, fraction));
  for (let index = 0; index < segmentLengths.length; index += 1) {
    const length = segmentLengths[index]!;
    const a = points[index]!;
    const b = points[index + 1]!;
    if (remaining <= length || index === segmentLengths.length - 1) {
      const t = length === 0 ? 0 : Math.min(1, remaining / length);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= length;
  }
  return points[points.length - 1]!;
}

function pathMidpoint(points: LayoutPoint[]): LayoutPoint | null {
  return pathPointAt(points, 0.5);
}

function renderEdgeLabel(layoutEdge: LayoutEdge, context: RenderContext): string {
  const { edge, kind } = layoutEdge;
  if (kind !== 'edge') return '';
  const { line1, line2 } = edgeLabelLines(edge);
  const title = `${line1} · ${line2}`;
  const mode = layoutEdge.labelMode === 'full' && layoutEdge.labelBox ? 'full' : 'tag';
  let box = layoutEdge.labelBox;
  if (!box) {
    const midpoint = pathMidpoint(layoutEdge.points);
    if (!midpoint) return '';
    const pill = measureEdgeTagPill(edge);
    box = {
      x: midpoint.x - pill.width / 2,
      y: midpoint.y - pill.height / 2,
      width: pill.width,
      height: pill.height,
    };
  }
  const { x, y, width, height } = box;
  if (mode === 'full') {
    // Kompakte Annotation statt Karte: halbtransparenter Hintergrund ohne
    // Rahmen/Schatten, schmale Gewerke-Farbkante, Tag fett, Kabel darunter klein.
    return `<g class="edge-label edge-label--full sys-${edge.system}" transform="translate(${formatCoord(x)},${formatCoord(y)})" data-edge-id="${escapeAttribute(edge.id)}"${sysStyle(context, edge.system)}>
    <title>${escapeHtml(title)}</title>
    <rect class="edge-label-bg" width="${formatCoord(width)}" height="${formatCoord(height)}" rx="4"/>
    <rect class="edge-label-accent" x="0.8" y="3" width="2.6" height="${formatCoord(Math.max(8, height - 6))}" rx="1.3"/>
    <text class="edge-label-tag" x="8" y="10.2">${escapeHtml(line1)}</text>
    <text class="edge-label-sub" x="8" y="20.1">${escapeHtml(line2)}</text>
  </g>`;
  }
  return `<g class="edge-label edge-label--tag sys-${edge.system}" transform="translate(${formatCoord(x)},${formatCoord(y)})" data-edge-id="${escapeAttribute(edge.id)}"${sysStyle(context, edge.system)}>
    <title>${escapeHtml(title)}</title>
    <rect class="edge-label-bg" width="${formatCoord(width)}" height="${formatCoord(height)}" rx="${formatCoord(height / 2)}"/>
    <text class="edge-label-tag" x="${formatCoord(width / 2)}" y="${formatCoord(height / 2 + 3)}" text-anchor="middle">${escapeHtml(line1)}</text>
  </g>`;
}

function portTooltip(layoutPort: LayoutPort, display: SymbolDisplay): string {
  const port = layoutPort.port;
  const lines = [
    `${port.id} · ${port.device_type}${port.label ? ` · ${port.label}` : ''}`,
    `Knoten ${layoutPort.nodeId} · Richtung ${port.direction}`,
    `${display.label}${display.status === 'placeholder' ? ' (Platzhalter)' : ''}`,
  ];
  return lines.join('\n');
}

function renderPort(layoutPort: LayoutPort, context: RenderContext): string {
  const { options } = context;
  const { port, nodeId } = layoutPort;
  const node = options.layout.nodes.find((candidate) => candidate.id === nodeId)?.node;
  if (!node) return '';
  const display = portDisplay(node, port, context);
  const selected =
    options.selection?.kind === 'port' &&
    options.selection.nodeId === nodeId &&
    options.selection.portId === port.id;
  const width = layoutPort.width;
  const height = layoutPort.height;
  const base = `class="diagram-port sys-${node.system}${selected ? ' is-selected' : ''}" data-entity="port" data-node-id="${escapeAttribute(nodeId)}" data-port-id="${escapeAttribute(port.id)}" transform="translate(${formatCoord(layoutPort.x)},${formatCoord(layoutPort.y)})"${sysStyle(context, node.system)}`;
  const title = `<title>${escapeHtml(portTooltip(layoutPort, display))}</title>`;

  if (options.portDetail === 'dot') {
    return `<g ${base}>
      ${title}
      ${selected ? `<rect class="port-ring" x="-3" y="-3" width="${width + 6}" height="${height + 6}" rx="9"/>` : ''}
      <rect class="port-dot-box" width="${width}" height="${height}" rx="6"/>
      <circle class="port-dot" cx="${width / 2}" cy="${height / 2}" r="3"/>
    </g>`;
  }

  const miniSlot = options.showSymbols
    ? renderSymbolSlot(display, 11.5, (height - 14) / 2, 14, true)
    : '';
  return `<g ${base}>
    ${title}
    ${selected ? `<rect class="port-ring" x="-2.5" y="-2.5" width="${width + 5}" height="${height + 5}" rx="7.5"/>` : ''}
    <rect class="port-box" width="${width}" height="${height}" rx="5"/>
    <circle class="port-pin" cx="7" cy="${height / 2}" r="2.3"/>
    ${miniSlot}
    <text class="port-label" x="${options.showSymbols ? 29 : 13}" y="${height / 2 + 3.3}">${escapeHtml(portDisplayText(port))}</text>
  </g>`;
}

/**
 * Rendert den vollständigen, interaktiven SVG-Inhalt des Diagramms als
 * Zeichenkette. Alle Projektdaten werden HTML-escaped; Symbolinhalte sind
 * bereits durch den SymbolStore bereinigt.
 */
export function renderDiagramViewport(options: DiagramRenderOptions): string {
  const context: RenderContext = {
    options,
    nodeDisplays: new Map(),
    portDisplays: new Map(),
  };
  const { layout } = options;
  const isOrt = layout.viewMode === 'ort';

  const nodes = [...layout.nodes].sort((a, b) => {
    // Geister hinter regulären Karten zeichnen, ausgewählte ganz oben.
    const ghostRank = (node: LayoutNode) => (node.ghost ? 0 : 1);
    const selectedRank = (node: LayoutNode) =>
      options.selection?.kind === 'node' && options.selection.nodeId === node.id ? 2 : 0;
    return (
      ghostRank(a) - ghostRank(b) ||
      selectedRank(a) - selectedRank(b) ||
      a.id.localeCompare(b.id)
    );
  });
  const edges = [...layout.edges].sort((a, b) => {
    const isSelected = (edge: LayoutEdge) =>
      options.selection?.kind === 'edge' && options.selection.edgeId === edge.id ? 1 : 0;
    return isSelected(a) - isSelected(b) || a.id.localeCompare(b.id);
  });
  const ports = layout.nodes.flatMap((node) => node.ports);

  // Ebenen: Gruppen/Ortsrahmen unten, Kanten darüber, Labels, Karten, Ports oben.
  const groupMarkup = (layout.groups ?? []).map((group) => renderInterfaceGroup(group)).join('');
  const ortContainerMarkup = isOrt
    ? layout.containers.map((container) => renderContainer(container)).join('')
    : '';
  const containerMarkup = `${groupMarkup}${ortContainerMarkup}`;
  const nodeMarkup = nodes
    .map((node) => {
      // In der Elternkarte integrierte Knoten werden dort gerendert, nicht als
      // eigene Karte in der Kartenebene.
      if (!isOrt && node.embeddedIn) return '';
      return node.ghost
        ? renderGhostNode(node, context)
        : isOrt
          ? renderOrtDevice(node, context)
          : renderTechnikNode(node, context);
    })
    .join('');
  const edgeMarkup = edges.map((edge) => renderEdge(edge, context)).join('');
  const edgeLabelMarkup = options.showEdgeLabels
    ? layout.edges.map((edge) => renderEdgeLabel(edge, context)).join('')
    : '';

  const { x, y, scale } = options.viewport;
  return `<g id="diagram-viewport" transform="translate(${formatCoord(x)} ${formatCoord(y)}) scale(${formatCoord(scale)})">
    ${containerMarkup ? `<g class="layer-containers">${containerMarkup}</g>` : ''}
    <g class="layer-edges">${edgeMarkup}</g>
    ${edgeLabelMarkup ? `<g class="layer-edge-labels">${edgeLabelMarkup}</g>` : ''}
    <g class="layer-leaves">${nodeMarkup}</g>
    <g class="layer-ports">${ports.map((port) => renderPort(port, context)).join('')}</g>
  </g>`;
}
