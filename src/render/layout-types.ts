import type {
  Edge,
  EdgeRole,
  NodeType,
  Port,
  ProjectNode,
  Space,
  SpaceKind,
  System,
} from '../domain/types';

export type PortDetail = 'full' | 'dot' | 'hidden';
export type LayoutMode = 'aspect2d' | 'elk';
export type LayoutDirection = 'DOWN' | 'RIGHT';
/** Layout-Richtung mit „automatisch“ (nach Seitenverhältnis der Zeichenfläche). */
export type DirectionSetting = 'auto' | LayoutDirection;
export type ViewMode = 'technik' | 'ort';

export interface DiagramFilters {
  /** Schlüssel sind die freien Gewerks-IDs des Projekts. */
  systems: Record<System, boolean>;
  /** Schlüssel sind die freien Knotentyp-IDs des Projekts. */
  types: Record<NodeType, boolean>;
  /** Geschoss-Sichtbarkeit in der Ortsansicht, indiziert nach Space-ID (`kind: floor`). */
  floors: Record<string, boolean>;
}

export interface DiagramLayoutOptions {
  viewMode: ViewMode;
  /** Aktives Gewerk in der Technikansicht. */
  system: System;
  filters: DiagramFilters;
  collapsed: ReadonlySet<string>;
  portDetail: PortDetail;
  /** Layout-Pass: deterministisches Flächenlayout (Standard) oder klassisches ELK. */
  layoutMode: LayoutMode;
  /** Interner Ziel-Seitenverhältniswert (Breite/Höhe); sonst aus `canvasAspect` abgeleitet. */
  targetAspectRatio?: number;
  direction: DirectionSetting;
  /** Gestricheltes Schnittstellen-Overlay mit Fremdgewerks-Knoten in der Technikansicht. */
  showInterfaces: boolean;
  /** Kabel in der Ortsansicht (Standard: aus). */
  showCables: boolean;
  /** Kantenbeschriftung in der Technikansicht; beeinflusst das ELK-Layout (Label-Platz). */
  showEdgeLabels: boolean;
  /** Seitenverhältnis der Zeichenfläche (Breite / Höhe). */
  canvasAspect: number;
}

export interface LayoutPoint {
  x: number;
  y: number;
}

export interface LayoutBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

/** Rechteck in absoluten Diagrammkoordinaten (linke obere Ecke). */
export interface LayoutBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutPort {
  /** Projektweite Port-ID (`nodeId:portId`). */
  key: string;
  id: string;
  nodeId: string;
  port: Port;
  x: number;
  y: number;
  width: number;
  height: number;
  side: 'NORTH' | 'SOUTH' | 'EAST' | 'WEST';
}

/** Schnittstelle eines sichtbaren Betriebsmittels zu einem anderen Gewerk. */
export interface InterfaceBadge {
  edgeId: string;
  edge: Edge;
  /** `in`: das sichtbare Gerät wird aus dem Fremdgewerk versorgt/angesteuert; `out`: es geht dorthin. */
  direction: 'in' | 'out';
  otherNodeId: string;
  otherNodeSystem: System;
  otherNodeName: string;
  role?: EdgeRole;
  /** Port am sichtbaren Knoten (falls die Kante dort einen Port nutzt). */
  portId?: string;
}

export interface LayoutNode {
  id: string;
  node: ProjectNode;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Technische Tiefe (nur innerhalb desselben Gewerkes). */
  depth: number;
  parentId: string | null;
  /** Zugeklappt und dadurch ohne sichtbare technische Nachfahren. */
  collapsed: boolean;
  collapsedHiddenCount: number;
  /** Sichtbare direkte technische Kinder. */
  childIds: string[];
  /** Sichtbare, kantenlose Kindknoten, die in dieser Karte integriert dargestellt werden. */
  embeddedIds?: string[];
  /** Elternknoten, in dessen Karte dieser Knoten integriert dargestellt wird. */
  embeddedIn?: string | null;
  descendantCount: number;
  ports: LayoutPort[];
  /** Aufgelöster Raum (`location_id`). */
  roomId: string | null;
  roomLabel: string;
  roomName: string;
  /** Schnittstellen-Badges (nur Technikansicht). */
  interfaces: InterfaceBadge[];
  /** Nur im Schnittstellen-Overlay eingeblendeter Fremdgewerks-Knoten. */
  ghost: boolean;
  /** Ring, zu dem der Knoten gehört (bei geteilter Zentrale der erste Ring). */
  ringId?: string;
  /**
   * Nur `aspect2d`: gedachter Bereich um diesen Strukturknoten (Ankerkarte oben
   * links, darin die gepackten Kindbereiche/-karten). Wird nicht gezeichnet,
   * sondern begrenzt Packung, Routing und Seitenverhältnis.
   */
  region?: LayoutBox;
  /** Summen-Badge auf der Strukturkarte (nur `aspect2d`, aufgeklappt). */
  badgeText?: string;
}

/** Äußere Gruppe der Technikansicht (z. B. Schnittstellen-Overlay). */
export interface LayoutGroup {
  id: string;
  kind: 'interface';
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type LayoutEdgeKind =
  | 'edge'
  | 'interface-overlay'
  | 'cable'
  | 'cable-interface';

export interface LayoutEdge {
  /** Eindeutig innerhalb des Layouts (Projekt-Kanten-ID). */
  id: string;
  edge: Edge;
  kind: LayoutEdgeKind;
  points: LayoutPoint[];
  fromPort: LayoutPort | null;
  toPort: LayoutPort | null;
  label?: string;
  /** Vollständiges zweizeiliges Label (von ELK reserviert) oder kompakte Tag-Pille. */
  labelBox?: LayoutBox;
  labelMode?: 'full' | 'tag';
  ringId?: string;
  fromSystem?: System;
  toSystem?: System;
}

/** Räumlicher Container der Ortsansicht (Gebäude, Geschoss, Raum). */
export interface LayoutContainer {
  id: string;
  space: Space;
  kind: SpaceKind;
  label: string;
  sublabel: string;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  /** Anzahl sichtbarer Geräte (nur bei `kind: room`). */
  deviceCount: number;
}

export interface LayoutRingInfo {
  id: string;
  /** Ankerknoten des Rings (z. B. BMZ), der im ELK-Graphen verbleibt. */
  rootId: string;
  /** Knoten in Ringreihenfolge ab Ankerknoten. */
  nodeIds: string[];
  /** Mittelpunkt und Größe der kettenförmig umbrochenen Ring-Box. */
  cx: number;
  cy: number;
  width: number;
  height: number;
}

export interface DiagramLayout {
  /** Ansichtsmodus, aus dem das Layout stammt (Technik oder Ort). */
  viewMode: ViewMode;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  /** Nur Ortsansicht: Gebäude-, Geschoss- und Raumrahmen. */
  containers: LayoutContainer[];
  /** Nur Technikansicht: äußere Gruppenrahmen (z. B. Schnittstellen-Overlay). */
  groups?: LayoutGroup[];
  /** Verwendeter Layout-Pass (additiv, für Diagnose/Tests). */
  layoutMode?: LayoutMode;
  /** Nur Technikansicht: als Ring gezeichnete geschlossene Ringe. */
  rings: LayoutRingInfo[];
  bounds: LayoutBounds;
  visibleNodeIds: Set<string>;
  visibleEdgeIds: Set<string>;
  /** Sichtbare Ports, indiziert nach `nodeId:portId`. */
  ports: Map<string, LayoutPort>;
  ghostNodeIds: Set<string>;
  totalNodes: number;
  totalEdges: number;
  hiddenNodeCount: number;
  hiddenEdgeCount: number;
  collapsedHiddenCount: number;
}

export interface NodeSize {
  width: number;
  height: number;
}

export function interfaceBadgeText(badge: Pick<InterfaceBadge, 'direction' | 'otherNodeSystem' | 'otherNodeId'>): string {
  const arrow = badge.direction === 'in' ? '←' : '→';
  return `${arrow} ${badge.otherNodeSystem} · ${badge.otherNodeId}`;
}

export function computeBounds(
  nodes: ReadonlyArray<{ x: number; y: number; width: number; height: number; ports?: readonly LayoutPort[] }>,
  containers: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  edges: ReadonlyArray<{ points: readonly LayoutPoint[]; labelBox?: LayoutBox }>,
): LayoutBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const node of nodes) {
    include(node.x, node.y);
    include(node.x + node.width, node.y + node.height);
    for (const port of node.ports ?? []) {
      include(port.x, port.y);
      include(port.x + port.width, port.y + port.height);
    }
  }
  for (const container of containers) {
    include(container.x, container.y);
    include(container.x + container.width, container.y + container.height);
  }
  for (const edge of edges) {
    for (const point of edge.points) include(point.x, point.y);
    if (edge.labelBox) {
      include(edge.labelBox.x, edge.labelBox.y);
      include(edge.labelBox.x + edge.labelBox.width, edge.labelBox.y + edge.labelBox.height);
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}
