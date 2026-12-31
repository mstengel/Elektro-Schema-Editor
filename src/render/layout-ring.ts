import type { Edge, ProjectNode, System } from '../domain/types';
import type { LayoutPoint, NodeSize } from './layout-types';
import { measureEdgeLabel } from './layout-measure';

export interface RingCandidate {
  id: string;
  /** Knoten-IDs in Ringreihenfolge; `edges[i]` verbindet `order[i]` mit `order[(i+1) % n]`. */
  order: string[];
  /** Kanten in Ringreihenfolge; alle Kanten sind gleichwertige Ringleitungen. */
  edges: Edge[];
}

/**
 * Erkennt geschlossene Ringe unter den sichtbaren Kanten mit `ring_id`:
 * jedes beteiligte Betriebsmittel hat Grad 2, der Ring ist zusammenhängend,
 * alle Kanten liegen im aktiven Gewerk. Die Reihenfolge beginnt bevorzugt an
 * einem als Anker geeigneten Knoten (Rolle `distribution`, z. B. BMZ oder ein
 * Verteiler), sonst bei der kleinsten ID. Die Traversierungsreihenfolge dient
 * nur der kompakten Darstellung; sie zeichnet keine Kante als besonders aus.
 *
 * Mehrere Ringe dürfen sich denselben Ankerknoten teilen – die Erkennung
 * erfolgt je `ring_id` unabhängig.
 */
export function detectRings(
  ringEdges: readonly Edge[],
  activeSystem: System,
  visibleNodes: ReadonlyMap<string, ProjectNode>,
  isPreferredAnchor?: (node: ProjectNode) => boolean,
): RingCandidate[] {
  const groups = new Map<string, Edge[]>();
  for (const edge of ringEdges) {
    if (!edge.ring_id) continue;
    if (edge.system !== activeSystem) continue;
    if (!visibleNodes.has(edge.from) || !visibleNodes.has(edge.to)) continue;
    if (edge.from === edge.to) continue;
    const list = groups.get(edge.ring_id) ?? [];
    list.push(edge);
    groups.set(edge.ring_id, list);
  }

  const candidates: RingCandidate[] = [];
  const ids = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  for (const ringId of ids) {
    const group = groups.get(ringId)!;
    if (group.length < 2) continue;

    const adjacency = new Map<string, Array<{ edge: Edge; other: string }>>();
    let ok = true;
    for (const edge of group) {
      if (!edge.ring_id || edge.system !== activeSystem) {
        ok = false;
        break;
      }
      const fromList = adjacency.get(edge.from) ?? [];
      fromList.push({ edge, other: edge.to });
      adjacency.set(edge.from, fromList);
      const toList = adjacency.get(edge.to) ?? [];
      toList.push({ edge, other: edge.from });
      adjacency.set(edge.to, toList);
    }
    if (!ok || adjacency.size !== group.length) continue;
    for (const list of adjacency.values()) {
      if (list.length !== 2) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    // Startknoten: bevorzugt ein geeigneter Anker (z. B. Rolle distribution),
    // sonst deterministisch die kleinste ID.
    const nodeIds = [...adjacency.keys()];
    const sortedIds = [...nodeIds].sort((a, b) => a.localeCompare(b));
    const start =
      (isPreferredAnchor
        ? sortedIds.find((id) => {
            const node = visibleNodes.get(id);
            return Boolean(node && isPreferredAnchor(node));
          })
        : undefined) ?? sortedIds[0]!;

    const order: string[] = [start];
    const edges: Edge[] = [];
    let current = start;
    let previousEdgeId: string | null = null;
    let closed = false;
    while (edges.length <= group.length) {
      const options = (adjacency.get(current) ?? [])
        .filter((entry) => entry.edge.id !== previousEdgeId)
        .sort((a, b) => a.edge.id.localeCompare(b.edge.id));
      const next = options[0];
      if (!next) break;
      edges.push(next.edge);
      previousEdgeId = next.edge.id;
      if (next.other === start) {
        closed = true;
        break;
      }
      if (order.includes(next.other)) break;
      order.push(next.other);
      current = next.other;
    }
    if (!closed || order.length !== group.length || edges.length !== group.length) continue;
    candidates.push({ id: ringId, order, edges });
  }
  return candidates;
}

export interface RingChainPlacement {
  nodeId: string;
  /** Linke obere Ecke der Karte relativ zur Modul-Box. */
  x: number;
  y: number;
  width: number;
  height: number;
  row: number;
  col: number;
}

export interface RingChainGeometry {
  width: number;
  height: number;
  cols: number;
  rows: number;
  /** Platzierungen der Ringgeräte ohne Ankerknoten (BMZ). */
  placements: Map<string, RingChainPlacement>;
  /**
   * Orthogonale Pfade der Kettenkanten zwischen aufeinanderfolgenden
   * Ringgeräten, indiziert wie `candidate.edges` (Index 1 … n-2), relativ zur
   * Modul-Box.
   */
  internalPaths: Map<number, LayoutPoint[]>;
  /** Seite, auf der das letzte Ringgerät die Kette schließt (nur Routing). */
  exitSide: 'left' | 'right';
}

const GUTTER_X = 34;
const PAD_Y = 12;
const CARD_GAP_X = 38;
const CARD_GAP_Y = 44;
const MAX_COLS = 10;
/** Abstand der äußeren Schließspur vom Rand der Modul-Box (nur Routing). */
export const RING_LANE_INSET = 10;

const DEFAULT_CARD: NodeSize = { width: 164, height: 68 };

function cleanPoints(points: LayoutPoint[]): LayoutPoint[] {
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

/**
 * Legt die Geräte eines Rings als kompakte, umbrochene Kette (Schleife) an:
 * Der Ankerknoten (z. B. BMZ) bleibt im ELK-Graphen; die übrigen Geräte werden
 * serpentinenförmig in einem Raster angeordnet (Zeile 1 nach rechts, Zeile 2
 * nach links usw.). So bleiben auch Ringe mit 30–50 Meldern überschaubar und
 * mehrere Ringe können sich eine Zentrale teilen. Die schließende Kante verläuft
 * vom letzten Gerät aus reinem Routing-Grund außen herum zurück zum Anker; sie
 * ist fachlich eine gleichwertige Ringleitung wie jede andere.
 *
 * Die Spaltenzahl wird so gewählt, dass das Modul ungefähr das Seitenverhältnis
 * der Zeichenfläche trifft (Karten sind selbst ca. 3–4× breiter als hoch, daher
 * nicht einfach √n). So entsteht bei großen Ringketten ein kompaktes Raster
 * statt eines sehr breiten Streifens.
 */
export function layoutRingChain(
  candidate: RingCandidate,
  sizes: ReadonlyMap<string, NodeSize>,
  canvasAspect: number,
  withEdgeLabels = false,
): RingChainGeometry {
  const deviceIds = candidate.order.slice(1);
  const m = deviceIds.length;
  const dims = deviceIds.map((id) => sizes.get(id) ?? DEFAULT_CARD);
  const cellW = Math.max(1, ...dims.map((dim) => dim.width));
  const cellH = Math.max(1, ...dims.map((dim) => dim.height));
  const aspect =
    Number.isFinite(canvasAspect) && canvasAspect > 0
      ? Math.max(0.8, Math.min(2.4, canvasAspect))
      : 1.2;

  // Bei aktiven Kantenlabels Platz für die kompakte Annotation zwischen den
  // Karten reservieren; ohne Labels bleibt das Raster kompakt.
  let gapX = CARD_GAP_X;
  let gapY = CARD_GAP_Y;
  if (withEdgeLabels) {
    let maxW = 0;
    let maxH = 0;
    for (const edge of candidate.edges) {
      const metrics = measureEdgeLabel(edge);
      maxW = Math.max(maxW, metrics.width);
      maxH = Math.max(maxH, metrics.height);
    }
    gapX = Math.max(gapX, maxW + 12);
    gapY = Math.max(gapY, maxH + 20);
  }

  const maxCols = Math.max(1, Math.min(MAX_COLS, m));
  let cols = 1;
  let bestScore = Infinity;
  for (let option = 1; option <= maxCols; option += 1) {
    const optionRows = Math.ceil(m / option);
    const optionWidth = option * cellW + (option - 1) * gapX + GUTTER_X * 2;
    const optionHeight = optionRows * cellH + (optionRows - 1) * gapY + PAD_Y * 2;
    const score = Math.abs(Math.log(optionWidth / optionHeight / aspect));
    if (score < bestScore - 1e-9) {
      bestScore = score;
      cols = option;
    }
  }
  const rows = Math.max(1, Math.ceil(m / cols));

  const gridW = cols * cellW + (cols - 1) * gapX;
  const gridH = rows * cellH + (rows - 1) * gapY;
  const width = gridW + GUTTER_X * 2;
  const height = gridH + PAD_Y * 2;

  const placements = new Map<string, RingChainPlacement>();
  const orderByPlacement: RingChainPlacement[] = [];
  for (let index = 0; index < m; index += 1) {
    const id = deviceIds[index]!;
    const dim = dims[index]!;
    const row = Math.floor(index / cols);
    const slot = index % cols;
    const col = row % 2 === 0 ? slot : cols - 1 - slot;
    const placement: RingChainPlacement = {
      nodeId: id,
      x: GUTTER_X + col * (cellW + gapX) + (cellW - dim.width) / 2,
      y: PAD_Y + row * (cellH + gapY) + (cellH - dim.height) / 2,
      width: dim.width,
      height: dim.height,
      row,
      col,
    };
    placements.set(id, placement);
    orderByPlacement.push(placement);
  }

  const internalPaths = new Map<number, LayoutPoint[]>();
  for (let i = 0; i + 1 < orderByPlacement.length; i += 1) {
    const from = orderByPlacement[i]!;
    const to = orderByPlacement[i + 1]!;
    let points: LayoutPoint[];
    if (from.row === to.row) {
      const rightward = to.x > from.x;
      const start = {
        x: rightward ? from.x + from.width : from.x,
        y: from.y + from.height / 2,
      };
      const end = {
        x: rightward ? to.x : to.x + to.width,
        y: to.y + to.height / 2,
      };
      points = [start, end];
    } else {
      // Serpentine: Zeilenwechsel erfolgt in derselben Spalte.
      const start = { x: from.x + from.width / 2, y: from.y + from.height };
      const end = { x: to.x + to.width / 2, y: to.y };
      points = [start, end];
    }
    internalPaths.set(i + 1, cleanPoints(points));
  }

  const lastPlacement = orderByPlacement[orderByPlacement.length - 1]!;
  const exitSide: 'left' | 'right' = lastPlacement.row % 2 === 0 ? 'right' : 'left';

  return { width, height, cols, rows, placements, internalPaths, exitSide };
}
