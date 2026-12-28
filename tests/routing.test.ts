import { describe, expect, it } from 'vitest';
import projectJson from '../src/data/examples/project.json';
import type { Project } from '../src/domain/types';
import {
  computeDiagramLayout,
  createDefaultFilters,
  type DiagramLayout,
  type DiagramLayoutOptions,
} from '../src/render/layout';
import {
  buildLaneGrid,
  createLaneRouter,
  oppositeDir,
  type RouteDir,
} from '../src/render/lane-router';
import type { Point } from '../src/render/router';

const project = projectJson as unknown as Project;
const ROUTE_CLEARANCE = 10;
const MIN_SEGMENT = 10;
const MIN_STUB = 8;
const MIN_PARALLEL = 6;
const MAX_DETOUR = 1.4;

function options(system: 'ELT' | 'GMA' | 'GA'): DiagramLayoutOptions {
  return {
    viewMode: 'technik',
    system,
    filters: createDefaultFilters(project),
    collapsed: new Set<string>(),
    portDetail: 'full',
    layoutMode: 'aspect2d',
    direction: 'auto',
    showInterfaces: false,
    showCables: false,
    showEdgeLabels: true,
    canvasAspect: 1.6,
  };
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Segment {
  edgeId: string;
  a: Point;
  b: Point;
  horizontal: boolean;
  line: number;
  min: number;
  max: number;
  length: number;
}

function overlaps(a: Box, b: Box, eps = 0.5): boolean {
  return (
    a.x < b.x + b.width - eps &&
    a.x + a.width > b.x + eps &&
    a.y < b.y + b.height - eps &&
    a.y + a.height > b.y + eps
  );
}

function segDistToBox(a: Point, b: Point, r: Box): number {
  const x0 = r.x;
  const x1 = r.x + r.width;
  const y0 = r.y;
  const y1 = r.y + r.height;
  const vertical = Math.abs(a.x - b.x) < 0.01;
  if (vertical) {
    const x = a.x;
    const sy0 = Math.min(a.y, b.y);
    const sy1 = Math.max(a.y, b.y);
    if (sy1 > y0 && sy0 < y1) {
      if (x > x0 && x < x1) return -1;
      return Math.min(Math.abs(x - x0), Math.abs(x - x1));
    }
    const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
    const dy = sy1 <= y0 ? y0 - sy1 : sy0 >= y1 ? sy0 - y1 : 0;
    return Math.hypot(dx, dy);
  }
  const y = a.y;
  const sx0 = Math.min(a.x, b.x);
  const sx1 = Math.max(a.x, b.x);
  if (sx1 > x0 && sx0 < x1) {
    if (y > y0 && y < y1) return -1;
    return Math.min(Math.abs(y - y0), Math.abs(y - y1));
  }
  const dx = sx1 <= x0 ? x0 - sx1 : sx0 >= x1 ? sx0 - x1 : 0;
  const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
  return Math.hypot(dx, dy);
}

function dirOf(a: Point, b: Point): RouteDir {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 0 : 1;
  return dy > 0 ? 2 : 3;
}

/** Leitet den Stub-Endpunkt aus Kartenbox und erster/letzter Laufrichtung ab. */
function stubEndOf(box: Box, travel: RouteDir, isStart: boolean): Point {
  // Beim Start läuft die Kante vom Anker nach außen; am Ziel läuft sie vom
  // Stub-Endpunkt zum Anker (entgegen der Außennormale).
  if (isStart) {
    if (travel === 2) return { x: 0, y: box.y + box.height + ROUTE_CLEARANCE }; // SOUTH → unten
    if (travel === 3) return { x: 0, y: box.y - ROUTE_CLEARANCE }; // NORTH → oben
    if (travel === 1) return { x: box.x - ROUTE_CLEARANCE, y: 0 }; // WEST → links
    return { x: box.x + box.width + ROUTE_CLEARANCE, y: 0 }; // EAST → rechts
  }
  // Ziel: Ankunftsrichtung zeigt in die Karte hinein.
  if (travel === 2) return { x: 0, y: box.y - ROUTE_CLEARANCE }; // von oben nach unten → oben
  if (travel === 3) return { x: 0, y: box.y + box.height + ROUTE_CLEARANCE }; // von unten nach oben → unten
  if (travel === 0) return { x: box.x - ROUTE_CLEARANCE, y: 0 }; // nach rechts → links
  return { x: box.x + box.width + ROUTE_CLEARANCE, y: 0 }; // nach links → rechts
}

function stubEndpoints(
  edge: DiagramLayout['edges'][number],
  fromBox: Box,
  toBox: Box,
): { start: Point; end: Point } {
  const points = edge.points;
  const first = points[0]!;
  const second = points[1]!;
  const beforeLast = points[points.length - 2]!;
  const last = points[points.length - 1]!;
  const startDir = dirOf(first, second);
  const endTravel = dirOf(beforeLast, last);
  const s = stubEndOf(fromBox, startDir, true);
  const e = stubEndOf(toBox, endTravel, false);
  return {
    start: {
      x: startDir < 2 ? s.x : first.x,
      y: startDir < 2 ? first.y : s.y,
    },
    end: {
      x: endTravel < 2 ? e.x : last.x,
      y: endTravel < 2 ? last.y : e.y,
    },
  };
}

function pathLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 0; i + 1 < points.length; i += 1) {
    total += Math.abs(points[i + 1]!.x - points[i]!.x) + Math.abs(points[i + 1]!.y - points[i]!.y);
  }
  return total;
}

function freePathLength(
  cards: Box[],
  edges: DiagramLayout['edges'],
  stubs: Array<{ start: Point; end: Point }>,
): number[] {
  const terminals: Point[] = [];
  for (const s of stubs) terminals.push(s.start, s.end);
  const grid = buildLaneGrid(cards, {
    clearance: ROUTE_CLEARANCE,
    bendPenalty: 0,
    terminalPoints: terminals,
    outerOffset: ROUTE_CLEARANCE + 8,
    boundaryPenalty: 0,
    terminalPenalty: 0,
    lanePenalty: 0,
    markTerminals: false,
  });
  const router = createLaneRouter(grid);
  const result: number[] = [];
  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i]!;
    const s = stubs[i]!;
    const points = edge.points;
    const startDir = dirOf(points[0]!, points[1]!);
    const endTravel = dirOf(points[points.length - 2]!, points[points.length - 1]!);
    const path = router.route({
      start: s.start,
      end: s.end,
      startDir,
      endNormal: oppositeDir(endTravel),
      hardOccupancy: false,
      minSegment: 0.001,
      bendPenalty: 0,
    });
    result.push(path ? pathLength(path) : -1);
  }
  return result;
}

function checkRoutingQuality(layout: DiagramLayout, label: string): void {
  const cards = layout.nodes.filter((node) => !node.embeddedIn);
  const cardBoxes = cards.map((node) => ({ x: node.x, y: node.y, width: node.width, height: node.height }));
  const nodeById = new Map(cards.map((node) => [node.id, node]));
  const edges = layout.edges.filter((edge) => edge.points.length >= 2);
  const segments: Segment[] = [];

  let bends = 0;
  const anchors = new Map<string, string[]>();
  const anchorKey = (p: Point): string => `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
  const registerAnchor = (p: Point, edgeId: string): void => {
    const key = anchorKey(p);
    const list = anchors.get(key) ?? [];
    list.push(edgeId);
    anchors.set(key, list);
  };

  const stubs: Array<{ start: Point; end: Point }> = [];
  const routedLengths: number[] = [];

  for (const edge of edges) {
    const points = edge.points;
    const fromNode = nodeById.get(edge.edge.from);
    const toNode = nodeById.get(edge.edge.to);
    expect(fromNode, `${edge.id} Startkarte`).toBeDefined();
    expect(toNode, `${edge.id} Zielkarte`).toBeDefined();
    if (!fromNode || !toNode) continue;
    const fromBox = { x: fromNode.x, y: fromNode.y, width: fromNode.width, height: fromNode.height };
    const toBox = { x: toNode.x, y: toNode.y, width: toNode.width, height: toNode.height };
    bends += Math.max(0, points.length - 2);
    registerAnchor(points[0]!, edge.id);
    registerAnchor(points[points.length - 1]!, edge.id);

    const first = points[0]!;
    const next = points[1]!;
    const prev = points[points.length - 2]!;
    const last = points[points.length - 1]!;
    const firstLen = Math.abs(next.x - first.x) + Math.abs(next.y - first.y);
    const lastLen = Math.abs(last.x - prev.x) + Math.abs(last.y - prev.y);
    expect(firstLen, `${edge.id} Stub-Startlänge`).toBeGreaterThanOrEqual(MIN_STUB - 1e-6);
    expect(lastLen, `${edge.id} Stub-Ziellänge`).toBeGreaterThanOrEqual(MIN_STUB - 1e-6);

    // Erster/letzter Abschnitt: senkrecht zur Kartenseite bzw. am Port vertikal.
    if (!edge.fromPort) {
      const vertical = Math.abs(next.x - first.x) < 0.01;
      const horizontal = Math.abs(next.y - first.y) < 0.01;
      const onTop = Math.abs(first.y - fromNode.y) < 0.75;
      const onBottom = Math.abs(first.y - (fromNode.y + fromNode.height)) < 0.75;
      const onLeft = Math.abs(first.x - fromNode.x) < 0.75;
      const onRight = Math.abs(first.x - (fromNode.x + fromNode.width)) < 0.75;
      if (onTop) {
        expect(vertical && next.y < first.y, `${edge.id} verlässt oben senkrecht`).toBe(true);
      } else if (onBottom) {
        expect(vertical && next.y > first.y, `${edge.id} verlässt unten senkrecht`).toBe(true);
      } else if (onLeft) {
        expect(horizontal && next.x < first.x, `${edge.id} verlässt links senkrecht`).toBe(true);
      } else if (onRight) {
        expect(horizontal && next.x > first.x, `${edge.id} verlässt rechts senkrecht`).toBe(true);
      }
    } else {
      expect(Math.abs(next.x - first.x) < 0.01, `${edge.id} Portstart vertikal`).toBe(true);
      expect(next.y > first.y, `${edge.id} Portstart nach außen`).toBe(true);
    }
    if (!edge.toPort) {
      const vertical = Math.abs(last.x - prev.x) < 0.01;
      const horizontal = Math.abs(last.y - prev.y) < 0.01;
      const onTop = Math.abs(last.y - toNode.y) < 0.75;
      const onBottom = Math.abs(last.y - (toNode.y + toNode.height)) < 0.75;
      const onLeft = Math.abs(last.x - toNode.x) < 0.75;
      const onRight = Math.abs(last.x - (toNode.x + toNode.width)) < 0.75;
      if (onTop) {
        expect(vertical && prev.y < last.y, `${edge.id} trifft oben senkrecht`).toBe(true);
      } else if (onBottom) {
        expect(vertical && prev.y > last.y, `${edge.id} trifft unten senkrecht`).toBe(true);
      } else if (onLeft) {
        expect(horizontal && prev.x < last.x, `${edge.id} trifft links senkrecht`).toBe(true);
      } else if (onRight) {
        expect(horizontal && prev.x > last.x, `${edge.id} trifft rechts senkrecht`).toBe(true);
      }
    } else {
      expect(Math.abs(last.x - prev.x) < 0.01, `${edge.id} Portziel vertikal`).toBe(true);
      expect(prev.y > last.y, `${edge.id} Portziel von außen`).toBe(true);
    }

    // Wandabstand: nur der gerade Lot-Stub darf die eigene Karte berühren.
    const lastIndex = points.length - 2;
    for (let i = 0; i <= lastIndex; i += 1) {
      const a = points[i]!;
      const b = points[i + 1]!;
      const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      expect(len, `${edge.id} Segment ${i} Mindestlänge`).toBeGreaterThanOrEqual(
        MIN_SEGMENT - 1e-6,
      );
      const horizontal = Math.abs(a.y - b.y) < 0.01;
      segments.push({
        edgeId: edge.id,
        a,
        b,
        horizontal,
        line: horizontal ? a.y : a.x,
        min: horizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
        max: horizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
        length: len,
      });
      for (const card of cards) {
        const isOwnStub =
          (i === 0 && card.id === edge.edge.from) ||
          (i === lastIndex && card.id === edge.edge.to);
        if (isOwnStub) continue;
        const box = { x: card.x, y: card.y, width: card.width, height: card.height };
        const dist = segDistToBox(a, b, box);
        expect(
          dist,
          `${edge.id} Segment ${i} zu nah an Karte ${card.id} (${dist.toFixed(2)} px)`,
        ).toBeGreaterThanOrEqual(1 - 1e-6);
      }
    }

    const stub = stubEndpoints(edge, fromBox, toBox);
    stubs.push(stub);
    const stubStartDist = Math.abs(stub.start.x - first.x) + Math.abs(stub.start.y - first.y);
    const stubEndDist = Math.abs(stub.end.x - last.x) + Math.abs(stub.end.y - last.y);
    routedLengths.push(pathLength(points) - stubStartDist - stubEndDist);
  }

  // Keine kollinearen Überlappungen und Mindestabstand paralleler Segmente.
  for (let i = 0; i < segments.length; i += 1) {
    const s1 = segments[i]!;
    for (let j = i + 1; j < segments.length; j += 1) {
      const s2 = segments[j]!;
      if (s1.edgeId === s2.edgeId) continue;
      if (s1.horizontal !== s2.horizontal) continue;
      const overlap = Math.min(s1.max, s2.max) - Math.max(s1.min, s2.min);
      if (overlap <= 0.01) continue;
      const distance = Math.abs(s1.line - s2.line);
      expect(
        distance,
        `${label}: ${s1.edgeId}/${s2.edgeId} kollineare Überlappung (${overlap.toFixed(1)} px)`,
      ).toBeGreaterThan(0.01);
      if (overlap > 0.5) {
        expect(
          distance,
          `${label}: ${s1.edgeId}/${s2.edgeId} Parallelenabstand ${distance.toFixed(2)} px`,
        ).toBeGreaterThanOrEqual(MIN_PARALLEL - 1e-6);
      }
    }
  }

  // Eindeutige Anschlusspunkte (auch an Ports).
  for (const [key, ids] of anchors) {
    expect(ids.length, `${label}: Anschluss ${key} mehrfach belegt (${ids.join(', ')})`).toBe(1);
  }

  // Durchschnittliche Knickzahl und Detour-Faktor gegen den kürzesten
  // hindernisfreien orthogonalen Weg zwischen denselben Stub-Punkten.
  const avgBends = bends / Math.max(1, edges.length);
  expect(avgBends, `${label}: Ø Knickzahl`).toBeLessThanOrEqual(1.5);
  const free = freePathLength(cardBoxes, edges, stubs);
  let worstDetour = 0;
  let detourCount = 0;
  let detourSum = 0;
  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i]!;
    const freeLen = free[i]!;
    const routed = routedLengths[i]!;
    if (freeLen <= 0.01 || routed <= 0.01) continue;
    const factor = routed / freeLen;
    detourCount += 1;
    detourSum += factor;
    if (factor > worstDetour) worstDetour = factor;
    expect(factor, `${label}: ${edge.id} Detour-Faktor ${factor.toFixed(3)}`).toBeLessThanOrEqual(
      MAX_DETOUR + 1e-6,
    );
  }
  expect(detourCount, `${label}: vergleichbare Kanten für Detour`).toBeGreaterThan(0);
  expect(detourSum / detourCount, `${label}: Ø Detour-Faktor`).toBeLessThanOrEqual(1.15);

  // Labels: volle Labels kollidieren weder mit Karten noch untereinander.
  const labelable = layout.edges.filter((edge) => edge.kind === 'edge');
  for (const edge of labelable) {
    expect(edge.labelBox, `${label}: ${edge.id} labelBox`).toBeDefined();
    expect(['full', 'tag']).toContain(edge.labelMode);
    if (edge.labelMode !== 'full') continue;
    for (const card of cards) {
      expect(
        overlaps(edge.labelBox!, card, 0.2),
        `${label}: ${edge.id} Label auf Karte ${card.id}`,
      ).toBe(false);
    }
  }
  const fullLabels = labelable.filter((edge) => edge.labelMode === 'full');
  for (let i = 0; i < fullLabels.length; i += 1) {
    for (let j = i + 1; j < fullLabels.length; j += 1) {
      expect(
        overlaps(fullLabels[i]!.labelBox!, fullLabels[j]!.labelBox!, 0.2),
        `${label}: Labels ${fullLabels[i]!.id}/${fullLabels[j]!.id} überlappen`,
      ).toBe(false);
    }
  }
}

describe('Kanten-Routing (Stufe 4)', () => {
  it('erfüllt Abstand, Stub, Überlappungs-, Detour- und Labelregeln in ELT, GMA und GA', async () => {
    for (const system of ['ELT', 'GMA', 'GA'] as const) {
      const layout = await computeDiagramLayout(project, options(system));
      checkRoutingQuality(layout, system);
    }
  }, 20000);

  it('routet deterministisch identische Geometrie', async () => {
    for (const system of ['GA', 'GMA'] as const) {
      const first = await computeDiagramLayout(project, options(system));
      const second = await computeDiagramLayout(project, options(system));
      expect(second.edges.map((edge) => ({ id: edge.id, points: edge.points }))).toEqual(
        first.edges.map((edge) => ({ id: edge.id, points: edge.points })),
      );
      expect(second.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y }))).toEqual(
        first.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y })),
      );
    }
  }, 15000);
});
