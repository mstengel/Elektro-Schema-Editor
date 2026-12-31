import ELK, {
  type ElkExtendedEdge,
  type ElkNode,
  type ElkPort,
  type LayoutOptions,
} from 'elkjs/lib/elk.bundled.js';
import { resolveNodeBmk } from '../domain/bmk';
import { isDistributionType, resolveProjectDefinitions } from '../domain/definitions';
import { buildSpaceIndex, spaceDisplayName, spaceLocationLabel } from '../domain/spaces';
import type { Edge, Project, ProjectNode, Space } from '../domain/types';
import {
  EMBEDDED_PAD_TOP,
  EMBEDDED_ROW_GAP,
  EMBEDDED_ROW_HEIGHT,
  embeddedPanelHeight,
  interfaceFooterHeight,
  measureEdgeLabel,
  measureEdgeTagPill,
  measureNodeCard,
  PORT_SPACING,
  portSide,
  portSize,
} from './layout-measure';
import {
  detectRings,
  layoutRingChain,
  RING_LANE_INSET,
  type RingCandidate,
  type RingChainGeometry,
} from './layout-ring';
import {
  computeBounds,
  type DiagramLayout,
  type DiagramLayoutOptions,
  type InterfaceBadge,
  type LayoutBox,
  type LayoutDirection,
  type LayoutEdge,
  type LayoutNode,
  type LayoutPoint,
  type LayoutPort,
  type NodeSize,
} from './layout-types';

const ROOT_ID = 'root';
const ROOT_PADDING = '[top=28,left=28,bottom=28,right=28]';

const elk = new ELK();

/** Effektive Layout-Richtung: „auto“ wählt bei Hochformat RIGHT, sonst DOWN. */
export function resolveDirection(options: Pick<DiagramLayoutOptions, 'direction' | 'canvasAspect'>): LayoutDirection {
  if (options.direction !== 'auto') return options.direction;
  return options.canvasAspect < 1 ? 'RIGHT' : 'DOWN';
}

export function roleLabel(role: Edge['role']): string {
  switch (role) {
    case 'power':
      return 'Energie';
    case 'data':
      return 'Daten';
    case 'supply':
      return 'Versorgung';
    case 'other':
      return 'Sonstiges';
    default:
      return 'Schnittstelle';
  }
}

export interface VisibleEntry {
  node: ProjectNode;
  parentId: string | null;
  childIds: string[];
  depth: number;
  descendantCount: number;
  collapsed: boolean;
  collapsedHiddenCount: number;
}

export interface VisibleSystemTree {
  entries: Map<string, VisibleEntry>;
  ordered: ProjectNode[];
  firstById: Map<string, ProjectNode>;
}

/**
 * Sichtbare technische Struktur EINES Gewerkes: Filter (Typen) und
 * Zuklapp-Zustände wirken ausschließlich auf `parent_id`-Beziehungen innerhalb
 * desselben Gewerkes. Räumliche Struktur und andere Gewerke bleiben außen vor.
 */
export function computeVisibleSystemTree(
  project: Project,
  system: string,
  options: DiagramLayoutOptions,
): VisibleSystemTree {
  const firstById = new Map<string, ProjectNode>();
  for (const node of project.nodes) {
    if (!firstById.has(node.id)) firstById.set(node.id, node);
  }

  const inSystem = new Map<string, ProjectNode>();
  for (const node of firstById.values()) {
    if (node.system === system) inSystem.set(node.id, node);
  }

  const childrenByParent = new Map<string, ProjectNode[]>();
  const parentOf = new Map<string, string | null>();
  for (const node of inSystem.values()) {
    const parent = node.parent_id ? inSystem.get(node.parent_id) : undefined;
    if (parent && parent.id !== node.id) {
      parentOf.set(node.id, parent.id);
      const list = childrenByParent.get(parent.id) ?? [];
      list.push(node);
      childrenByParent.set(parent.id, list);
    } else {
      parentOf.set(node.id, null);
    }
  }

  const ownVisible = (node: ProjectNode): boolean => options.filters.types[node.type] !== false;

  const hiddenCountMemo = new Map<string, number>();
  const collectHidden = (node: ProjectNode, stack: Set<string>): number => {
    const cached = hiddenCountMemo.get(node.id);
    if (cached !== undefined) return cached;
    if (stack.has(node.id)) return 0;
    stack.add(node.id);
    let count = 0;
    for (const child of childrenByParent.get(node.id) ?? []) {
      if (ownVisible(child)) {
        count += 1;
        if (options.collapsed.has(child.id) && collectHidden(child, stack) > 0) continue;
      }
      count += collectHidden(child, stack);
    }
    stack.delete(node.id);
    hiddenCountMemo.set(node.id, count);
    return count;
  };
  const isActiveCollapsed = (node: ProjectNode): boolean =>
    options.collapsed.has(node.id) && ownVisible(node) && collectHidden(node, new Set()) > 0;

  // Aktive Zuklapp-Knoten vorab ermitteln (unabhängig von der Reihenfolge).
  const activeCollapsedIds = new Set<string>();
  for (const node of inSystem.values()) {
    if (isActiveCollapsed(node)) activeCollapsedIds.add(node.id);
  }

  const hiddenByCollapsedAncestor = (node: ProjectNode): boolean => {
    let current = parentOf.get(node.id) ?? null;
    const seen = new Set<string>([node.id]);
    while (current && !seen.has(current)) {
      seen.add(current);
      if (activeCollapsedIds.has(current)) return true;
      current = parentOf.get(current) ?? null;
    }
    return false;
  };

  const visible = new Set<string>();
  const ordered: ProjectNode[] = [];
  for (const node of inSystem.values()) {
    if (ownVisible(node) && !hiddenByCollapsedAncestor(node)) {
      visible.add(node.id);
      ordered.push(node);
    }
  }

  const visibleParent = new Map<string, string | null>();
  const visibleChildren = new Map<string, string[]>();
  const roots: string[] = [];
  for (const node of ordered) {
    let ancestor = parentOf.get(node.id) ?? null;
    const seen = new Set<string>([node.id]);
    let parent: string | null = null;
    while (ancestor && !seen.has(ancestor)) {
      seen.add(ancestor);
      if (visible.has(ancestor)) {
        parent = ancestor;
        break;
      }
      ancestor = parentOf.get(ancestor) ?? null;
    }
    visibleParent.set(node.id, parent);
    if (parent) {
      const list = visibleChildren.get(parent) ?? [];
      list.push(node.id);
      visibleChildren.set(parent, list);
    } else {
      roots.push(node.id);
    }
  }

  const descendantCount = new Map<string, number>();
  const assign = (id: string, depth: number, stack: Set<string>): number => {
    if (stack.has(id)) return 0;
    stack.add(id);
    let total = 0;
    for (const childId of visibleChildren.get(id) ?? []) {
      total += 1 + assign(childId, depth + 1, stack);
    }
    stack.delete(id);
    descendantCount.set(id, total);
    return total;
  };
  const depths = new Map<string, number>();
  const assignDepth = (id: string, depth: number, stack: Set<string>) => {
    if (stack.has(id)) return;
    depths.set(id, depth);
    for (const childId of visibleChildren.get(id) ?? []) {
      assignDepth(childId, depth + 1, new Set(stack).add(id));
    }
  };
  for (const rootId of roots) {
    assign(rootId, 0, new Set());
    assignDepth(rootId, 0, new Set());
  }

  const entries = new Map<string, VisibleEntry>();
  for (const node of ordered) {
    // Kandidaten wurden VOR dem Ausblenden ermittelt; ihr sichtbarer Nachfahren-
    // bestand steckt in collectHidden, nicht im bereits reduzierten Baum.
    const hiddenBelow = activeCollapsedIds.has(node.id) ? collectHidden(node, new Set()) : 0;
    const collapsed = hiddenBelow > 0;
    entries.set(node.id, {
      node,
      parentId: visibleParent.get(node.id) ?? null,
      childIds: collapsed ? [] : (visibleChildren.get(node.id) ?? []),
      depth: depths.get(node.id) ?? 0,
      descendantCount: descendantCount.get(node.id) ?? 0,
      collapsed,
      collapsedHiddenCount: collapsed ? hiddenBelow : 0,
    });
  }

  return { entries, ordered, firstById };
}

export interface InterfaceRef {
  edge: Edge;
  visibleNodeId: string;
  otherNodeId: string;
  direction: 'in' | 'out';
  badge: InterfaceBadge;
}

export function buildInterfaceRefs(
  project: Project,
  entries: ReadonlyMap<string, VisibleEntry>,
  firstById: ReadonlyMap<string, ProjectNode>,
): { byNode: Map<string, InterfaceBadge[]>; refs: InterfaceRef[] } {
  const byNode = new Map<string, InterfaceBadge[]>();
  const refs: InterfaceRef[] = [];
  const addBadge = (visibleId: string, badge: InterfaceBadge) => {
    const list = byNode.get(visibleId) ?? [];
    list.push(badge);
    byNode.set(visibleId, list);
  };
  for (const edge of project.edges) {
    if (edge.from === edge.to) continue;
    const fromNode = firstById.get(edge.from);
    const toNode = firstById.get(edge.to);
    if (!fromNode || !toNode || fromNode.system === toNode.system) continue;
    const fromVisible = entries.has(fromNode.id);
    const toVisible = entries.has(toNode.id);
    if (fromVisible && !toVisible) {
      const badge: InterfaceBadge = {
        edgeId: edge.id,
        edge,
        direction: 'out',
        otherNodeId: toNode.id,
        otherNodeSystem: toNode.system,
        otherNodeName: toNode.name?.trim() || toNode.id,
        role: edge.role,
        portId: edge.from_port,
      };
      addBadge(fromNode.id, badge);
      refs.push({ edge, visibleNodeId: fromNode.id, otherNodeId: toNode.id, direction: 'out', badge });
    } else if (toVisible && !fromVisible) {
      const badge: InterfaceBadge = {
        edgeId: edge.id,
        edge,
        direction: 'in',
        otherNodeId: fromNode.id,
        otherNodeSystem: fromNode.system,
        otherNodeName: fromNode.name?.trim() || fromNode.id,
        role: edge.role,
        portId: edge.to_port,
      };
      addBadge(toNode.id, badge);
      refs.push({ edge, visibleNodeId: toNode.id, otherNodeId: fromNode.id, direction: 'in', badge });
    }
  }
  return { byNode, refs };
}

export function nodeRoom(node: ProjectNode, spaceIndex: Map<string, Space>): {
  roomId: string | null;
  roomLabel: string;
  roomName: string;
} {
  const space = spaceIndex.get(node.location_id);
  if (!space) {
    return { roomId: null, roomLabel: node.location_id, roomName: node.location_id };
  }
  return {
    roomId: space.id,
    roomLabel: spaceLocationLabel(space) || spaceDisplayName(space),
    roomName: spaceDisplayName(space),
  };
}

function fallbackElkLayout(children: ElkNode[]): ElkNode {
  const columns = Math.max(1, Math.ceil(Math.sqrt(children.length * 1.6)));
  const placed: ElkNode[] = [];
  let x = 28;
  let y = 28;
  let rowHeight = 0;
  children.forEach((child, index) => {
    const col = index % columns;
    if (col === 0 && index > 0) {
      x = 28;
      y += rowHeight + 56;
      rowHeight = 0;
    }
    placed.push({ ...child, x, y });
    x += (child.width ?? 200) + 44;
    rowHeight = Math.max(rowHeight, child.height ?? 70);
  });
  return { id: ROOT_ID, children: placed, edges: [] };
}

/**
 * Bewertet, wie gut ein Layout in eine Zeichenfläche mit gegebenem
 * Seitenverhältnis (Breite/Höhe) passt (höher = besser).
 */
export function layoutFitScore(bounds: { width: number; height: number }, canvasAspect: number): number {
  const w = Math.max(bounds.width, 1);
  const h = Math.max(bounds.height, 1);
  const aspect = Number.isFinite(canvasAspect) && canvasAspect > 0 ? canvasAspect : 1.6;
  return Math.min(aspect / w, 1 / h);
}

/** Wählt bei „auto“ zwischen vertikalem und horizontalem Layout das besser passende. */
export function chooseAutoLayout(
  down: DiagramLayout,
  right: DiagramLayout,
  canvasAspect: number,
): DiagramLayout {
  const downNodes = down.nodes.filter((node) => !node.ghost).length;
  const rightNodes = right.nodes.filter((node) => !node.ghost).length;
  if (downNodes === 0 && rightNodes === 0) return down;
  const downScore = layoutFitScore(down.bounds, canvasAspect);
  const rightScore = layoutFitScore(right.bounds, canvasAspect);
  return rightScore > downScore * 1.02 ? right : down;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const boxRight = (box: Box): number => box.x + box.width;
const boxBottom = (box: Box): number => box.y + box.height;

export function simplifyOrthogonal(points: LayoutPoint[]): LayoutPoint[] {
  const result: LayoutPoint[] = [];
  for (const point of points) {
    const last = result[result.length - 1];
    if (last && Math.abs(last.x - point.x) <= 0.01 && Math.abs(last.y - point.y) <= 0.01) continue;
    while (result.length >= 2) {
      const a = result[result.length - 2]!;
      const b = result[result.length - 1]!;
      const collinearX = Math.abs(a.x - b.x) <= 0.01 && Math.abs(b.x - point.x) <= 0.01;
      const collinearY = Math.abs(a.y - b.y) <= 0.01 && Math.abs(b.y - point.y) <= 0.01;
      if (collinearX || collinearY) result.pop();
      else break;
    }
    result.push(point);
  }
  return result;
}

/** Punkt bei halber Pfadlänge (für kompakte Tag-Pillen). */
export function pathMidpoint(points: LayoutPoint[]): LayoutPoint | null {
  if (points.length === 0) return null;
  if (points.length === 1) return points[0]!;
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  if (total === 0) return points[0]!;
  let remaining = total / 2;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (remaining <= length || index === points.length - 1) {
      const t = length === 0 ? 0 : Math.min(1, remaining / length);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= length;
  }
  return points[points.length - 1]!;
}

/** Mögliche vollständige Label-Boxen entlang eines orthogonalen Pfads (bevorzugt neben der Leitung). */
export function labelCandidatesOnPath(points: readonly LayoutPoint[], width: number, height: number): LayoutBox[] {
  const boxes: LayoutBox[] = [];
  const seen = new Set<string>();
  const add = (x: number, y: number) => {
    const box = { x, y, width, height };
    const key = `${Math.round(x * 10)}:${Math.round(y * 10)}`;
    if (seen.has(key)) return;
    seen.add(key);
    boxes.push(box);
  };
  for (let index = 0; index + 1 < points.length; index += 1) {
    const a = points[index]!;
    const b = points[index + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    if (horizontal) {
      const len = Math.abs(dx);
      if (len < width + 12) continue;
      const lo = Math.min(a.x, b.x);
      const hi = Math.max(a.x, b.x);
      const centers = [lo + len / 2];
      if (len > width + 48) centers.push(lo + len * 0.28, lo + len * 0.72);
      for (const cx of centers) {
        if (cx - width / 2 < lo + 4 || cx + width / 2 > hi - 4) continue;
        add(cx - width / 2, a.y - height - 4);
        add(cx - width / 2, a.y + 4);
      }
    } else {
      const len = Math.abs(dy);
      if (len < height + 12) continue;
      const lo = Math.min(a.y, b.y);
      const hi = Math.max(a.y, b.y);
      const centers = [lo + len / 2];
      if (len > height + 48) centers.push(lo + len * 0.28, lo + len * 0.72);
      for (const cy of centers) {
        if (cy - height / 2 < lo + 4 || cy + height / 2 > hi - 4) continue;
        add(a.x - width - 5, cy - height / 2);
        add(a.x + 5, cy - height / 2);
      }
    }
  }
  return boxes;
}

/** Kürzeste orthogonale Verbindung zwischen zwei Kartenrändern. */
function connectBoxesOrthogonal(from: Box, to: Box): LayoutPoint[] {
  const fromCx = from.x + from.width / 2;
  const fromCy = from.y + from.height / 2;
  const toCx = to.x + to.width / 2;
  const toCy = to.y + to.height / 2;
  const dx = toCx - fromCx;
  const dy = toCy - fromCy;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const rightward = dx >= 0;
    const start = { x: rightward ? boxRight(from) : from.x, y: fromCy };
    const end = { x: rightward ? to.x : boxRight(to), y: toCy };
    const midX = (start.x + end.x) / 2;
    return simplifyOrthogonal([start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]);
  }
  const downward = dy >= 0;
  const start = { x: fromCx, y: downward ? boxBottom(from) : from.y };
  const end = { x: toCx, y: downward ? to.y : boxBottom(to) };
  const midY = (start.y + end.y) / 2;
  return simplifyOrthogonal([start, { x: start.x, y: midY }, { x: end.x, y: midY }, end]);
}

/** Verbindet den Ankerknoten (BMZ) mit dem ersten Gerät der Ringkette. */
export function connectRingRootToFirst(root: Box, first: Box, moduleBox: Box): LayoutPoint[] {
  const moduleCx = moduleBox.x + moduleBox.width / 2;
  const moduleCy = moduleBox.y + moduleBox.height / 2;
  if (boxBottom(root) <= first.y + 4) {
    const anchorX = Math.min(boxRight(root) - 14, Math.max(root.x + 14, moduleCx - 16));
    const start = { x: anchorX, y: boxBottom(root) };
    const end = { x: first.x + first.width / 2, y: first.y };
    const midY = (start.y + end.y) / 2;
    return simplifyOrthogonal([start, { x: start.x, y: midY }, { x: end.x, y: midY }, end]);
  }
  if (boxRight(root) <= first.x + 4) {
    const anchorY = Math.min(boxBottom(root) - 12, Math.max(root.y + 12, moduleCy - 12));
    const start = { x: boxRight(root), y: anchorY };
    const end = { x: first.x, y: first.y + first.height / 2 };
    const midX = (start.x + end.x) / 2;
    return simplifyOrthogonal([start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]);
  }
  return connectBoxesOrthogonal(root, first);
}

/**
 * Schließende Kante der Ringkette: läuft vom letzten Gerät außen an der
 * Ring-Box entlang zurück zum Ankerknoten (reines Routing, keine Sonderrolle).
 * Bei horizontaler Anordnung (DOWN) über die obere Randspur, bei links
 * stehendem Anker (RIGHT) direkt durch den Zwischenraum.
 */
export function buildRingClosingPath(
  root: Box,
  moduleBox: Box,
  geometry: RingChainGeometry,
  last: Box,
): LayoutPoint[] {
  const exitRight = geometry.exitSide === 'right';
  const laneX = exitRight
    ? moduleBox.x + moduleBox.width - RING_LANE_INSET
    : moduleBox.x + RING_LANE_INSET;
  const start = { x: exitRight ? boxRight(last) : last.x, y: last.y + last.height / 2 };
  const moduleCx = moduleBox.x + moduleBox.width / 2;
  const moduleCy = moduleBox.y + moduleBox.height / 2;
  const rootAbove = boxBottom(root) <= moduleBox.y + 8;
  const rootLeft = boxRight(root) <= moduleBox.x + 8;

  if (rootLeft && !exitRight) {
    const anchorY = Math.min(boxBottom(root) - 12, Math.max(root.y + 12, moduleCy + 12));
    return simplifyOrthogonal([
      start,
      { x: laneX, y: start.y },
      { x: laneX, y: anchorY },
      { x: boxRight(root), y: anchorY },
    ]);
  }
  if (rootLeft) {
    const topLaneY = moduleBox.y - 14;
    const gapX = (boxRight(root) + moduleBox.x) / 2;
    const anchorY = Math.min(boxBottom(root) - 12, Math.max(root.y + 12, moduleCy + 12));
    return simplifyOrthogonal([
      start,
      { x: laneX, y: start.y },
      { x: laneX, y: topLaneY },
      { x: gapX, y: topLaneY },
      { x: gapX, y: anchorY },
      { x: boxRight(root), y: anchorY },
    ]);
  }
  if (rootAbove) {
    const gap = moduleBox.y - boxBottom(root);
    const topLaneY = gap >= 16 ? boxBottom(root) + gap / 2 : moduleBox.y - 14;
    const anchorX = Math.min(boxRight(root) - 14, Math.max(root.x + 14, moduleCx + 16));
    return simplifyOrthogonal([
      start,
      { x: laneX, y: start.y },
      { x: laneX, y: topLaneY },
      { x: anchorX, y: topLaneY },
      { x: anchorX, y: boxBottom(root) },
    ]);
  }
  return connectBoxesOrthogonal(last, root);
}

export async function computeTechnikLayout(
  project: Project,
  options: DiagramLayoutOptions,
): Promise<DiagramLayout> {
  if (options.direction === 'auto') {
    // Beide Richtungen berechnen und die besser passende wählen: die reine
    // Hoch-/Querformat-Heuristik ist bei breiten Portreihen unzuverlässig.
    const [down, right] = await Promise.all([
      computeTechnikLayoutDirected(project, options, 'DOWN'),
      computeTechnikLayoutDirected(project, options, 'RIGHT'),
    ]);
    return chooseAutoLayout(down, right, options.canvasAspect);
  }
  return computeTechnikLayoutDirected(project, options, options.direction);
}

async function computeTechnikLayoutDirected(
  project: Project,
  options: DiagramLayoutOptions,
  direction: LayoutDirection,
): Promise<DiagramLayout> {
  const activeSystem = options.system;
  const spaceIndex = buildSpaceIndex(project.spaces).byId;
  const visibleTree = computeVisibleSystemTree(project, activeSystem, options);
  const { entries, ordered, firstById } = visibleTree;

  const { byNode: interfacesByNode, refs: interfaceRefs } = buildInterfaceRefs(project, entries, firstById);

  // Ghost-Knoten für das optionale Schnittstellen-Overlay.
  const ghostNodes = new Map<string, ProjectNode>();
  const overlayEdgeIds = new Set<string>();
  if (options.showInterfaces) {
    for (const ref of interfaceRefs) {
      const other = firstById.get(ref.otherNodeId);
      if (!other) continue;
      if (options.filters.types[other.type] === false) continue;
      ghostNodes.set(other.id, other);
      overlayEdgeIds.add(ref.edge.id);
    }
  }

  // Sichtbare Kanten innerhalb des Gewerkes.
  const visibleNodesById = new Map<string, ProjectNode>();
  for (const node of ordered) visibleNodesById.set(node.id, node);
  const visibleEdges = project.edges.filter((edge) => {
    if (edge.from === edge.to) return false;
    if (!entries.has(edge.from) || !entries.has(edge.to)) return false;
    const from = firstById.get(edge.from);
    const to = firstById.get(edge.to);
    return Boolean(from && to && from.system === activeSystem && to.system === activeSystem);
  });

  // Kantenlose, sichtbare Blattkinder werden in ihrer Elternkarte integriert
  // dargestellt (z. B. der in der HVP eingebaute Drehstromzähler) statt als
  // freie ELK-Knoten im Layout zu schweben.
  const connectedNodeIds = new Set<string>();
  for (const edge of visibleEdges) {
    connectedNodeIds.add(edge.from);
    connectedNodeIds.add(edge.to);
  }
  const embeddedChildrenByParent = new Map<string, ProjectNode[]>();
  const embeddedNodeIds = new Set<string>();
  for (const node of ordered) {
    if (connectedNodeIds.has(node.id)) continue;
    const entry = entries.get(node.id);
    const parentId = entry?.parentId ?? null;
    if (!entry || !parentId) continue;
    if (entry.childIds.length > 0 || entry.descendantCount > 0) continue;
    const list = embeddedChildrenByParent.get(parentId) ?? [];
    list.push(node);
    embeddedChildrenByParent.set(parentId, list);
    embeddedNodeIds.add(node.id);
  }

  // Größen und Ports (Vorbefüllung, Positionen kommen aus ELK).
  const sizeById = new Map<string, NodeSize>();
  const layoutPorts = new Map<string, LayoutPort>();
  const nodeLayouts = new Map<string, LayoutNode>();
  for (const node of ordered) {
    const entry = entries.get(node.id)!;
    const room = nodeRoom(node, spaceIndex);
    const location = spaceIndex.get(node.location_id);
    const tag = resolveNodeBmk(node, location).tag;
    const interfaces = interfacesByNode.get(node.id) ?? [];
    const size = measureNodeCard({
      node,
      location,
      tag,
      portDetail: options.portDetail,
      direction,
      collapsed: entry.collapsed,
      interfaces,
      embedded: embeddedChildrenByParent.get(node.id) ?? [],
    });
    sizeById.set(node.id, size);
    const ports: LayoutPort[] = [];
    if (options.portDetail !== 'hidden') {
      for (const port of node.ports ?? []) {
        const key = `${node.id}:${port.id}`;
        if (layoutPorts.has(key)) continue;
        const portDims = portSize(port, options.portDetail);
        const layoutPort: LayoutPort = {
          key,
          id: port.id,
          nodeId: node.id,
          port,
          x: 0,
          y: 0,
          width: portDims.width,
          height: portDims.height,
          side: portSide(port, direction),
        };
        layoutPorts.set(key, layoutPort);
        ports.push(layoutPort);
      }
    }
    nodeLayouts.set(node.id, {
      id: node.id,
      node,
      x: 0,
      y: 0,
      width: size.width,
      height: size.height,
      depth: entry.depth,
      parentId: entry.parentId,
      collapsed: entry.collapsed,
      collapsedHiddenCount: entry.collapsedHiddenCount,
      childIds: entry.childIds,
      embeddedIds: (embeddedChildrenByParent.get(node.id) ?? []).map((child) => child.id),
      embeddedIn: embeddedNodeIds.has(node.id) ? entry.parentId : null,
      descendantCount: entry.descendantCount,
      ports,
      ...room,
      interfaces,
      ghost: false,
    });
  }

  // Ringe erkennen: Der Ankerknoten (bevorzugt BMZ) bleibt im ELK-Graphen,
  // die übrigen Ringgeräte werden als kompakte, umbrochene Kette expandiert.
  // Mehrere Ringe dürfen sich denselben Anker teilen; nur Ringgeräte ohne
  // Verbindungen außerhalb ihres Rings werden in die Kette übernommen.
  const defs = resolveProjectDefinitions(project);
  const ringCandidates = detectRings(
    visibleEdges.filter((edge) => edge.ring_id),
    activeSystem,
    visibleNodesById,
    (node) => isDistributionType(defs, node.type),
  );
  const incidentEdgeIds = new Map<string, string[]>();
  for (const edge of visibleEdges) {
    for (const id of [edge.from, edge.to]) {
      const list = incidentEdgeIds.get(id) ?? [];
      list.push(edge.id);
      incidentEdgeIds.set(id, list);
    }
  }
  const edgeById = new Map<string, Edge>();
  for (const edge of project.edges) {
    if (!edgeById.has(edge.id)) edgeById.set(edge.id, edge);
  }
  const ringOfEdge = new Map<string, string>();
  for (const edge of visibleEdges) if (edge.ring_id) ringOfEdge.set(edge.id, edge.ring_id);

  interface RingPlaceholder {
    placeholderId: string;
    candidate: RingCandidate;
    geometry: RingChainGeometry;
    rootId: string;
    deviceIds: string[];
  }
  const ringModules: RingPlaceholder[] = [];
  const ringNodeIds = new Set<string>();
  const ringEdgeConsumed = new Set<string>();
  const ringChainEdgeIds = new Set<string>();
  const claimedRingDevices = new Set<string>();
  // Jeder Ring verankert an seinem ersten Knoten (BMZ). Diese Anker bleiben im
  // ELK-Graphen und dürfen deshalb von keinem anderen Ring als Kettengerät
  // vereinnahmt werden; mehrere Ringe dürfen sich denselben Anker teilen.
  const candidateRoots = new Set(ringCandidates.map((candidate) => candidate.order[0]!));
  for (const candidate of ringCandidates) {
    if (candidate.order.length < 2) continue;
    const rootId = candidate.order[0]!;
    const deviceIds = candidate.order.slice(1);
    if (ringNodeIds.has(rootId)) continue;
    if (deviceIds.some((id) => claimedRingDevices.has(id) || candidateRoots.has(id))) continue;
    const devicesExclusive = deviceIds.every((id) =>
      (incidentEdgeIds.get(id) ?? []).every((edgeId) => ringOfEdge.get(edgeId) === candidate.id),
    );
    if (!devicesExclusive) continue;
    const sizes = new Map<string, NodeSize>();
    let complete = true;
    for (const id of deviceIds) {
      const size = sizeById.get(id);
      if (!size) {
        complete = false;
        break;
      }
      sizes.set(id, size);
    }
    if (!complete) continue;
    const geometry = layoutRingChain(candidate, sizes, options.canvasAspect, options.showEdgeLabels);
    for (const id of deviceIds) {
      ringNodeIds.add(id);
      claimedRingDevices.add(id);
    }
    for (const edge of candidate.edges) {
      ringEdgeConsumed.add(edge.id);
      ringChainEdgeIds.add(edge.id);
    }
    ringModules.push({ placeholderId: `ring:${candidate.id}`, candidate, geometry, rootId, deviceIds });
  }

  // ELK-Graph: flach (keine Container), je System ein Diagramm.
  const elkChildren: ElkNode[] = [];
  const knownElkIds = new Set<string>();

  for (const node of ordered) {
    if (ringNodeIds.has(node.id) || embeddedNodeIds.has(node.id)) continue;
    const size = nodeLayouts.get(node.id)!;
    const elkPorts: ElkPort[] = [];
    for (const layoutPort of size.ports) {
      elkPorts.push({
        id: `port:${layoutPort.key}`,
        width: layoutPort.width,
        height: layoutPort.height,
        layoutOptions: { 'elk.port.side': layoutPort.side },
      });
    }
    const elkNode: ElkNode = {
      id: node.id,
      width: size.width,
      height: size.height,
      layoutOptions: elkPorts.length > 0 ? { 'elk.portConstraints': 'FIXED_SIDE' } : {},
    };
    if (elkPorts.length > 0) elkNode.ports = elkPorts;
    elkChildren.push(elkNode);
    knownElkIds.add(node.id);
  }
  for (const module of ringModules) {
    const elkNode: ElkNode = {
      id: module.placeholderId,
      width: module.geometry.width,
      height: module.geometry.height,
    };
    elkChildren.push(elkNode);
    knownElkIds.add(module.placeholderId);
  }
  for (const ghost of ghostNodes.values()) {
    const room = nodeRoom(ghost, spaceIndex);
    const location = spaceIndex.get(ghost.location_id);
    const tag = resolveNodeBmk(ghost, location).tag;
    const size = measureNodeCard({
      node: ghost,
      location,
      tag,
      portDetail: 'hidden',
      direction,
      collapsed: false,
      interfaces: [],
      withPorts: false,
    });
    nodeLayouts.set(ghost.id, {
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
    });
    elkChildren.push({ id: ghost.id, width: size.width, height: size.height });
    knownElkIds.add(ghost.id);
  }

  const elkEdges: ElkExtendedEdge[] = [];
  const addElkEdge = (edge: Edge, withLabel: boolean) => {
    const fromPort = edge.from_port ? layoutPorts.get(`${edge.from}:${edge.from_port}`) : undefined;
    const toPort = edge.to_port ? layoutPorts.get(`${edge.to}:${edge.to_port}`) : undefined;
    const source = fromPort ? `port:${fromPort.key}` : edge.from;
    const target = toPort ? `port:${toPort.key}` : edge.to;
    if (!knownElkIds.has(edge.from) && !fromPort) return;
    if (!knownElkIds.has(edge.to) && !toPort) return;
    const elkEdge: ElkExtendedEdge = { id: `edge:${edge.id}`, sources: [source], targets: [target] };
    if (withLabel) {
      // ELK reserviert den Platz für das Label und platziert es kollisionsarm
      // entlang der Kante (bei horizontalen Verläufen unter/über der Leitung,
      // bei engen horizontalen Abschnitten neben dem vertikalen Verlauf).
      const metrics = measureEdgeLabel(edge);
      elkEdge.labels = [
        {
          id: `label:${edge.id}`,
          text: metrics.line1,
          width: metrics.width,
          height: metrics.height,
        },
      ];
    }
    elkEdges.push(elkEdge);
  };
  for (const edge of visibleEdges) {
    if (ringEdgeConsumed.has(edge.id)) continue;
    addElkEdge(edge, options.showEdgeLabels);
  }
  for (const edge of project.edges) {
    if (overlayEdgeIds.has(edge.id)) addElkEdge(edge, false);
  }
  // Platzhalter-Kanten verbinden jede Ringkette mit ihrem Ankerknoten, damit
  // ELK die Kette neben der Zentrale platziert (nicht als Ausgabekante).
  for (const module of ringModules) {
    if (!knownElkIds.has(module.rootId)) continue;
    elkEdges.push({
      id: `ring-dummy:${module.candidate.id}`,
      sources: [module.rootId],
      targets: [module.placeholderId],
    });
  }

  // Klassisches ELK-Layered-Layout (Fallback): flacher Graph je Gewerk,
  // Ringketten bleiben als kompaktes Modul erhalten. Keine Raster-Wrapping-
  // Hilfskanten – die Struktur kommt ausschließlich aus ELK.
  const layoutOptions: LayoutOptions = {
    'elk.algorithm': 'layered',
    'elk.direction': direction,
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.padding': ROOT_PADDING,
    'elk.spacing.nodeNode': '28',
    'elk.layered.spacing.nodeNodeBetweenLayers': '52',
    'elk.spacing.edgeLabel': '18',
    'elk.spacing.portPort': String(PORT_SPACING),
    'elk.spacing.componentComponent': '48',
    'elk.layered.cycleBreaking.strategy': 'GREEDY',
  };
  const graph: ElkNode = {
    id: ROOT_ID,
    layoutOptions,
    children: elkChildren,
    edges: elkEdges,
  };

  let laidOut: ElkNode;
  if (elkChildren.length === 0) {
    laidOut = { id: ROOT_ID, width: 0, height: 0, children: [], edges: [] };
  } else {
    try {
      laidOut = await elk.layout(graph);
    } catch {
      laidOut = fallbackElkLayout(elkChildren);
    }
  }

  const placedById = new Map<string, ElkNode>();
  for (const child of laidOut.children ?? []) placedById.set(child.id, child);

  // Von ELK zurückgelieferte Label-Boxen (absolute Koordinaten im Wurzelgraphen).
  const elkLabelById = new Map<string, LayoutBox>();
  for (const elkEdge of laidOut.edges ?? []) {
    const edgeId = elkEdge.id.startsWith('edge:') ? elkEdge.id.slice('edge:'.length) : elkEdge.id;
    const label = elkEdge.labels?.[0];
    if (!label || typeof label.x !== 'number' || typeof label.y !== 'number') continue;
    const width = label.width ?? 0;
    const height = label.height ?? 0;
    if (width > 0 && height > 0) {
      elkLabelById.set(edgeId, { x: label.x, y: label.y, width, height });
    }
  }

  // Absolute Knoten- und Portpositionen.
  for (const [id, layoutNode] of nodeLayouts) {
    const placed = placedById.get(id);
    if (!placed) continue;
    layoutNode.x = placed.x ?? 0;
    layoutNode.y = placed.y ?? 0;
    layoutNode.width = placed.width ?? layoutNode.width;
    layoutNode.height = placed.height ?? layoutNode.height;
    for (const elkPort of placed.ports ?? []) {
      if (!elkPort.id.startsWith('port:')) continue;
      const key = elkPort.id.slice('port:'.length);
      const layoutPort = layoutPorts.get(key);
      if (!layoutPort) continue;
      layoutPort.x = layoutNode.x + (elkPort.x ?? 0);
      layoutPort.y = layoutNode.y + (elkPort.y ?? 0);
      layoutPort.width = elkPort.width ?? layoutPort.width;
      layoutPort.height = elkPort.height ?? layoutPort.height;
    }
  }

  const layoutEdges: LayoutEdge[] = [];
  const rings: DiagramLayout['rings'] = [];

  // Ring-Ketten expandieren (der Ankerknoten bleibt an seiner ELK-Position).
  for (const module of ringModules) {
    const placed = placedById.get(module.placeholderId);
    if (!placed) continue;
    const { candidate, geometry, rootId, deviceIds } = module;
    const originX = placed.x ?? 0;
    const originY = placed.y ?? 0;
    for (const nodeId of deviceIds) {
      const layoutNode = nodeLayouts.get(nodeId);
      const placement = geometry.placements.get(nodeId);
      if (!layoutNode || !placement) continue;
      layoutNode.x = originX + placement.x;
      layoutNode.y = originY + placement.y;
      layoutNode.width = placement.width;
      layoutNode.height = placement.height;
      if (!layoutNode.ringId) layoutNode.ringId = candidate.id;
    }
    const rootNode = nodeLayouts.get(rootId);
    if (!rootNode) continue;
    if (!rootNode.ringId) rootNode.ringId = candidate.id;
    const rootBox: Box = { x: rootNode.x, y: rootNode.y, width: rootNode.width, height: rootNode.height };
    const moduleBox: Box = { x: originX, y: originY, width: geometry.width, height: geometry.height };
    const firstPlacement = geometry.placements.get(candidate.order[1]!);
    const lastPlacement = geometry.placements.get(candidate.order[candidate.order.length - 1]!);
    if (!firstPlacement || !lastPlacement) continue;
    const firstBox: Box = {
      x: originX + firstPlacement.x,
      y: originY + firstPlacement.y,
      width: firstPlacement.width,
      height: firstPlacement.height,
    };
    const lastBox: Box = {
      x: originX + lastPlacement.x,
      y: originY + lastPlacement.y,
      width: lastPlacement.width,
      height: lastPlacement.height,
    };
    const labelBase = `Ring ${candidate.id}`;
    candidate.edges.forEach((edge, index) => {
      const closesChain = index === candidate.edges.length - 1;
      let points: LayoutPoint[];
      if (index === 0) {
        points = connectRingRootToFirst(rootBox, firstBox, moduleBox);
      } else if (closesChain) {
        // Reine Routing-Entscheidung: Die schließende Kante läuft außen an der
        // Ring-Box entlang, damit sie das Serpentinenraster nicht kreuzt. Sie
        // ist fachlich und darstellerisch eine ganz normale Ringleitung.
        points = buildRingClosingPath(rootBox, moduleBox, geometry, lastBox);
      } else {
        points = (geometry.internalPaths.get(index) ?? []).map((point) => ({
          x: originX + point.x,
          y: originY + point.y,
        }));
      }
      layoutEdges.push({
        id: edge.id,
        edge,
        kind: 'edge',
        points,
        fromPort: null,
        toPort: null,
        ringId: candidate.id,
        label: labelBase,
      });
    });
    rings.push({
      id: candidate.id,
      rootId,
      nodeIds: [...candidate.order],
      cx: originX + geometry.width / 2,
      cy: originY + geometry.height / 2,
      width: geometry.width,
      height: geometry.height,
    });
  }

  // Integrierte Kindknoten innerhalb der Elternkarte platzieren (nach Ring-
  // Expansion, damit auch Ringkarten als Eltern funktionieren).
  for (const [parentId, children] of embeddedChildrenByParent) {
    const parent = nodeLayouts.get(parentId);
    if (!parent) continue;
    const contentHeight = parent.height - interfaceFooterHeight(parent.interfaces.length);
    const panelTop = contentHeight - embeddedPanelHeight(children.length);
    children.forEach((child, index) => {
      const childLayout = nodeLayouts.get(child.id);
      if (!childLayout) return;
      childLayout.x = parent.x + 10;
      childLayout.y =
        parent.y + panelTop + EMBEDDED_PAD_TOP + index * (EMBEDDED_ROW_HEIGHT + EMBEDDED_ROW_GAP);
      childLayout.width = Math.max(24, parent.width - 20);
      childLayout.height = EMBEDDED_ROW_HEIGHT;
      childLayout.embeddedIn = parentId;
    });
  }

  // ELK-Kanten (normale Kanten, Ring-Fallback, Schnittstellen-Overlay).
  const renderedEdgeIds = new Set<string>();
  for (const elkEdge of laidOut.edges ?? []) {
    const edgeId = elkEdge.id.startsWith('edge:') ? elkEdge.id.slice('edge:'.length) : elkEdge.id;
    const edge = edgeById.get(edgeId);
    if (!edge) continue;
    const points: LayoutPoint[] = [];
    const push = (point: { x: number; y: number } | undefined) => {
      if (!point) return;
      const last = points[points.length - 1];
      if (!last || Math.abs(last.x - point.x) > 0.01 || Math.abs(last.y - point.y) > 0.01) {
        points.push({ x: point.x, y: point.y });
      }
    };
    for (const section of elkEdge.sections ?? []) {
      push(section.startPoint);
      for (const bend of section.bendPoints ?? []) push(bend);
      push(section.endPoint);
    }
    const fromPort = edge.from_port ? (layoutPorts.get(`${edge.from}:${edge.from_port}`) ?? null) : null;
    const toPort = edge.to_port ? (layoutPorts.get(`${edge.to}:${edge.to_port}`) ?? null) : null;
    if (points.length === 0) {
      const source = fromPort ?? nodeLayouts.get(edge.from);
      const target = toPort ?? nodeLayouts.get(edge.to);
      if (source && target) {
        points.push(
          { x: source.x + source.width / 2, y: source.y + source.height / 2 },
          { x: target.x + target.width / 2, y: target.y + target.height / 2 },
        );
      }
    }
    const isOverlay = overlayEdgeIds.has(edgeId);
    renderedEdgeIds.add(edgeId);
    const fromNode = firstById.get(edge.from);
    const toNode = firstById.get(edge.to);
    const isVisibleInternal = entries.has(edge.from) && entries.has(edge.to);
    layoutEdges.push({
      id: edge.id,
      edge,
      kind: isOverlay ? 'interface-overlay' : 'edge',
      points,
      fromPort,
      toPort,
      ringId: !isOverlay && isVisibleInternal && edge.ring_id ? edge.ring_id : undefined,
      fromSystem: isOverlay ? fromNode?.system : undefined,
      toSystem: isOverlay ? toNode?.system : undefined,
      label: isOverlay
        ? `Schnittstelle ${fromNode?.system ?? edge.system} → ${toNode?.system ?? '?'} · ${roleLabel(edge.role)}`
        : undefined,
    });
  }

  // Overlay-Kanten, deren Endpunkt in einem Ringmodul liegt, konnten nicht
  // über ELK geroutet werden (Ringknoten sind dort nicht enthalten). Sie
  // werden als orthogonale Hilfslinie zwischen den Kartenmitten gezeichnet.
  for (const edge of project.edges) {
    if (!overlayEdgeIds.has(edge.id) || renderedEdgeIds.has(edge.id)) continue;
    const fromLayout = nodeLayouts.get(edge.from);
    const toLayout = nodeLayouts.get(edge.to);
    if (!fromLayout || !toLayout) continue;
    const start = { x: fromLayout.x + fromLayout.width / 2, y: fromLayout.y + fromLayout.height / 2 };
    const end = { x: toLayout.x + toLayout.width / 2, y: toLayout.y + toLayout.height / 2 };
    const points: LayoutPoint[] = [start];
    if (Math.abs(end.x - start.x) > 1 && Math.abs(end.y - start.y) > 1) {
      if (Math.abs(end.x - start.x) >= Math.abs(end.y - start.y)) {
        const midX = (start.x + end.x) / 2;
        points.push({ x: midX, y: start.y }, { x: midX, y: end.y });
      } else {
        const midY = (start.y + end.y) / 2;
        points.push({ x: start.x, y: midY }, { x: end.x, y: midY });
      }
    }
    points.push(end);
    const fromNode = firstById.get(edge.from);
    const toNode = firstById.get(edge.to);
    layoutEdges.push({
      id: edge.id,
      edge,
      kind: 'interface-overlay',
      points,
      fromPort: null,
      toPort: null,
      fromSystem: fromNode?.system,
      toSystem: toNode?.system,
      label: `Schnittstelle ${fromNode?.system ?? edge.system} → ${toNode?.system ?? '?'} · ${roleLabel(edge.role)}`,
    });
  }

  layoutEdges.sort((a, b) => a.id.localeCompare(b.id));

  // Kantenlabels: Reguläre ELK-Kanten nutzen die von ELK reservierten und
  // platzierten Boxen; Ringketten-Kanten (dieselbe Kantenart `edge`, nur anders
  // geroutet) erhalten ihre Labels entlang des orthogonalen Pfads. Beide werden
  // gegen Knoten, Ringmodule und weitere Labels geprüft. Ist kein vollständiges
  // Label möglich, bleibt eine kompakte Tag-Pille (Kabeltyp/Länge im Tooltip).
  if (options.showEdgeLabels) {
    const nodeBoxes: LayoutBox[] = [];
    for (const node of nodeLayouts.values()) {
      nodeBoxes.push({ x: node.x, y: node.y, width: node.width, height: node.height });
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
    const overlaps = (a: LayoutBox, b: LayoutBox, gap: number): boolean =>
      a.x < b.x + b.width + gap &&
      a.x + a.width + gap > b.x &&
      a.y < b.y + b.height + gap &&
      a.y + a.height + gap > b.y;
    const acceptedLabels: LayoutBox[] = [];

    const assignFallbackPill = (layoutEdge: LayoutEdge) => {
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

    // 1. Reguläre ELK-Kanten (inkl. Ring-Fallback im ELK-Graphen).
    for (const layoutEdge of layoutEdges) {
      if (layoutEdge.kind !== 'edge' || ringChainEdgeIds.has(layoutEdge.id)) continue;
      const elkBox = elkLabelById.get(layoutEdge.id);
      const blocked =
        !elkBox ||
        nodeBoxes.some((box) => overlaps(elkBox, box, 1)) ||
        ringBoxes.some((entry) => overlaps(elkBox, entry.box, 1)) ||
        acceptedLabels.some((box) => overlaps(elkBox, box, 1));
      if (elkBox && !blocked) {
        layoutEdge.labelBox = elkBox;
        layoutEdge.labelMode = 'full';
        acceptedLabels.push(elkBox);
        continue;
      }
      assignFallbackPill(layoutEdge);
    }

    // 2. Ringketten-Kanten: volles Label am Pfad, sonst Tag-Pille. Die eigene
    // Ring-Box blockiert nicht (die Labels liegen in den reservierten Lücken),
    // wohl aber Karten, andere Ringmodule und bereits platzierte Labels.
    for (const layoutEdge of layoutEdges) {
      if (!ringChainEdgeIds.has(layoutEdge.id)) continue;
      const metrics = measureEdgeLabel(layoutEdge.edge);
      const ownRingBox =
        layoutEdge.ringId !== undefined
          ? ringBoxes.find((entry) => entry.id === layoutEdge.ringId)?.box
          : undefined;
      const otherRingBoxes = ringBoxes.filter((entry) => entry.box !== ownRingBox);
      const blocked = (candidate: LayoutBox): boolean =>
        nodeBoxes.some((box) => overlaps(candidate, box, 2)) ||
        otherRingBoxes.some((entry) => overlaps(candidate, entry.box, 2)) ||
        acceptedLabels.some((box) => overlaps(candidate, box, 2));
      const fullBox = labelCandidatesOnPath(layoutEdge.points, metrics.width, metrics.height).find(
        (candidate) => !blocked(candidate),
      );
      if (fullBox) {
        layoutEdge.labelBox = fullBox;
        layoutEdge.labelMode = 'full';
        acceptedLabels.push(fullBox);
        continue;
      }
      assignFallbackPill(layoutEdge);
    }
  }

  const nodes = [...nodeLayouts.values()];
  const visibleNodeIds = new Set(entries.keys());
  const visibleEdgeIds = new Set(visibleEdges.map((edge) => edge.id));
  const bounds = computeBounds(nodes, [], layoutEdges);
  return {
    viewMode: 'technik',
    layoutMode: 'elk',
    nodes,
    edges: layoutEdges,
    containers: [],
    rings,
    bounds,
    visibleNodeIds,
    visibleEdgeIds,
    ports: layoutPorts,
    ghostNodeIds: new Set(ghostNodes.keys()),
    totalNodes: project.nodes.length,
    totalEdges: project.edges.length,
    hiddenNodeCount: project.nodes.length - visibleNodeIds.size,
    hiddenEdgeCount: project.edges.length - visibleEdgeIds.size,
    collapsedHiddenCount: nodes.reduce((sum, node) => sum + node.collapsedHiddenCount, 0),
  };
}
