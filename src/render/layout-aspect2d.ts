import { resolveNodeBmk } from '../domain/bmk';
import { isDistributionType, resolveProjectDefinitions } from '../domain/definitions';
import { buildSpaceIndex } from '../domain/spaces';
import type { Edge, Project, ProjectNode, Space, System } from '../domain/types';
import {
  EMBEDDED_PAD_TOP,
  EMBEDDED_ROW_GAP,
  EMBEDDED_ROW_HEIGHT,
  GROUP_BAR_HEIGHT,
  PORT_BAR_HEIGHT,
  embeddedPanelHeight,
  interfaceFooterHeight,
  measureEdgeLabel,
  measureEdgeTagPill,
  measureNodeCard,
  PORT_SPACING,
  portSize,
} from './layout-measure';
import {
  detectRings,
  layoutRingChain,
  type RingCandidate,
  type RingChainGeometry,
} from './layout-ring';
import {
  buildInterfaceRefs,
  computeVisibleSystemTree,
  labelCandidatesOnPath,
  nodeRoom,
  pathMidpoint,
  roleLabel,
  simplifyOrthogonal,
  type VisibleEntry,
  type VisibleSystemTree,
} from './layout-technik';
import {
  computeBounds,
  type DiagramLayout,
  type DiagramLayoutOptions,
  type InterfaceBadge,
  type LayoutBox,
  type LayoutEdge,
  type LayoutGroup,
  type LayoutNode,
  type LayoutPoint,
  type LayoutPort,
  type NodeSize,
} from './layout-types';
import {
  DIR_DX,
  DIR_DY,
  ROUTE_DIR_EAST,
  ROUTE_DIR_NORTH,
  ROUTE_DIR_SOUTH,
  ROUTE_DIR_WEST,
  addPathToOccupancy,
  buildLaneGrid,
  createLaneOccupancy,
  createLaneRouter,
  type LaneGrid,
  type LaneOccupancy,
  type RouteDir,
} from './lane-router';
import type { Rect } from './router';

const ROOT_PAD = 28;
/** Sichtbarer Abstand zwischen Karten bzw. zwischen gedachten Bereichen. */
const GUTTER = 36;
/** Unsichtbarer Rand eines gedachten Bereichs (Portal-/Korridorreserve). */
const REGION_PAD = 12;
/** Abstand der Routen zu Karten und Länge des Lot-Stubs vom Kartenrand. */
const ROUTE_CLEARANCE = 10;
const BEND_PENALTY = 40;
/** Mindestlänge jedes Segments zwischen zwei Knicken. */
const MIN_SEGMENT_LENGTH = 10;
/** Mindestabstand der Anschlusspunkte auf einer Kartenseite und Mindestreserve zum Rand. */
const ANCHOR_MARGIN = 12;
const ANCHOR_SPACING = 12;
/** Mindestabstand paralleler Leitungen (Belegungspuffer). */
const ROUTE_MIN_PARALLEL = 8;
/** Kostenfaktor für belegte Spuren im weichen Ausweichmodus. */
const SOFT_OCCUPANCY_PENALTY = 8;
/** Biegezuschlag bei der Auswahl günstiger Karten-Seitenpaare. */
const SIDE_SELECTION_BEND_PENALTY = 80;
/** Höchstzahl probeweise gerouteter Seitenpaare je Kante. */
const SIDE_SELECTION_CANDIDATES = 6;
/** Lastzuschlag bei der Seitenwahl, damit Anschlüsse nicht an einer Seite überlaufen. */
const SIDE_LOAD_PENALTY = 220;
/** Deterministische Reihenfolge der Kartenseiten. */
const CARD_SIDES: readonly CardSide[] = ['top', 'right', 'bottom', 'left'];

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Ziel-Seitenverhältnis: explizit (Tests/Export) oder automatisch aus der Zeichenfläche. */
export function resolveTargetAspect(options: Pick<DiagramLayoutOptions, 'canvasAspect' | 'targetAspectRatio'>): number {
  if (
    typeof options.targetAspectRatio === 'number' &&
    Number.isFinite(options.targetAspectRatio) &&
    options.targetAspectRatio > 0
  ) {
    return options.targetAspectRatio;
  }
  const canvas = options.canvasAspect;
  if (Number.isFinite(canvas) && canvas > 0) return Math.min(1.85, Math.max(1.3, canvas));
  return 1.414;
}

interface Item {
  nodeId: string;
  /** Strukturknoten mit sichtbaren Kindern oder Ringblock: besitzt einen gedachten Bereich. */
  isGroup: boolean;
  /** Bereichsgröße (inkl. REGION_PAD) bei Gruppen, sonst Kartengröße. */
  width: number;
  height: number;
  cardWidth: number;
  cardHeight: number;
  children: Item[];
  ringBlocks: RingBlock[];
  /** Direkte Kinder (Bereiche/Karten) + eingebettete Zeilen (nur Dokumentation). */
  directChildIds: string[];
  embeddedIds: string[];
  /** Kindplatzierungen relativ zur linken oberen Ecke des Bereichs. */
  childOffsets: Array<{ item: Item; x: number; y: number }>;
  ringOffsets: Array<{ block: RingBlock; x: number; y: number }>;
}

interface RingBlock {
  candidate: RingCandidate;
  geometry: RingChainGeometry;
  rootId: string;
  deviceIds: string[];
  /** Absolute linke obere Ecke des Ringmoduls (nach der Platzierung gesetzt). */
  originX: number;
  originY: number;
}

interface PackedEntry {
  item: Item;
  x: number;
  y: number;
}

interface PackedGroup {
  width: number;
  height: number;
  cols: number;
  rows: number;
  entries: PackedEntry[];
}

interface PackedGridItem {
  width: number;
  height: number;
}

/**
 * Deterministisches Shelf-Packing mit fester Spaltenbreite (max. Breite) und
 * Zeilenhöhe (max. Höhe): evaluiert die Spaltenzahlen 1…n und wählt die beste
 * Annäherung ans Ziel-Seitenverhältnis (Tie-Break: kleinere Fläche, mehr Spalten).
 */
function packGrid<T>(
  items: readonly T[],
  measure: (item: T) => PackedGridItem,
  targetAspect: number,
  gutter: number,
): { width: number; height: number; cols: number; rows: number; entries: Array<{ item: T; x: number; y: number }> } {
  const n = items.length;
  if (n === 0) return { width: 0, height: 0, cols: 0, rows: 0, entries: [] };
  const dims = items.map(measure);
  const cellWidth = Math.max(...dims.map((dim) => dim.width));
  const cellHeight = Math.max(...dims.map((dim) => dim.height));
  const aspect = Number.isFinite(targetAspect) && targetAspect > 0 ? targetAspect : 1.414;
  let best: { cols: number; rows: number; width: number; height: number; score: number; area: number } | null = null;

  for (let cols = 1; cols <= n; cols += 1) {
    const rows = Math.ceil(n / cols);
    const width = cols * cellWidth + (cols - 1) * gutter;
    const height = rows * cellHeight + (rows - 1) * gutter;
    const score = Math.abs(Math.log(Math.max(width, 1) / Math.max(height, 1) / aspect));
    const area = width * height;
    if (
      !best ||
      score < best.score - 1e-9 ||
      (Math.abs(score - best.score) <= 1e-9 &&
        (area < best.area - 1e-6 || (Math.abs(area - best.area) <= 1e-6 && cols > best.cols)))
    ) {
      best = { cols, rows, width, height, score, area };
    }
  }

  const chosen = best!;
  const { cols, rows } = chosen;
  const entries = items.map((item, index) => {
    const dim = dims[index]!;
    const row = Math.floor(index / cols);
    const col = index % cols;
    return {
      item,
      x: col * (cellWidth + gutter) + (cellWidth - dim.width) / 2,
      y: row * (cellHeight + gutter) + (cellHeight - dim.height) / 2,
    };
  });
  return { width: chosen.width, height: chosen.height, cols, rows, entries };
}

function overlaps(a: LayoutBox, b: LayoutBox, gap: number): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

interface BuildState {
  project: Project;
  options: DiagramLayoutOptions;
  targetAspect: number;
  spaceIndex: Map<string, Space>;
  tree: VisibleSystemTree;
  entries: Map<string, VisibleEntry>;
  firstById: Map<string, ProjectNode>;
  interfacesByNode: Map<string, InterfaceBadge[]>;
  embeddedByParent: Map<string, ProjectNode[]>;
  embeddedNodeIds: Set<string>;
  ringDevicesByRoot: Map<string, RingBlock[]>;
  ringDeviceIds: Set<string>;
  ringEdgeIds: Set<string>;
  normalChildrenByParent: Map<string, string[]>;
  layoutNodes: Map<string, LayoutNode>;
  layoutPorts: Map<string, LayoutPort>;
  items: Map<string, Item>;
  ghostNodes: Map<string, ProjectNode>;
  ghostOrder: string[];
  overlayEdgeIds: Set<string>;
  roots: string[];
  groups: LayoutGroup[];
}

function visiblePorts(node: ProjectNode, options: DiagramLayoutOptions): NonNullable<ProjectNode['ports']> {
  if (options.portDetail === 'hidden') return [];
  return node.ports ?? [];
}

function sortedChildren(state: BuildState, ids: readonly string[]): string[] {
  const tagOf = (id: string): string => {
    const node = state.firstById.get(id);
    if (!node) return id;
    return resolveNodeBmk(node, state.spaceIndex.get(node.location_id)).tag;
  };
  return [...ids].sort((a, b) => cmpStr(tagOf(a), tagOf(b)) || cmpStr(a, b));
}

function countBadge(count: number): string {
  return `${count} ${count === 1 ? 'Element' : 'Elemente'}`;
}

/** Kartengröße eines Knotens (einheitliche Karte, auch für Strukturknoten). */
function cardSize(
  state: BuildState,
  nodeId: string,
  isStructure: boolean,
): { size: NodeSize; badgeText?: string } {
  const layoutNode = state.layoutNodes.get(nodeId)!;
  const node = layoutNode.node;
  const entry = state.entries.get(nodeId)!;
  const location = state.spaceIndex.get(node.location_id);
  const tag = resolveNodeBmk(node, location).tag;
  const embedded = entry.collapsed ? [] : (state.embeddedByParent.get(nodeId) ?? []);
  const badgeText = !entry.collapsed && isStructure ? countBadge(entry.descendantCount) : undefined;
  const ports = visiblePorts(node, state.options);
  const size = measureNodeCard({
    node,
    location,
    tag,
    portDetail: state.options.portDetail,
    direction: 'DOWN',
    collapsed: entry.collapsed,
    interfaces: layoutNode.interfaces,
    embedded,
    groupBarText: badgeText,
    reservePortBar: ports.length > 0,
  });
  return { size, badgeText };
}

interface RegionVariant {
  width: number;
  height: number;
  childOffsets: Array<{ item: Item; x: number; y: number }>;
  ringOffsets: Array<{ block: RingBlock; x: number; y: number }>;
}

function buildItem(state: BuildState, nodeId: string): Item {
  const cached = state.items.get(nodeId);
  if (cached) return cached;

  const layoutNode = state.layoutNodes.get(nodeId)!;
  const entry = state.entries.get(nodeId)!;
  const rawChildren = state.normalChildrenByParent.get(nodeId) ?? [];
  const sorted = sortedChildren(state, rawChildren);
  const childItems = sorted.map((childId) => buildItem(state, childId));
  const ringBlocks = state.ringDevicesByRoot.get(nodeId) ?? [];
  const embeddedNodes = entry.collapsed ? [] : (state.embeddedByParent.get(nodeId) ?? []);
  const embeddedIds = embeddedNodes.map((child) => child.id);

  const isGroup = !entry.collapsed && (childItems.length > 0 || ringBlocks.length > 0);

  const item: Item = {
    nodeId,
    isGroup,
    width: 0,
    height: 0,
    cardWidth: 0,
    cardHeight: 0,
    children: childItems,
    ringBlocks,
    directChildIds: [...childItems.map((child) => child.nodeId), ...embeddedIds],
    embeddedIds,
    childOffsets: [],
    ringOffsets: [],
  };

  if (!isGroup) {
    const { size } = cardSize(state, nodeId, false);
    item.width = size.width;
    item.height = size.height;
    item.cardWidth = size.width;
    item.cardHeight = size.height;
    layoutNode.width = size.width;
    layoutNode.height = size.height;
    layoutNode.badgeText = undefined;
    state.items.set(nodeId, item);
    return item;
  }

  // Ringmodul(e): Geräte sind eigenständige Karten im Ringraster.
  const ringEntries: Array<{ block: RingBlock; width: number; height: number }> = [];
  for (const block of ringBlocks) {
    const sizes = new Map<string, NodeSize>();
    for (const deviceId of block.deviceIds) {
      const deviceNode = state.layoutNodes.get(deviceId)!;
      const { size } = cardSize(state, deviceId, false);
      deviceNode.width = size.width;
      deviceNode.height = size.height;
      sizes.set(deviceId, size);
    }
    block.geometry = layoutRingChain(
      block.candidate,
      sizes,
      state.options.canvasAspect,
      state.options.showEdgeLabels,
    );
    ringEntries.push({ block, width: block.geometry.width, height: block.geometry.height });
  }

  const { size: card, badgeText } = cardSize(state, nodeId, true);

  const groupChildren = childItems.filter((child) => child.isGroup);
  const leafChildren = childItems.filter((child) => !child.isGroup);
  // Untergruppen zielen mindestens auf ein leichtes Querformat: Ankerkarte,
  // Bereichsrand und Korridore ergänzen Höhe, sodass das Gesamtbild sonst bei
  // kleinen Zielwerten zu hoch würde.
  const childTarget = Math.max(state.targetAspect, 1.75);
  const groupBlock = packGrid(groupChildren, (child) => child, childTarget, GUTTER);
  const leafBlock = packGrid(leafChildren, (child) => child, childTarget, GUTTER);

  const bodyBlocks: Array<
    | { kind: 'ring'; block: RingBlock; width: number; height: number }
    | { kind: 'group'; group: PackedGroup; width: number; height: number }
  > = [];
  for (const ring of ringEntries) bodyBlocks.push({ kind: 'ring', ...ring });
  if (groupBlock.entries.length > 0) {
    bodyBlocks.push({ kind: 'group', group: groupBlock, width: groupBlock.width, height: groupBlock.height });
  }
  if (leafBlock.entries.length > 0) {
    bodyBlocks.push({ kind: 'group', group: leafBlock, width: leafBlock.width, height: leafBlock.height });
  }
  const bodyW = Math.max(0, ...bodyBlocks.map((block) => block.width));
  let bodyH = 0;
  bodyBlocks.forEach((block, index) => {
    bodyH += block.height;
    if (index > 0) bodyH += GUTTER;
  });

  const makeVariant = (mode: 'below' | 'beside'): RegionVariant => {
    const contentW = mode === 'below' ? Math.max(card.width, bodyW) : card.width + GUTTER + bodyW;
    const contentH = mode === 'below' ? card.height + GUTTER + bodyH : Math.max(card.height, bodyH);
    const width = contentW + REGION_PAD * 2;
    const height = contentH + REGION_PAD * 2;
    const bodyX = mode === 'below' ? REGION_PAD + (contentW - bodyW) / 2 : REGION_PAD + card.width + GUTTER;
    const bodyY =
      mode === 'below' ? REGION_PAD + card.height + GUTTER : REGION_PAD + (contentH - bodyH) / 2;
    const childOffsets: RegionVariant['childOffsets'] = [];
    const ringOffsets: RegionVariant['ringOffsets'] = [];
    let cursorY = bodyY;
    for (const block of bodyBlocks) {
      const blockX = bodyX + (bodyW - block.width) / 2;
      if (block.kind === 'ring') {
        ringOffsets.push({ block: block.block, x: blockX, y: cursorY });
      } else {
        for (const pos of block.group.entries) {
          childOffsets.push({ item: pos.item, x: blockX + pos.x, y: cursorY + pos.y });
        }
      }
      cursorY += block.height + GUTTER;
    }
    return { width, height, childOffsets, ringOffsets };
  };

  // Ankerkarte steht immer oben links; das Kinderraster darf darunter oder
  // daneben liegen – gewählt wird die bessere Annäherung ans Zielverhältnis.
  const below = makeVariant('below');
  const beside = makeVariant('beside');
  // Leichte Präferenz für „unter dem Anker“: bei fast gleicher Annäherung
  // wächst der Baum nach unten weiter, statt die Wurzelbreite aufzublähen.
  const BESIDE_BIAS = 0.04;
  const score = (variant: RegionVariant): number =>
    Math.abs(Math.log(Math.max(variant.width, 1) / Math.max(variant.height, 1) / state.targetAspect));
  const area = (variant: RegionVariant): number => variant.width * variant.height;
  let chosen = below;
  const scoreBelow = score(below);
  const scoreBeside = score(beside) + BESIDE_BIAS;
  if (
    scoreBeside < scoreBelow - 1e-9 ||
    (Math.abs(scoreBeside - scoreBelow) <= 1e-9 && area(beside) < area(below) - 1e-6)
  ) {
    chosen = beside;
  }

  item.width = chosen.width;
  item.height = chosen.height;
  item.cardWidth = card.width;
  item.cardHeight = card.height;
  item.childOffsets = chosen.childOffsets;
  item.ringOffsets = chosen.ringOffsets;
  layoutNode.width = card.width;
  layoutNode.height = card.height;
  layoutNode.badgeText = badgeText;
  state.items.set(nodeId, item);
  return item;
}

function embeddedPanelTopFor(
  layoutNode: LayoutNode,
  embeddedCount: number,
  isGroup: boolean,
  options: DiagramLayoutOptions,
): number {
  const footer = interfaceFooterHeight(layoutNode.interfaces.length);
  const ports = visiblePorts(layoutNode.node, options);
  const portReserve = options.portDetail !== 'hidden' && ports.length > 0 ? PORT_BAR_HEIGHT : 0;
  const contentHeight = layoutNode.height - footer - portReserve;
  const groupBar =
    isGroup && !layoutNode.collapsed && layoutNode.badgeText !== undefined ? GROUP_BAR_HEIGHT : 0;
  return contentHeight - groupBar - embeddedPanelHeight(embeddedCount);
}

function placeItem(state: BuildState, item: Item, boxX: number, boxY: number): void {
  const layoutNode = state.layoutNodes.get(item.nodeId)!;

  if (!item.isGroup) {
    layoutNode.x = boxX;
    layoutNode.y = boxY;
    layoutNode.width = item.width;
    layoutNode.height = item.height;
  } else {
    layoutNode.region = { x: boxX, y: boxY, width: item.width, height: item.height };
    layoutNode.x = boxX + REGION_PAD;
    layoutNode.y = boxY + REGION_PAD;
    layoutNode.width = item.cardWidth;
    layoutNode.height = item.cardHeight;
    for (const offset of item.childOffsets) {
      placeItem(state, offset.item, boxX + offset.x, boxY + offset.y);
    }
    for (const offset of item.ringOffsets) {
      const originX = boxX + offset.x;
      const originY = boxY + offset.y;
      offset.block.originX = originX;
      offset.block.originY = originY;
      for (const deviceId of offset.block.deviceIds) {
        const deviceNode = state.layoutNodes.get(deviceId)!;
        const placement = offset.block.geometry.placements.get(deviceId);
        if (!placement) continue;
        deviceNode.x = originX + placement.x;
        deviceNode.y = originY + placement.y;
        deviceNode.width = placement.width;
        deviceNode.height = placement.height;
        if (!deviceNode.ringId) deviceNode.ringId = offset.block.candidate.id;
      }
    }
  }

  // Eingebettete, kantenlose Blattkinder (integrierte Zeile in der Karte).
  if (item.embeddedIds.length > 0) {
    const embeddedNodes = (state.embeddedByParent.get(item.nodeId) ?? []).filter((child) =>
      item.embeddedIds.includes(child.id),
    );
    const panelTop = embeddedPanelTopFor(layoutNode, embeddedNodes.length, item.isGroup, state.options);
    embeddedNodes.forEach((childNode, index) => {
      const childLayout = state.layoutNodes.get(childNode.id);
      if (!childLayout) return;
      childLayout.x = layoutNode.x + 10;
      childLayout.y =
        layoutNode.y + panelTop + EMBEDDED_PAD_TOP + index * (EMBEDDED_ROW_HEIGHT + EMBEDDED_ROW_GAP);
      childLayout.width = Math.max(24, layoutNode.width - 20);
      childLayout.height = EMBEDDED_ROW_HEIGHT;
      childLayout.embeddedIn = item.nodeId;
    });
  }
}

function placePorts(state: BuildState): void {
  for (const layoutNode of state.layoutNodes.values()) {
    if (layoutNode.ghost) continue;
    const ports = visiblePorts(layoutNode.node, state.options);
    if (ports.length === 0) continue;
    const sizes = ports.map((port) => portSize(port, state.options.portDetail));
    const totalW = sizes.reduce((sum, dim) => sum + dim.width, 0) + (sizes.length - 1) * PORT_SPACING;
    let cursor = 0;
    ports.forEach((port, index) => {
      const dim = sizes[index]!;
      const key = `${layoutNode.id}:${port.id}`;
      if (state.layoutPorts.has(key)) return;
      // Alle Karten der Flächenansicht tragen ihre Portleiste unten mittig.
      const x = layoutNode.x + Math.max(8, (layoutNode.width - totalW) / 2) + cursor;
      const y = layoutNode.y + layoutNode.height - PORT_BAR_HEIGHT + (PORT_BAR_HEIGHT - dim.height) / 2;
      const layoutPort: LayoutPort = {
        key,
        id: port.id,
        nodeId: layoutNode.id,
        port,
        x,
        y,
        width: dim.width,
        height: dim.height,
        side: 'SOUTH',
      };
      state.layoutPorts.set(key, layoutPort);
      layoutNode.ports.push(layoutPort);
      cursor += dim.width + PORT_SPACING;
    });
  }
}

function cardBox(node: Pick<LayoutNode, 'x' | 'y' | 'width' | 'height'>): LayoutBox {
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

type CardSide = 'top' | 'right' | 'bottom' | 'left';

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sideAlongX(side: CardSide): boolean {
  return side === 'top' || side === 'bottom';
}

function sideNormal(side: CardSide): RouteDir {
  if (side === 'right') return ROUTE_DIR_EAST;
  if (side === 'left') return ROUTE_DIR_WEST;
  if (side === 'bottom') return ROUTE_DIR_SOUTH;
  return ROUTE_DIR_NORTH;
}

/** Wählt die Karten Seite, die dem Ziel zugewandt ist (leichte Präferenz für oben/unten). */
function chooseCardSide(box: LayoutBox, target: LayoutPoint): CardSide {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  if (Math.abs(dx) > Math.abs(dy) * 1.15) return dx >= 0 ? 'right' : 'left';
  return dy >= 0 ? 'bottom' : 'top';
}

/** Endpunkt des Lot-Stubs exakt auf der aufgeblähten Hindernisgrenze der Karte. */
function stubEndPoint(anchor: LayoutPoint, normal: RouteDir, box: LayoutBox): LayoutPoint {
  switch (normal) {
    case ROUTE_DIR_EAST:
      return { x: box.x + box.width + ROUTE_CLEARANCE, y: anchor.y };
    case ROUTE_DIR_WEST:
      return { x: box.x - ROUTE_CLEARANCE, y: anchor.y };
    case ROUTE_DIR_SOUTH:
      return { x: anchor.x, y: box.y + box.height + ROUTE_CLEARANCE };
    default:
      return { x: anchor.x, y: box.y - ROUTE_CLEARANCE };
  }
}

function anchorOnSide(box: LayoutBox, side: CardSide, offset: number): LayoutPoint {
  switch (side) {
    case 'top':
      return { x: box.x + offset, y: box.y };
    case 'bottom':
      return { x: box.x + offset, y: box.y + box.height };
    case 'left':
      return { x: box.x, y: box.y + offset };
    default:
      return { x: box.x + box.width, y: box.y + offset };
  }
}

/** Port-Anschluss: Leiste unten; `from` am Portboden, `to` an der Portoberkante. */
function portAnchorPoint(port: LayoutPort, role: 'from' | 'to'): LayoutPoint {
  return {
    x: port.x + port.width / 2,
    y: role === 'from' ? port.y + port.height : port.y,
  };
}

interface RouteEndpoint {
  edgeId: string;
  role: 'from' | 'to';
  nodeId: string;
  port: LayoutPort | null;
  side: CardSide;
  normal: RouteDir;
  fixed: boolean;
  /** Zielkoordinate entlang der Kartenachse (x bei oben/unten, y bei links/rechts). */
  targetCoord: number;
  anchor: LayoutPoint;
  stubEnd: LayoutPoint;
}

interface RoutedRequest {
  edge: Edge;
  kind: 'edge' | 'interface-overlay';
  ringId?: string;
  label?: string;
  fromSystem?: System;
  toSystem?: System;
  fromPort: LayoutPort | null;
  toPort: LayoutPort | null;
  from: RouteEndpoint;
  to: RouteEndpoint;
  points: LayoutPoint[];
}

function createRouteEndpoint(
  edgeId: string,
  role: 'from' | 'to',
  nodeId: string,
  port: LayoutPort | null,
  ownBox: LayoutBox,
  otherBox: LayoutBox,
): RouteEndpoint {
  if (port) {
    const anchor = portAnchorPoint(port, role);
    return {
      edgeId,
      role,
      nodeId,
      port,
      side: 'bottom',
      normal: ROUTE_DIR_SOUTH,
      fixed: true,
      targetCoord: 0,
      anchor,
      stubEnd: stubEndPoint(anchor, ROUTE_DIR_SOUTH, ownBox),
    };
  }
  const side = chooseCardSide(ownBox, {
    x: otherBox.x + otherBox.width / 2,
    y: otherBox.y + otherBox.height / 2,
  });
  const center = { x: ownBox.x + ownBox.width / 2, y: ownBox.y + ownBox.height / 2 };
  return {
    edgeId,
    role,
    nodeId,
    port: null,
    side,
    normal: sideNormal(side),
    fixed: false,
    targetCoord: 0,
    anchor: center,
    stubEnd: center,
  };
}

/** Referenzpunkt eines Endpunkts für die Seitenwahl (Port oder Kartenmitte). */
function endpointReference(endpoint: RouteEndpoint, box: LayoutBox): LayoutPoint {
  if (endpoint.port) return portAnchorPoint(endpoint.port, endpoint.role);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Repräsentativer Anschluss auf einer Kartenseite (Mitte des zulässigen Bereichs nahe dem Ziel). */
function representativeStub(
  box: LayoutBox,
  side: CardSide,
  targetRef: LayoutPoint,
): { anchor: LayoutPoint; stubEnd: LayoutPoint } {
  const alongX = sideAlongX(side);
  const length = alongX ? box.width : box.height;
  const margin = Math.min(ANCHOR_MARGIN, Math.max(1, length / 2 - 1));
  const raw = alongX ? targetRef.x - box.x : targetRef.y - box.y;
  const offset = clampNumber(raw, margin, length - margin);
  const anchor = anchorOnSide(box, side, offset);
  const normal = sideNormal(side);
  return { anchor, stubEnd: stubEndPoint(anchor, normal, box) };
}

interface SideChoice {
  fromSide: CardSide;
  toSide: CardSide;
  fromStub: LayoutPoint;
  toStub: LayoutPoint;
  score: number;
}

interface SideSelectionContext {
  selectionRouter: ReturnType<typeof createLaneRouter>;
  refs: Map<RouteEndpoint, LayoutPoint>;
  routeCosts: Map<string, number | null>;
}

/**
 * Baut das gemeinsame Auswahlraster und den Router für die probeweise
 * Seitenpaar-Auswahl. Beides bleibt über mehrere Durchläufe unverändert.
 */
function prepareSideSelection(
  requests: readonly RoutedRequest[],
  cardBoxOf: (nodeId: string) => LayoutBox,
  obstacles: readonly Rect[],
): SideSelectionContext | null {
  const selectionTerminals: LayoutPoint[] = [];
  const refs = new Map<RouteEndpoint, LayoutPoint>();
  for (const request of requests) {
    const fromBox = cardBoxOf(request.from.nodeId);
    const toBox = cardBoxOf(request.to.nodeId);
    const fromRef = endpointReference(request.to, toBox);
    const toRef = endpointReference(request.from, fromBox);
    refs.set(request.from, fromRef);
    refs.set(request.to, toRef);
    for (const endpoint of [request.from, request.to]) {
      const box = cardBoxOf(endpoint.nodeId);
      if (endpoint.fixed) {
        selectionTerminals.push(endpoint.stubEnd);
      } else {
        const ref = refs.get(endpoint)!;
        for (const side of CARD_SIDES) {
          selectionTerminals.push(representativeStub(box, side, ref).stubEnd);
        }
      }
    }
  }
  if (selectionTerminals.length === 0) return null;
  const selectionGrid = buildLaneGrid(obstacles, {
    clearance: ROUTE_CLEARANCE,
    bendPenalty: SIDE_SELECTION_BEND_PENALTY,
    terminalPoints: selectionTerminals,
    outerOffset: ROUTE_CLEARANCE + 8,
    boundaryPenalty: 0.25,
    terminalPenalty: 0.05,
    minParallel: ROUTE_MIN_PARALLEL,
    markTerminals: false,
  });
  return {
    selectionRouter: createLaneRouter(selectionGrid),
    refs,
    routeCosts: new Map<string, number | null>(),
  };
}

/**
 * Wählt für jede Kante das günstigste erreichbare Seitenpaar der Endkarten.
 * Ports bleiben fest; freie Enden dürfen auf jeder der vier Kartenseiten
 * andocken. Als Kostenmaß dienen Weglänge, Biegezuschläge und Hindernisse aus
 * einem gemeinsamen, hindernisbehafteten Auswahlraster.
 */
function selectSidePairs(
  requests: readonly RoutedRequest[],
  cardBoxOf: (nodeId: string) => LayoutBox,
  context: SideSelectionContext | null,
): void {
  if (!context) return;
  const { selectionRouter, refs, routeCosts } = context;

  // Belegung je Kartenseite: feste Ports zählen mit, freie Enden werden
  // fortlaufend ergänzt. Die Kapazität entspricht der Zahl der Anschlüsse, die
  // mit dem regulären Ankerabstand auf die Seite passen.
  const sideUsage = new Map<string, number>();
  const sideKey = (nodeId: string, side: CardSide): string => `${nodeId}:${side}`;
  const bumpSide = (nodeId: string, side: CardSide): void => {
    const key = sideKey(nodeId, side);
    sideUsage.set(key, (sideUsage.get(key) ?? 0) + 1);
  };
  for (const request of requests) {
    if (request.from.fixed) bumpSide(request.from.nodeId, request.from.side);
    if (request.to.fixed) bumpSide(request.to.nodeId, request.to.side);
  }
  const sideLoadPenalty = (nodeId: string, side: CardSide): number => {
    const box = cardBoxOf(nodeId);
    const alongX = sideAlongX(side);
    const length = alongX ? box.width : box.height;
    const margin = Math.min(ANCHOR_MARGIN, Math.max(1, length / 2 - 1));
    const usable = Math.max(0, length - 2 * margin);
    const capacity = Math.max(1, Math.floor(usable / ANCHOR_SPACING) + 1);
    const used = sideUsage.get(sideKey(nodeId, side)) ?? 0;
    const overflow = used + 1 - capacity;
    if (overflow <= 0) return 0;
    return SIDE_LOAD_PENALTY * (1 + (overflow - 1) * 4);
  };

  for (const request of requests) {
    if (request.from.fixed && request.to.fixed) continue;
    const fromBox = cardBoxOf(request.from.nodeId);
    const toBox = cardBoxOf(request.to.nodeId);
    const fromRef = refs.get(request.from)!;
    const toRef = refs.get(request.to)!;
    const fromSides = request.from.fixed ? [request.from.side] : CARD_SIDES;
    const toSides = request.to.fixed ? [request.to.side] : CARD_SIDES;

    interface Candidate {
      fromSide: CardSide;
      toSide: CardSide;
      fromStub: LayoutPoint;
      toStub: LayoutPoint;
      fromDir: RouteDir;
      toNormal: RouteDir;
      lowerBound: number;
      order: number;
    }
    const candidates: Candidate[] = [];
    let order = 0;
    for (const fromSide of fromSides) {
      const fromNormal = request.from.fixed ? request.from.normal : sideNormal(fromSide);
      const fromStub = request.from.fixed
        ? request.from.stubEnd
        : representativeStub(fromBox, fromSide, fromRef).stubEnd;
      for (const toSide of toSides) {
        const toNormal = request.to.fixed ? request.to.normal : sideNormal(toSide);
        const toStub = request.to.fixed
          ? request.to.stubEnd
          : representativeStub(toBox, toSide, toRef).stubEnd;
        candidates.push({
          fromSide,
          toSide,
          fromStub,
          toStub,
          fromDir: fromNormal,
          toNormal,
          lowerBound: Math.abs(fromStub.x - toStub.x) + Math.abs(fromStub.y - toStub.y),
          order,
        });
        order += 1;
      }
    }
    candidates.sort((a, b) => a.lowerBound - b.lowerBound || a.order - b.order);
    const shortlist = candidates.slice(0, SIDE_SELECTION_CANDIDATES);

    let best: SideChoice | null = null;
    for (const candidate of shortlist) {
      let penalty = 0;
      if (!request.from.fixed) penalty += sideLoadPenalty(request.from.nodeId, candidate.fromSide);
      if (!request.to.fixed) penalty += sideLoadPenalty(request.to.nodeId, candidate.toSide);
      // Der Routenpreis ist nie kleiner als die Manhattan-Untergrenze; damit
      // lassen sich aussichtslose Kandidaten ohne A*-Lauf überspringen.
      if (best && candidate.lowerBound + penalty > best.score + 1e-6) continue;
      const cacheKey = `${request.edge.id}\u0000${candidate.fromSide}\u0000${candidate.toSide}`;
      let routeCost = routeCosts.get(cacheKey);
      if (routeCost === undefined) {
        const gridPath = selectionRouter.route({
          start: candidate.fromStub,
          end: candidate.toStub,
          startDir: candidate.fromDir,
          endNormal: candidate.toNormal,
          hardOccupancy: false,
          minSegment: MIN_SEGMENT_LENGTH,
        });
        routeCost = gridPath ? selectionRouter.stats.lastCost : null;
        routeCosts.set(cacheKey, routeCost);
      }
      if (routeCost === null) continue;
      const score = routeCost + penalty;
      if (
        !best ||
        score < best.score - 1e-6 ||
        (Math.abs(score - best.score) <= 1e-6 &&
          (cmpStr(candidate.fromSide, best.fromSide) < 0 ||
            (candidate.fromSide === best.fromSide && cmpStr(candidate.toSide, best.toSide) < 0)))
      ) {
        best = {
          fromSide: candidate.fromSide,
          toSide: candidate.toSide,
          fromStub: candidate.fromStub,
          toStub: candidate.toStub,
          score,
        };
      }
    }
    if (!best) continue;
    if (!request.from.fixed) {
      request.from.side = best.fromSide;
      request.from.normal = sideNormal(best.fromSide);
      bumpSide(request.from.nodeId, best.fromSide);
    }
    if (!request.to.fixed) {
      request.to.side = best.toSide;
      request.to.normal = sideNormal(best.toSide);
      bumpSide(request.to.nodeId, best.toSide);
    }
  }
}

/**
 * Plant alle Anschlusspunkte deterministisch:
 * - Ports bleiben an ihrer festen Portposition.
 * - Mehrfach belegte Seiten werden nach Zielposition sortiert und mit
 *   mindestens 12 px Abstand gesetzt; innerhalb der Seite richten sie sich an
 *   der Zielkoordinate des Gegenübers aus.
 * - Einzelne Kanten werden – wenn möglich – auf eine gemeinsame Achse mit dem
 *   Gegenanschluss ausgerichtet (gerade Linie statt unnötiger Knicke).
 * - Kollisionen mit festen Portanschlüssen derselben Seite werden gemieden.
 */
function planAttachments(
  requests: readonly RoutedRequest[],
  cardBoxOf: (nodeId: string) => LayoutBox,
): void {
  interface SideGroup {
    key: string;
    nodeId: string;
    side: CardSide;
    items: RouteEndpoint[];
    fixedPositions: number[];
  }
  const groups = new Map<string, SideGroup>();
  const otherOf = new Map<RouteEndpoint, RouteEndpoint>();
  const ensureGroup = (endpoint: RouteEndpoint): SideGroup => {
    const key = `${endpoint.nodeId}:${endpoint.side}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, nodeId: endpoint.nodeId, side: endpoint.side, items: [], fixedPositions: [] };
      groups.set(key, group);
    }
    return group;
  };
  for (const request of requests) {
    otherOf.set(request.from, request.to);
    otherOf.set(request.to, request.from);
    for (const endpoint of [request.from, request.to]) {
      const group = ensureGroup(endpoint);
      if (endpoint.fixed) {
        const box = cardBoxOf(endpoint.nodeId);
        const alongX = sideAlongX(endpoint.side);
        const origin = alongX ? box.x : box.y;
        group.fixedPositions.push((alongX ? endpoint.anchor.x : endpoint.anchor.y) - origin);
      } else {
        group.items.push(endpoint);
      }
    }
  }

  const sideRange = (
    box: LayoutBox,
    side: CardSide,
  ): { alongX: boolean; length: number; origin: number; margin: number; lo: number; hi: number } => {
    const alongX = sideAlongX(side);
    const length = alongX ? box.width : box.height;
    const origin = alongX ? box.x : box.y;
    const margin = Math.min(ANCHOR_MARGIN, Math.max(1, length / 2 - 1));
    return { alongX, length, origin, margin, lo: margin, hi: length - margin };
  };

  const place = (endpoint: RouteEndpoint, absoluteCoord: number): void => {
    const box = cardBoxOf(endpoint.nodeId);
    const range = sideRange(box, endpoint.side);
    const offset = clampNumber(absoluteCoord - range.origin, range.lo, range.hi);
    endpoint.anchor = anchorOnSide(box, endpoint.side, offset);
    endpoint.stubEnd = stubEndPoint(endpoint.anchor, endpoint.normal, box);
  };

  const targetFor = (endpoint: RouteEndpoint, other: RouteEndpoint): number => {
    const alongX = sideAlongX(endpoint.side);
    if (other.port) {
      return alongX ? other.port.x + other.port.width / 2 : other.port.y + other.port.height / 2;
    }
    const otherBox = cardBoxOf(other.nodeId);
    return alongX ? otherBox.x + otherBox.width / 2 : otherBox.y + otherBox.height / 2;
  };

  // 1. Mehrfach belegte Seiten: Zielkoordinaten, Mindestabstand, Portschutz.
  for (const group of groups.values()) {
    if (group.items.length < 2) continue;
    const box = cardBoxOf(group.nodeId);
    const range = sideRange(box, group.side);
    const items = [...group.items].sort((a, b) => {
      const ta = targetFor(a, otherOf.get(a)!);
      const tb = targetFor(b, otherOf.get(b)!);
      if (Math.abs(ta - tb) > 1e-9) return ta - tb;
      return cmpStr(a.edgeId, b.edgeId) || cmpStr(a.role, b.role);
    });
    const count = items.length;
    const { origin, lo, hi, length } = range;
    const positions = new Array<number>(count);
    const spacing = Math.min(ANCHOR_SPACING, (hi - lo) / Math.max(1, count - 1));
    for (let i = 0; i < count; i += 1) {
      positions[i] = clampNumber(targetFor(items[i]!, otherOf.get(items[i]!)!) - origin, lo, hi);
    }
    const normalize = (): void => {
      for (let i = 1; i < count; i += 1) {
        if (positions[i]! < positions[i - 1]! + spacing) {
          positions[i] = positions[i - 1]! + spacing;
        }
      }
      if (positions[count - 1]! > hi) {
        positions[count - 1] = hi;
        for (let i = count - 2; i >= 0; i -= 1) {
          if (positions[i]! > positions[i + 1]! - spacing) {
            positions[i] = positions[i + 1]! - spacing;
          }
        }
      }
      if (positions[0]! < lo) {
        positions[0] = lo;
        for (let i = 1; i < count; i += 1) {
          if (positions[i]! < positions[i - 1]! + spacing) {
            positions[i] = positions[i - 1]! + spacing;
          }
        }
      }
    };
    normalize();
    const guard = 6;
    for (let iter = 0; iter < 8 && group.fixedPositions.length > 0; iter += 1) {
      let changed = false;
      for (let i = 0; i < count; i += 1) {
        for (const fixedPos of group.fixedPositions) {
          if (Math.abs(positions[i]! - fixedPos) >= guard - 1e-6) continue;
          const direction = positions[i]! >= fixedPos ? 1 : -1;
          positions[i] = clampNumber(fixedPos + direction * guard, lo, hi);
          changed = true;
        }
      }
      if (!changed) break;
      normalize();
    }
    for (let i = 0; i < count; i += 1) {
      const endpoint = items[i]!;
      endpoint.anchor = anchorOnSide(box, group.side, positions[i]!);
      endpoint.stubEnd = stubEndPoint(endpoint.anchor, endpoint.normal, box);
    }
    void length;
  }

  // 2. Einzel belegte Seiten: gemeinsame Achse mit Gegenanschluss bevorzugen.
  const handled = new Set<RouteEndpoint>();
  const normalVector = (dir: RouteDir): { x: number; y: number } => ({
    x: DIR_DX[dir],
    y: DIR_DY[dir],
  });
  const facing = (endpoint: RouteEndpoint, ownBox: LayoutBox, otherBox: LayoutBox): boolean => {
    const vec = normalVector(endpoint.normal);
    const dx = otherBox.x + otherBox.width / 2 - (ownBox.x + ownBox.width / 2);
    const dy = otherBox.y + otherBox.height / 2 - (ownBox.y + ownBox.height / 2);
    return vec.x * dx + vec.y * dy > 0;
  };
  for (const group of groups.values()) {
    if (group.items.length !== 1) continue;
    const endpoint = group.items[0]!;
    if (handled.has(endpoint)) continue;
    handled.add(endpoint);
    const other = otherOf.get(endpoint)!;
    const ownBox = cardBoxOf(endpoint.nodeId);
    const otherBox = cardBoxOf(other.nodeId);
    const ownRange = sideRange(ownBox, endpoint.side);
    const otherAlongX = sideAlongX(other.side);

    if (!other.fixed && ownRange.alongX === otherAlongX) {
      const otherGroup = groups.get(`${other.nodeId}:${other.side}`);
      const otherSingle = otherGroup?.items.length === 1;
      if (otherSingle && !handled.has(other)) {
        if (facing(endpoint, ownBox, otherBox) && facing(other, otherBox, ownBox)) {
          const otherRange = sideRange(otherBox, other.side);
          const ownLo = ownRange.origin + ownRange.lo;
          const ownHi = ownRange.origin + ownRange.hi;
          const otherLo = otherRange.origin + otherRange.lo;
          const otherHi = otherRange.origin + otherRange.hi;
          const overlapLo = Math.max(ownLo, otherLo);
          const overlapHi = Math.min(ownHi, otherHi);
          if (overlapHi >= overlapLo - 1e-6) {
            const coord = (overlapLo + overlapHi) / 2;
            place(endpoint, coord);
            place(other, coord);
            handled.add(other);
            continue;
          }
        }
      } else if (otherGroup && otherGroup.items.length > 1) {
        const otherCoord = ownRange.alongX ? other.anchor.x : other.anchor.y;
        place(endpoint, otherCoord);
        // Portschutz auf derselben Seite.
        if (group.fixedPositions.length > 0) {
          let current = ownRange.alongX ? endpoint.anchor.x : endpoint.anchor.y;
          for (const fixedPos of group.fixedPositions) {
            const fixedAbs = ownRange.origin + fixedPos;
            if (Math.abs(current - fixedAbs) < 6) {
              current = fixedAbs + (current >= fixedAbs ? 6 : -6);
            }
          }
          if (Math.abs(current - (ownRange.alongX ? endpoint.anchor.x : endpoint.anchor.y)) > 1e-9) {
            place(endpoint, current);
          }
        }
        continue;
      }
    }
    let coord = targetFor(endpoint, other);
    if (group.fixedPositions.length > 0) {
      for (const fixedPos of group.fixedPositions) {
        const fixedAbs = ownRange.origin + fixedPos;
        if (Math.abs(coord - fixedAbs) < 6) {
          coord = fixedAbs + (coord >= fixedAbs ? 6 : -6);
        }
      }
    }
    place(endpoint, coord);
  }
}

function routeAspect2dEdges(state: BuildState): {
  layoutEdges: LayoutEdge[];
  ringInfos: DiagramLayout['rings'];
} {
  const { options, entries, firstById } = state;
  const layoutEdges: LayoutEdge[] = [];
  const ringInfos: DiagramLayout['rings'] = [];
  const fixedRingPaths: LayoutPoint[][] = [];

  const cardBoxOf = (id: string): LayoutBox => cardBox(state.layoutNodes.get(id)!);

  const makeRequest = (
    edge: Edge,
    kind: 'edge' | 'interface-overlay',
    fromPort: LayoutPort | null,
    toPort: LayoutPort | null,
    extras: { ringId?: string; label?: string; fromSystem?: System; toSystem?: System } = {},
  ): RoutedRequest => {
    const fromBox = cardBoxOf(edge.from);
    const toBox = cardBoxOf(edge.to);
    return {
      edge,
      kind,
      ...extras,
      fromPort,
      toPort,
      from: createRouteEndpoint(edge.id, 'from', edge.from, fromPort, fromBox, toBox),
      to: createRouteEndpoint(edge.id, 'to', edge.to, toPort, toBox, fromBox),
      points: [],
    };
  };

  // 1. Ringketten: interne Kettenkanten behalten ihre Ringgeometrie, die
  //    Öffnungs-/Schließkante wird wie eine normale Kante global geroutet.
  const ringRequests: RoutedRequest[] = [];
  for (const item of state.items.values()) {
    for (const offset of item.ringOffsets) {
      const { block } = offset;
      const { candidate, geometry } = block;
      const originX = block.originX;
      const originY = block.originY;
      const moduleBox: LayoutBox = {
        x: originX,
        y: originY,
        width: geometry.width,
        height: geometry.height,
      };
      candidate.edges.forEach((edge, index) => {
        const closesChain = index === candidate.edges.length - 1;
        if (index === 0 || closesChain) {
          ringRequests.push(
            makeRequest(edge, 'edge', null, null, {
              ringId: candidate.id,
              label: `Ring ${candidate.id}`,
            }),
          );
        } else {
          const points = (geometry.internalPaths.get(index) ?? []).map((point) => ({
            x: originX + point.x,
            y: originY + point.y,
          }));
          fixedRingPaths.push(points);
          layoutEdges.push({
            id: edge.id,
            edge,
            kind: 'edge',
            points,
            fromPort: null,
            toPort: null,
            ringId: candidate.id,
            label: `Ring ${candidate.id}`,
          });
        }
      });
      ringInfos.push({
        id: candidate.id,
        rootId: block.rootId,
        nodeIds: [...candidate.order],
        cx: moduleBox.x + moduleBox.width / 2,
        cy: moduleBox.y + moduleBox.height / 2,
        width: moduleBox.width,
        height: moduleBox.height,
      });
    }
  }
  ringRequests.sort((a, b) => cmpStr(a.edge.id, b.edge.id));

  // 2. Reguläre sichtbare Kanten: Baumkanten zuerst, dann restliche, je nach ID.
  const visibleEdges: Edge[] = [];
  for (const edge of state.project.edges) {
    if (edge.from === edge.to) continue;
    if (!entries.has(edge.from) || !entries.has(edge.to)) continue;
    const from = firstById.get(edge.from);
    const to = firstById.get(edge.to);
    if (!from || !to || from.system !== options.system || to.system !== options.system) continue;
    visibleEdges.push(edge);
  }
  const visibleEdgeMap = new Map<string, Edge>();
  for (const edge of visibleEdges) if (!visibleEdgeMap.has(edge.id)) visibleEdgeMap.set(edge.id, edge);
  const sortedVisible = [...visibleEdgeMap.values()].sort((a, b) => cmpStr(a.id, b.id));
  const regularEdges = sortedVisible.filter((edge) => !state.ringEdgeIds.has(edge.id));

  const ufParent = new Map<string, string>();
  const ufFind = (id: string): string => {
    let root = id;
    while (ufParent.has(root) && ufParent.get(root) !== root) root = ufParent.get(root)!;
    let current = id;
    while (ufParent.has(current) && ufParent.get(current) !== current) {
      const next = ufParent.get(current)!;
      ufParent.set(current, root);
      current = next;
    }
    return root;
  };
  const ufUnion = (a: string, b: string): void => {
    const rootA = ufFind(a);
    const rootB = ufFind(b);
    if (rootA !== rootB) ufParent.set(rootA, rootB);
  };
  const treeEdges: Edge[] = [];
  const otherEdges: Edge[] = [];
  for (const edge of regularEdges) {
    if (ufFind(edge.from) !== ufFind(edge.to)) {
      ufUnion(edge.from, edge.to);
      treeEdges.push(edge);
    } else {
      otherEdges.push(edge);
    }
  }
  const regularRequests: RoutedRequest[] = [];
  for (const edge of [...treeEdges, ...otherEdges]) {
    const fromPort = edge.from_port ? (state.layoutPorts.get(`${edge.from}:${edge.from_port}`) ?? null) : null;
    const toPort = edge.to_port ? (state.layoutPorts.get(`${edge.to}:${edge.to_port}`) ?? null) : null;
    regularRequests.push(makeRequest(edge, 'edge', fromPort, toPort));
  }

  // 3. Schnittstellen-Overlay (gestrichelt, unbeschriftet) nach ID.
  const overlayEdges = state.project.edges
    .filter((edge) => state.overlayEdgeIds.has(edge.id))
    .sort((a, b) => cmpStr(a.id, b.id));
  const overlayRequests: RoutedRequest[] = [];
  for (const edge of overlayEdges) {
    const fromNode = firstById.get(edge.from);
    const toNode = firstById.get(edge.to);
    const fromPort = edge.from_port ? (state.layoutPorts.get(`${edge.from}:${edge.from_port}`) ?? null) : null;
    const toPort = edge.to_port ? (state.layoutPorts.get(`${edge.to}:${edge.to_port}`) ?? null) : null;
    overlayRequests.push(
      makeRequest(edge, 'interface-overlay', fromPort, toPort, {
        label: `Schnittstelle ${fromNode?.system ?? edge.system} → ${toNode?.system ?? '?'} · ${roleLabel(edge.role)}`,
        fromSystem: fromNode?.system,
        toSystem: toNode?.system,
      }),
    );
  }

  const allRequests = [...ringRequests, ...regularRequests, ...overlayRequests];

  // Hindernisse: alle Karten (inkl. Endkarten und Geisterkarten).
  const obstacles: Rect[] = [];
  for (const node of state.layoutNodes.values()) {
    if (node.embeddedIn) continue;
    obstacles.push({ x: node.x, y: node.y, width: node.width, height: node.height });
  }
  const orderedRequests = [...ringRequests, ...regularRequests, ...overlayRequests];
  const sideSelection = prepareSideSelection(allRequests, cardBoxOf, obstacles);
  selectSidePairs(allRequests, cardBoxOf, sideSelection);
  planAttachments(allRequests, cardBoxOf);

  const terminalPoints: LayoutPoint[] = [];
  for (const request of allRequests) {
    terminalPoints.push(request.from.stubEnd, request.to.stubEnd);
  }
  const grid: LaneGrid = buildLaneGrid(obstacles, {
    clearance: ROUTE_CLEARANCE,
    bendPenalty: BEND_PENALTY,
    terminalPoints,
    outerOffset: ROUTE_CLEARANCE + 8,
    boundaryPenalty: 0.25,
    terminalPenalty: 0.05,
    minParallel: ROUTE_MIN_PARALLEL,
  });
  const laneRouter = createLaneRouter(grid);
  const occupancy: LaneOccupancy = createLaneOccupancy(grid);
  for (const points of fixedRingPaths) {
    addPathToOccupancy(grid, occupancy, points, ROUTE_MIN_PARALLEL);
  }

  const pointMap = new Map<RoutedRequest, LayoutPoint[]>();
  for (const request of orderedRequests) {
    const base = {
      start: request.from.stubEnd,
      end: request.to.stubEnd,
      startDir: request.from.normal,
      endNormal: request.to.normal,
      occupancy,
      minSegment: MIN_SEGMENT_LENGTH,
    };
    let gridPath = laneRouter.route({ ...base, hardOccupancy: true });
    if (!gridPath) {
      gridPath = laneRouter.route({
        ...base,
        hardOccupancy: false,
        occupiedPenalty: SOFT_OCCUPANCY_PENALTY,
      });
    }
    if (!gridPath) {
      gridPath = laneRouter.route({
        ...base,
        hardOccupancy: false,
        occupiedPenalty: SOFT_OCCUPANCY_PENALTY,
        minSegment: 2,
      });
    }
    let points: LayoutPoint[];
    if (gridPath && gridPath.length > 0) {
      points = simplifyOrthogonal([
        request.from.anchor,
        ...gridPath.map((point) => ({ x: point.x, y: point.y })),
        request.to.anchor,
      ]);
      addPathToOccupancy(grid, occupancy, gridPath, ROUTE_MIN_PARALLEL);
    } else {
      const corner = { x: request.from.stubEnd.x, y: request.to.stubEnd.y };
      points = simplifyOrthogonal([
        request.from.anchor,
        request.from.stubEnd,
        corner,
        request.to.stubEnd,
        request.to.anchor,
      ]);
    }
    pointMap.set(request, points);
  }

  for (const request of orderedRequests) {
    const points = pointMap.get(request)!;
    layoutEdges.push({
      id: request.edge.id,
      edge: request.edge,
      kind: request.kind,
      points,
      fromPort: request.fromPort,
      toPort: request.toPort,
      ringId: request.ringId,
      label: request.label,
      fromSystem: request.fromSystem,
      toSystem: request.toSystem,
    });
  }

  layoutEdges.sort((a, b) => cmpStr(a.id, b.id));
  return { layoutEdges, ringInfos };
}

function assignLabels(state: BuildState, layoutEdges: LayoutEdge[], rings: DiagramLayout['rings']): void {
  if (!state.options.showEdgeLabels) return;
  const labelable = layoutEdges.filter((edge) => edge.kind === 'edge');
  if (labelable.length === 0) return;

  const obstacles: LayoutBox[] = [];
  for (const node of state.layoutNodes.values()) {
    obstacles.push({ x: node.x, y: node.y, width: node.width, height: node.height });
  }
  const ringBoxes = rings.map((ring) => ({
    id: ring.id,
    box: {
      x: ring.cx - ring.width / 2,
      y: ring.cy - ring.height / 2,
      width: ring.width,
      height: ring.height,
    },
  }));
  const accepted: LayoutBox[] = [];
  // Vollständige Labels sollen das Karten- und Gruppenbild nicht seitlich
  // aufblähen (sonst verschiebt ein einzelnes Label das Gesamt-Seitenverhältnis).
  let frameMinX = Infinity;
  let frameMinY = Infinity;
  let frameMaxX = -Infinity;
  let frameMaxY = -Infinity;
  for (const box of [...obstacles, ...state.groups]) {
    frameMinX = Math.min(frameMinX, box.x);
    frameMinY = Math.min(frameMinY, box.y);
    frameMaxX = Math.max(frameMaxX, box.x + box.width);
    frameMaxY = Math.max(frameMaxY, box.y + box.height);
  }
  const LABEL_FRAME_MARGIN = 12;
  const withinFrame = (box: LayoutBox): boolean =>
    box.x >= frameMinX - LABEL_FRAME_MARGIN &&
    box.y >= frameMinY - LABEL_FRAME_MARGIN &&
    box.x + box.width <= frameMaxX + LABEL_FRAME_MARGIN &&
    box.y + box.height <= frameMaxY + LABEL_FRAME_MARGIN;

  const fallbackPill = (layoutEdge: LayoutEdge): void => {
    const pill = measureEdgeTagPill(layoutEdge.edge);
    const mid = pathMidpoint(layoutEdge.points);
    if (!mid) return;
    layoutEdge.labelBox = {
      x: mid.x - pill.width / 2,
      y: mid.y - pill.height / 2,
      width: pill.width,
      height: pill.height,
    };
    layoutEdge.labelMode = 'tag';
  };

  for (const layoutEdge of labelable) {
    if (layoutEdge.points.length < 2) continue;
    const metrics = measureEdgeLabel(layoutEdge.edge);
    const ownRingBox =
      layoutEdge.ringId !== undefined
        ? ringBoxes.find((entry) => entry.id === layoutEdge.ringId)?.box
        : undefined;
    const otherRingBoxes = ringBoxes.filter((entry) => entry.box !== ownRingBox);
    const blocked = (candidate: LayoutBox): boolean =>
      obstacles.some((box) => overlaps(candidate, box, 0.5)) ||
      otherRingBoxes.some((entry) => overlaps(candidate, entry.box, 2)) ||
      accepted.some((box) => overlaps(candidate, box, 2));
    const fullBox = labelCandidatesOnPath(layoutEdge.points, metrics.width, metrics.height).find(
      (candidate) => withinFrame(candidate) && !blocked(candidate),
    );
    if (fullBox) {
      layoutEdge.labelBox = fullBox;
      layoutEdge.labelMode = 'full';
      accepted.push(fullBox);
      continue;
    }
    fallbackPill(layoutEdge);
  }
}

/**
 * Deterministisches 2D-Flächenlayout für die Technikansicht:
 * Jeder Knoten ist eine eigenständige Karte (auch HVP, UV, AD usw.). Die
 * Hierarchie bildet unsichtbare, gedachte Bereiche: Ankerkarte oben links,
 * Kinder rekursiv per Shelf-Packing rechts/darunter; zwischen den Karten
 * bleiben Korridore für das orthogonale Routing. Ringketten bleiben als
 * kompakte Blöcke in der Region ihres Ankers erhalten.
 */
export function computeAspect2dLayout(project: Project, options: DiagramLayoutOptions): Promise<DiagramLayout> {
  const targetAspect = resolveTargetAspect(options);
  const spaceIndex = buildSpaceIndex(project.spaces).byId;
  const tree = computeVisibleSystemTree(project, options.system, options);
  const { entries, ordered, firstById } = tree;

  const state: BuildState = {
    project,
    options,
    targetAspect,
    spaceIndex,
    tree,
    entries,
    firstById,
    interfacesByNode: new Map<string, InterfaceBadge[]>(),
    embeddedByParent: new Map<string, ProjectNode[]>(),
    embeddedNodeIds: new Set<string>(),
    ringDevicesByRoot: new Map<string, RingBlock[]>(),
    ringDeviceIds: new Set<string>(),
    ringEdgeIds: new Set<string>(),
    normalChildrenByParent: new Map<string, string[]>(),
    layoutNodes: new Map<string, LayoutNode>(),
    layoutPorts: new Map<string, LayoutPort>(),
    items: new Map<string, Item>(),
    ghostNodes: new Map<string, ProjectNode>(),
    ghostOrder: [],
    overlayEdgeIds: new Set<string>(),
    roots: [],
    groups: [],
  };

  if (ordered.length === 0) {
    return Promise.resolve({
      viewMode: 'technik',
      nodes: [],
      edges: [],
      containers: [],
      groups: [],
      layoutMode: 'aspect2d',
      rings: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      visibleNodeIds: new Set(),
      visibleEdgeIds: new Set(),
      ports: new Map(),
      ghostNodeIds: new Set(),
      totalNodes: project.nodes.length,
      totalEdges: project.edges.length,
      hiddenNodeCount: project.nodes.length,
      hiddenEdgeCount: project.edges.length,
      collapsedHiddenCount: 0,
    });
  }

  const interfaceInfo = buildInterfaceRefs(project, entries, firstById);
  state.interfacesByNode = interfaceInfo.byNode;

  // Geisterkarten für das Schnittstellen-Overlay.
  if (options.showInterfaces) {
    for (const ref of interfaceInfo.refs) {
      const other = firstById.get(ref.otherNodeId);
      if (!other) continue;
      if (options.filters.types[other.type] === false) continue;
      state.ghostNodes.set(other.id, other);
      state.overlayEdgeIds.add(ref.edge.id);
    }
  }

  // Sichtbare Kanten innerhalb des Gewerkes.
  const visibleEdges: Edge[] = [];
  for (const edge of project.edges) {
    if (edge.from === edge.to) continue;
    if (!entries.has(edge.from) || !entries.has(edge.to)) continue;
    const from = firstById.get(edge.from);
    const to = firstById.get(edge.to);
    if (from && to && from.system === options.system && to.system === options.system) visibleEdges.push(edge);
  }
  const visibleEdgeById = new Map<string, Edge>();
  for (const edge of visibleEdges) if (!visibleEdgeById.has(edge.id)) visibleEdgeById.set(edge.id, edge);
  const uniqueVisibleEdges = [...visibleEdgeById.values()];

  // Kantenlose, sichtbare Blattkinder → integrierte Zeilen.
  const connected = new Set<string>();
  for (const edge of uniqueVisibleEdges) {
    connected.add(edge.from);
    connected.add(edge.to);
  }
  for (const node of ordered) {
    if (connected.has(node.id)) continue;
    const entry = entries.get(node.id);
    const parentId = entry?.parentId ?? null;
    if (!entry || !parentId) continue;
    if (entry.childIds.length > 0 || entry.descendantCount > 0) continue;
    const list = state.embeddedByParent.get(parentId) ?? [];
    list.push(node);
    state.embeddedByParent.set(parentId, list);
    state.embeddedNodeIds.add(node.id);
  }
  for (const [parentId, list] of state.embeddedByParent) {
    list.sort((a, b) => {
      const tagA = resolveNodeBmk(a, spaceIndex.get(a.location_id)).tag;
      const tagB = resolveNodeBmk(b, spaceIndex.get(b.location_id)).tag;
      return cmpStr(tagA, tagB) || cmpStr(a.id, b.id);
    });
    state.embeddedByParent.set(parentId, list);
  }

  // Layout-Knoten vorbereiten (gleiche IDs wie im ELK-Fallback).
  for (const node of ordered) {
    const entry = entries.get(node.id)!;
    const room = nodeRoom(node, spaceIndex);
    const interfaces = state.interfacesByNode.get(node.id) ?? [];
    state.layoutNodes.set(node.id, {
      id: node.id,
      node,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      depth: entry.depth,
      parentId: entry.parentId,
      collapsed: entry.collapsed,
      collapsedHiddenCount: entry.collapsedHiddenCount,
      childIds: entry.childIds,
      embeddedIds: (state.embeddedByParent.get(node.id) ?? []).map((child) => child.id),
      embeddedIn: state.embeddedNodeIds.has(node.id) ? entry.parentId : null,
      descendantCount: entry.descendantCount,
      ports: [],
      ...room,
      interfaces,
      ghost: false,
    });
  }

  // Ringe erkennen und validieren (wie im klassischen Pfad).
  const visibleNodesById = new Map<string, ProjectNode>();
  for (const node of ordered) visibleNodesById.set(node.id, node);
  const defs = resolveProjectDefinitions(project);
  const ringCandidates = detectRings(
    uniqueVisibleEdges.filter((edge) => edge.ring_id),
    options.system,
    visibleNodesById,
    (node) => isDistributionType(defs, node.type),
  ).sort((a, b) => cmpStr(a.id, b.id));
  const incidentEdgeIds = new Map<string, string[]>();
  for (const edge of uniqueVisibleEdges) {
    for (const id of [edge.from, edge.to]) {
      const list = incidentEdgeIds.get(id) ?? [];
      list.push(edge.id);
      incidentEdgeIds.set(id, list);
    }
  }
  const ringOfEdge = new Map<string, string>();
  for (const edge of uniqueVisibleEdges) if (edge.ring_id) ringOfEdge.set(edge.id, edge.ring_id);
  const candidateRoots = new Set(ringCandidates.map((candidate) => candidate.order[0]!));
  const claimedRingDevices = new Set<string>();
  const ringDeviceIdsAll = new Set<string>();
  for (const candidate of ringCandidates) {
    if (candidate.order.length < 2) continue;
    const rootId = candidate.order[0]!;
    const deviceIds = candidate.order.slice(1);
    if (ringDeviceIdsAll.has(rootId)) continue;
    if (deviceIds.some((id) => claimedRingDevices.has(id) || candidateRoots.has(id))) continue;
    const devicesExclusive = deviceIds.every((id) =>
      (incidentEdgeIds.get(id) ?? []).every((edgeId) => ringOfEdge.get(edgeId) === candidate.id),
    );
    if (!devicesExclusive) continue;
    if (!entries.has(rootId)) continue;
    if (deviceIds.some((id) => !entries.has(id))) continue;
    const block: RingBlock = {
      candidate,
      geometry: { width: 0, height: 0, cols: 0, rows: 0, placements: new Map(), internalPaths: new Map(), exitSide: 'right' },
      rootId,
      deviceIds,
      originX: 0,
      originY: 0,
    };
    for (const id of deviceIds) {
      ringDeviceIdsAll.add(id);
      claimedRingDevices.add(id);
      state.ringDeviceIds.add(id);
    }
    for (const edge of candidate.edges) state.ringEdgeIds.add(edge.id);
    const list = state.ringDevicesByRoot.get(rootId) ?? [];
    list.push(block);
    state.ringDevicesByRoot.set(rootId, list);
  }

  // Normale Kindbeziehungen: ohne eingebettete und ohne Ringgeräte, stabil sortiert.
  for (const node of ordered) {
    const entry = entries.get(node.id)!;
    if (entry.parentId === null) state.roots.push(node.id);
    if (entry.collapsed) {
      state.normalChildrenByParent.set(node.id, []);
      continue;
    }
    const childIds = entry.childIds.filter(
      (childId) => !state.embeddedNodeIds.has(childId) && !state.ringDeviceIds.has(childId),
    );
    state.normalChildrenByParent.set(node.id, childIds);
  }
  // Ringgeräte sind keine normalen Kinder mehr.
  for (const rootId of state.ringDevicesByRoot.keys()) {
    const normal = state.normalChildrenByParent.get(rootId) ?? [];
    state.normalChildrenByParent.set(
      rootId,
      normal.filter((id) => !state.ringDeviceIds.has(id)),
    );
  }
  state.roots = sortedChildren(
    state,
    state.roots.filter((id) => !state.embeddedNodeIds.has(id) && !state.ringDeviceIds.has(id)),
  );

  // Geisterkarten vermessen und gruppieren.
  const ghostItems: Array<{ id: string; width: number; height: number }> = [];
  const ghostIds = [...state.ghostNodes.keys()].sort((a, b) => {
    const tagOf = (id: string): string => {
      const node = state.ghostNodes.get(id)!;
      return resolveNodeBmk(node, spaceIndex.get(node.location_id)).tag;
    };
    return cmpStr(tagOf(a), tagOf(b)) || cmpStr(a, b);
  });
  state.ghostOrder = ghostIds;
  for (const ghostId of ghostIds) {
    const ghost = state.ghostNodes.get(ghostId)!;
    const room = nodeRoom(ghost, spaceIndex);
    const location = spaceIndex.get(ghost.location_id);
    const tag = resolveNodeBmk(ghost, location).tag;
    const size = measureNodeCard({
      node: ghost,
      location,
      tag,
      portDetail: 'hidden',
      direction: 'DOWN',
      collapsed: false,
      interfaces: [],
      withPorts: false,
    });
    const layoutNode: LayoutNode = {
      id: ghost.id,
      node: ghost,
      x: 0,
      y: 0,
      width: size.width,
      height: size.height,
      depth: 0,
      parentId: null,
      collapsed: false,
      collapsedHiddenCount: 0,
      childIds: [],
      embeddedIds: [],
      embeddedIn: null,
      descendantCount: 0,
      ports: [],
      ...room,
      interfaces: [],
      ghost: true,
    };
    state.layoutNodes.set(ghost.id, layoutNode);
    ghostItems.push({ id: ghost.id, width: size.width, height: size.height });
  }

  // Bottom-up: Kartengrößen, Bereichsgrößen und relative Kindpositionen.
  const rootItems = state.roots.map((rootId) => buildItem(state, rootId));

  // Wurzel-Ebene packen (Bereiche/Karten mit sichtbarem Gutter).
  const rootGroup = packGrid(rootItems, (item) => item, targetAspect, GUTTER);
  const rootOriginX = ROOT_PAD;
  const rootOriginY = ROOT_PAD;
  const mainWidth = rootGroup.width;
  const mainHeight = rootGroup.height;
  for (const entryPos of rootGroup.entries) {
    placeItem(state, entryPos.item, rootOriginX + entryPos.x, rootOriginY + entryPos.y);
  }

  // Overlay-Gruppe rechts neben der Wurzel.
  if (ghostItems.length > 0) {
    const groupHeader = 32;
    const groupPad = 16;
    const gap = 12;
    const maxGhostW = Math.max(...ghostItems.map((item) => item.width));
    const totalGhostH =
      groupHeader + groupPad * 2 + ghostItems.reduce((sum, item) => sum + item.height, 0) + (ghostItems.length - 1) * gap;
    const hasRoots = rootItems.length > 0;
    const groupX = hasRoots ? rootOriginX + mainWidth + 48 : rootOriginX;
    const groupY = hasRoots ? rootOriginY + Math.max(0, (mainHeight - totalGhostH) / 2) : rootOriginY;
    const ghostX = groupX + groupPad;
    let ghostCursorY = groupY + groupHeader + groupPad;
    for (const ghost of ghostItems) {
      const layoutNode = state.layoutNodes.get(ghost.id)!;
      layoutNode.x = ghostX;
      layoutNode.y = ghostCursorY;
      ghostCursorY += ghost.height + gap;
    }
    const groupW = maxGhostW + groupPad * 2;
    const groupH = totalGhostH;
    state.groups.push({
      id: 'interfaces',
      kind: 'interface',
      label: 'Schnittstellen',
      x: groupX,
      y: groupY,
      width: groupW,
      height: groupH,
    });
  }

  // Ports absolut platzieren.
  placePorts(state);

  // Kanten routen (Ringketten, reguläre Kanten, Overlay).
  const { layoutEdges, ringInfos } = routeAspect2dEdges(state);

  // Labels kollisionsfrei platzieren (sonst Tag-Pille).
  assignLabels(state, layoutEdges, ringInfos);

  const nodes = [...state.layoutNodes.values()];
  const visibleNodeIds = new Set(entries.keys());
  const visibleEdgeIds = new Set(uniqueVisibleEdges.map((edge) => edge.id));
  const bounds = computeBounds(nodes, state.groups, layoutEdges);
  const result: DiagramLayout = {
    viewMode: 'technik',
    nodes,
    edges: layoutEdges,
    containers: [],
    groups: state.groups,
    layoutMode: 'aspect2d',
    rings: ringInfos,
    bounds,
    visibleNodeIds,
    visibleEdgeIds,
    ports: state.layoutPorts,
    ghostNodeIds: new Set(state.ghostNodes.keys()),
    totalNodes: project.nodes.length,
    totalEdges: project.edges.length,
    hiddenNodeCount: project.nodes.length - visibleNodeIds.size,
    hiddenEdgeCount: project.edges.length - visibleEdgeIds.size,
    collapsedHiddenCount: nodes.reduce((sum, node) => sum + node.collapsedHiddenCount, 0),
  };
  return Promise.resolve(result);
}
