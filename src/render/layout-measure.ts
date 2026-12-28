import { resolveNodeBmk } from '../domain/bmk';
import type { Edge, Space } from '../domain/types';
import type { InterfaceBadge, LayoutDirection, LayoutPort, NodeSize, PortDetail } from './layout-types';
import { interfaceBadgeText } from './layout-types';
import { formatDecimal } from './escape';
import type { Port, ProjectNode } from '../domain/types';

/** Abstand zwischen Ports an derselben Seite (wie `elk.spacing.portPort`). */
export const PORT_SPACING = 6;

/** Kompakte Kantenannotations-Maße (müssen zu diagram.css passen). */
export const EDGE_LABEL_HEIGHT = 24;
export const EDGE_LABEL_TAG_HEIGHT = 15;
const EDGE_LABEL_TAG_CHAR = 5.4;
const EDGE_LABEL_SUB_CHAR = 4.3;

export interface EdgeLabelMetrics {
  line1: string;
  line2: string;
  width: number;
  height: number;
}

export function edgeLabelLines(edge: Edge): { line1: string; line2: string } {
  return {
    line1: edge.tag?.trim() || edge.id,
    line2: `${edge.cable_type} · ${formatDecimal(edge.length_m)} m`,
  };
}

/** Vollständiges zweizeiliges Label (Tag + Kabeltyp/Länge) für die ELK-Platzreservierung. */
export function measureEdgeLabel(edge: Edge): EdgeLabelMetrics {
  const { line1, line2 } = edgeLabelLines(edge);
  return {
    line1,
    line2,
    width: Math.ceil(Math.max(line1.length * EDGE_LABEL_TAG_CHAR, line2.length * EDGE_LABEL_SUB_CHAR) + 16),
    height: EDGE_LABEL_HEIGHT,
  };
}

/** Kompakte Tag-Pille als Rückfall, wenn kein vollständiges Label platziert werden kann. */
export function measureEdgeTagPill(edge: Edge): EdgeLabelMetrics {
  const { line1, line2 } = edgeLabelLines(edge);
  return {
    line1,
    line2,
    width: Math.ceil(line1.length * EDGE_LABEL_TAG_CHAR + 14),
    height: EDGE_LABEL_TAG_HEIGHT,
  };
}

/** Höhe der Struktur-Leiste (Summen-Badge + Zuklapp-Schalter) am Kartenfuß. */
export const GROUP_BAR_HEIGHT = 28;
/** Höhe der Portleiste am unteren Kartenrand der Flächenansicht. */
export const PORT_BAR_HEIGHT = 24;
/** Breite der Summen-Badge auf Strukturkarten. */
export function cardBadgeWidth(text: string): number {
  return Math.ceil(text.length * 5.9 + 16);
}

export const EMBEDDED_ROW_HEIGHT = 26;
export const EMBEDDED_ROW_GAP = 6;
export const EMBEDDED_PAD_TOP = 8;

export function interfaceFooterHeight(count: number): number {
  return count > 0 ? count * 18 + 6 : 0;
}

/** Höhe des integrierten Komponentenbereichs (kantenlose Kinder) in einer Karte. */
export function embeddedPanelHeight(count: number): number {
  if (count <= 0) return 0;
  return EMBEDDED_PAD_TOP + count * EMBEDDED_ROW_HEIGHT + (count - 1) * EMBEDDED_ROW_GAP;
}

export function embeddedRowText(node: ProjectNode): string {
  const name = node.name?.trim() || node.id;
  return `${node.id} · ${name}`;
}

export function embeddedPanelWidth(nodes: readonly ProjectNode[]): number {
  let max = 0;
  for (const node of nodes) {
    const width = Math.ceil(embeddedRowText(node).length * 6.3 + 46);
    if (width > max) max = width;
  }
  return max;
}

export function portDisplayText(port: Port): string {
  const label = port.label.trim();
  return label.length > 0 && label !== port.id ? `${port.id} · ${label}` : port.id;
}

export function portSide(port: Port, direction: LayoutDirection): LayoutPort['side'] {
  if (direction === 'RIGHT') {
    if (port.direction === 'in') return 'WEST';
    return 'EAST';
  }
  if (port.direction === 'in') return 'NORTH';
  return 'SOUTH';
}

export function portSize(port: Port, detail: PortDetail): { width: number; height: number } {
  if (detail === 'dot') return { width: 12, height: 12 };
  // 33 px Zuschlag = Pin (ca. 11 px) + Mini-Symbol-Slot (14 px) + Abstände;
  // der Slot wird immer reserviert, damit „Symbole anzeigen“ ohne Relayout schaltet.
  const width = Math.max(46, Math.round(portDisplayText(port).length * 5.8 + 33));
  return { width, height: 20 };
}

export interface NodeMeasureInput {
  node: ProjectNode;
  location: Space | undefined;
  /** Bereits aufgelöster Tag (sonst aus BMK/Raum abgeleitet). */
  tag?: string;
  portDetail: PortDetail;
  direction: LayoutDirection;
  collapsed: boolean;
  interfaces: readonly InterfaceBadge[];
  /** true, wenn der Knoten Ports anzeigt (nicht im Geister-/Overlay-Modus). */
  withPorts?: boolean;
  /** Sichtbare, kantenlose Kindknoten, die in dieser Karte integriert werden. */
  embedded?: readonly ProjectNode[];
  /** Text der Summen-Badge; nur gesetzt bei aufgeklappten Strukturkarten der Flächenansicht. */
  groupBarText?: string;
  /** Reserviert 24 px am Kartenfuß für die Portleiste der Flächenansicht. */
  reservePortBar?: boolean;
}

export function measureNodeCard(input: NodeMeasureInput): NodeSize {
  const { node, portDetail, direction, collapsed, interfaces } = input;
  const tag = input.tag ?? resolveNodeBmk(node, input.location).tag;
  const name = node.name?.trim() || node.id;
  const textWidth = Math.max(tag.length * 6.4, name.length * 6.9, 150);

  const sideGroups = new Map<string, { count: number; length: number }>();
  if ((input.withPorts ?? true) && portDetail !== 'hidden') {
    for (const port of node.ports ?? []) {
      const side = portSide(port, direction);
      const size = portSize(port, portDetail);
      const horizontal = side === 'NORTH' || side === 'SOUTH';
      const group = sideGroups.get(side) ?? { count: 0, length: 0 };
      group.count += 1;
      group.length += horizontal ? size.width : size.height;
      sideGroups.set(side, group);
    }
  }
  let portRowWidth = 0;
  let portColumnHeight = 0;
  for (const group of sideGroups.values()) {
    const span = group.length + Math.max(0, group.count - 1) * PORT_SPACING + 16;
    if (direction === 'RIGHT') portColumnHeight = Math.max(portColumnHeight, span);
    else portRowWidth = Math.max(portRowWidth, span);
  }

  const badgeWidth = interfaces.reduce(
    (max, badge) => Math.max(max, interfaceBadgeText(badge).length * 5.9 + 34),
    0,
  );
  const footerHeight = interfaceFooterHeight(interfaces.length);
  const embeddedNodes = collapsed ? [] : (input.embedded ?? []);
  const embeddedHeight = embeddedPanelHeight(embeddedNodes.length);
  const embeddedWidth = embeddedPanelWidth(embeddedNodes);
  const groupBarText = collapsed ? undefined : input.groupBarText;
  const groupBarWidth = groupBarText ? cardBadgeWidth(groupBarText) + 56 : 0;
  const groupBarHeight = groupBarText ? GROUP_BAR_HEIGHT : 0;
  const hasVisiblePorts =
    (input.withPorts ?? true) && portDetail !== 'hidden' && (node.ports?.length ?? 0) > 0;
  const portReserve = input.reservePortBar && hasVisiblePorts ? PORT_BAR_HEIGHT : 0;

  if (collapsed) {
    const baseWidth = Math.max(Math.min(352, Math.max(252, Math.round(textWidth + 96))), portRowWidth);
    return {
      width: Math.max(baseWidth, badgeWidth, groupBarWidth),
      height: Math.max(72, portColumnHeight) + footerHeight + portReserve,
    };
  }
  const baseWidth = Math.max(
    Math.min(310, Math.max(196, Math.round(textWidth + 72))),
    portRowWidth,
    embeddedWidth,
  );
  return {
    width: Math.max(baseWidth, badgeWidth, groupBarWidth),
    height:
      Math.max(60, portColumnHeight) + footerHeight + embeddedHeight + groupBarHeight + portReserve,
  };
}
