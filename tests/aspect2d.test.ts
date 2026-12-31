import { describe, expect, it } from 'vitest';
import projectJson from '../src/data/examples/project.json';
import type { Edge, Project, ProjectNode } from '../src/domain/types';
import {
  GROUP_BAR_HEIGHT,
  PORT_BAR_HEIGHT,
  computeDiagramLayout,
  createDefaultFilters,
  resolveTargetAspect,
  type DiagramLayout,
  type DiagramLayoutOptions,
} from '../src/render/layout';
import { computeAspect2dLayout } from '../src/render/layout-aspect2d';

const project = projectJson as unknown as Project;

function options(overrides: Partial<DiagramLayoutOptions> = {}): DiagramLayoutOptions {
  return {
    viewMode: 'technik',
    system: 'ELT',
    filters: createDefaultFilters(project),
    collapsed: new Set<string>(),
    portDetail: 'full',
    layoutMode: 'aspect2d',
    direction: 'auto',
    showInterfaces: false,
    showCables: false,
    showEdgeLabels: true,
    canvasAspect: 1.6,
    ...overrides,
  };
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function box(node: { x: number; y: number; width: number; height: number }): Box {
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

function overlaps(a: Box, b: Box, eps = 0.5): boolean {
  return (
    a.x < b.x + b.width - eps &&
    a.x + a.width > b.x + eps &&
    a.y < b.y + b.height - eps &&
    a.y + a.height > b.y + eps
  );
}

function contains(outer: Box, inner: Box, eps = 0.5): boolean {
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.width <= outer.x + outer.width + eps &&
    inner.y + inner.height <= outer.y + outer.height + eps
  );
}

function onBoxBorder(point: { x: number; y: number }, target: Box): boolean {
  const withinX = point.x >= target.x - 0.75 && point.x <= target.x + target.width + 0.75;
  const withinY = point.y >= target.y - 0.75 && point.y <= target.y + target.height + 0.75;
  const onVertical =
    (Math.abs(point.x - target.x) <= 0.75 || Math.abs(point.x - (target.x + target.width)) <= 0.75) &&
    withinY;
  const onHorizontal =
    (Math.abs(point.y - target.y) <= 0.75 || Math.abs(point.y - (target.y + target.height)) <= 0.75) &&
    withinX;
  return onVertical || onHorizontal;
}

function segmentHitsBoxInterior(
  a: { x: number; y: number },
  b: { x: number; y: number },
  rect: Box,
): boolean {
  const eps = 0.75;
  const rx = rect.x + eps;
  const ry = rect.y + eps;
  const rw = rect.width - 2 * eps;
  const rh = rect.height - 2 * eps;
  if (Math.abs(a.x - b.x) < 0.01) {
    const x = a.x;
    const y0 = Math.min(a.y, b.y);
    const y1 = Math.max(a.y, b.y);
    return x > rx && x < rx + rw && y1 > ry && y0 < ry + rh;
  }
  if (Math.abs(a.y - b.y) < 0.01) {
    const y = a.y;
    const x0 = Math.min(a.x, b.x);
    const x1 = Math.max(a.x, b.x);
    return y > ry && y < ry + rh && x1 > rx && x0 < rx + rw;
  }
  return false;
}

/**
 * Prüft die Kernzusagen der Flächenansicht: eigenständige Karten ohne sichtbare
 * Verschachtelung, unsichtbare überlappungsfreie Bereiche mit Anker oben links,
 * orthogonale Kanten ohne Querung fremder Karten sowie kollisionsfreie Labels.
 */
function assertLayoutIntegrity(layout: DiagramLayout): void {
  const nodes = layout.nodes;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parentOf = (nodeId: string): string | null => byId.get(nodeId)?.parentId ?? null;
  const isAncestor = (ancestorId: string, nodeId: string): boolean => {
    let current = parentOf(nodeId);
    const seen = new Set<string>();
    while (current && !seen.has(current)) {
      if (current === ancestorId) return true;
      seen.add(current);
      current = parentOf(current);
    }
    return false;
  };

  // 1. Alle Knoten haben positive Maße; Karten sind normale Karten, keine
  //    eingeschachtelten Container (Strukturkarten mit Summen-Leiste).
  for (const node of nodes) {
    expect(node.width, `${node.id} width`).toBeGreaterThan(0);
    expect(node.height, `${node.id} height`).toBeGreaterThan(0);
    if (node.region) {
      expect(node.region.width, `${node.id} Bereichsbreite`).toBeGreaterThan(0);
      expect(node.region.height, `${node.id} Bereichshöhe`).toBeGreaterThan(0);
      expect(node.height, `${node.id} Strukturkarte in Normalgröße`).toBeGreaterThanOrEqual(
        60 + GROUP_BAR_HEIGHT - 0.01,
      );
      const expectedBadge = `${node.descendantCount} ${
        node.descendantCount === 1 ? 'Element' : 'Elemente'
      }`;
      expect(node.badgeText, `${node.id} Summen-Badge`).toBe(expectedBadge);
    } else {
      expect(node.badgeText, `${node.id} Badge ohne Bereich`).toBeUndefined();
      if (!node.embeddedIn) {
        expect(node.height, `${node.id} Kartenhöhe`).toBeGreaterThanOrEqual(60 - 0.01);
      }
    }
    if (node.embeddedIn) {
      expect(node.height, `${node.id} integrierte Zeile`).toBe(26);
      expect(node.parentId).toBe(node.embeddedIn);
    }
  }

  // 2. Eigenständige Karten (inkl. Geisterkarten) überlappen sich nie und
  //    liegen nie ineinander – nur integrierte Zeilen stecken in ihrer Karte.
  const cards = nodes.filter((node) => !node.embeddedIn);
  for (let i = 0; i < cards.length; i += 1) {
    const a = cards[i]!;
    const ab = box(a);
    for (let j = i + 1; j < cards.length; j += 1) {
      const b = cards[j]!;
      const bb = box(b);
      expect(overlaps(ab, bb), `${a.id} überlappt ${b.id}`).toBe(false);
      expect(contains(ab, bb), `${a.id} umschließt Karte ${b.id}`).toBe(false);
      expect(contains(bb, ab), `${b.id} umschließt Karte ${a.id}`).toBe(false);
    }
  }

  // 3. Unsichtbare Bereiche: Ankerkarte oben links, alle Nachfahren rechts
  //    oder darunter im Bereich, Geschwisterbereiche überlappungsfrei.
  const regions = nodes.filter((node) => node.region);
  for (const node of regions) {
    const region = node.region!;
    expect(node.x - region.x, `${node.id} Anker links`).toBeGreaterThanOrEqual(-0.01);
    expect(node.y - region.y, `${node.id} Anker oben`).toBeGreaterThanOrEqual(-0.01);
    expect(node.x - region.x, `${node.id} Anker nahe links`).toBeLessThanOrEqual(28);
    expect(node.y - region.y, `${node.id} Anker nahe oben`).toBeLessThanOrEqual(28);
    for (const other of nodes) {
      if (other.id === node.id || !isAncestor(node.id, other.id)) continue;
      const otherBox = box(other);
      expect(otherBox.x, `${other.id} links außerhalb ${node.id}`).toBeGreaterThanOrEqual(
        region.x - 0.5,
      );
      expect(otherBox.y, `${other.id} oben außerhalb ${node.id}`).toBeGreaterThanOrEqual(
        region.y - 0.5,
      );
      expect(
        otherBox.x + otherBox.width,
        `${other.id} rechts außerhalb ${node.id}`,
      ).toBeLessThanOrEqual(region.x + region.width + 0.5);
      expect(
        otherBox.y + otherBox.height,
        `${other.id} unten außerhalb ${node.id}`,
      ).toBeLessThanOrEqual(region.y + region.height + 0.5);
      expect(otherBox.x, `${other.id} links vom Anker ${node.id}`).toBeGreaterThanOrEqual(
        node.x - 0.5,
      );
      expect(otherBox.y, `${other.id} über dem Anker ${node.id}`).toBeGreaterThanOrEqual(
        node.y - 0.5,
      );
    }
  }
  for (let i = 0; i < regions.length; i += 1) {
    const a = regions[i]!;
    for (let j = i + 1; j < regions.length; j += 1) {
      const b = regions[j]!;
      if (isAncestor(a.id, b.id) || isAncestor(b.id, a.id)) continue;
      expect(
        overlaps(a.region!, b.region!, 0.5),
        `Bereiche ${a.id} und ${b.id} überlappen`,
      ).toBe(false);
    }
  }

  // 4. Jeder Knoten liegt in der Karte (integriert) oder im Bereich seines
  //    sichtbaren Elternknotens.
  for (const node of nodes) {
    if (!node.parentId) continue;
    const parent = byId.get(node.parentId);
    expect(parent, `${node.id} Elternteil`).toBeDefined();
    if (!parent) continue;
    if (node.embeddedIn) {
      expect(node.embeddedIn).toBe(parent.id);
      expect(contains(box(parent), box(node)), `${node.id} in Karte ${parent.id}`).toBe(true);
      continue;
    }
    expect(parent.region, `${node.id} im Bereich von ${parent.id}`).toBeDefined();
    if (!parent.region) continue;
    expect(contains(parent.region, box(node)), `${node.id} im Bereich von ${parent.id}`).toBe(true);
  }

  // 5. Kanten sind orthogonal, docken an Ports/Karten an und durchqueren keine
  //    fremden Karten (auch nicht integrate Zeilen oder Geisterkarten).
  for (const edge of layout.edges) {
    expect(edge.points.length, `${edge.id} Punkte`).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < edge.points.length; i += 1) {
      const a = edge.points[i - 1]!;
      const b = edge.points[i]!;
      expect(
        Math.abs(a.x - b.x) > 0.02 && Math.abs(a.y - b.y) > 0.02,
        `${edge.id} nicht orthogonal`,
      ).toBe(false);
      expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y), `${edge.id} Nullsegment`).toBeGreaterThan(
        0.01,
      );
    }
    const first = edge.points[0]!;
    const last = edge.points[edge.points.length - 1]!;
    if (edge.fromPort) {
      expect(edge.fromPort.nodeId).toBe(edge.edge.from);
      expect(first.x, `${edge.id} Start am Port (x)`).toBeCloseTo(
        edge.fromPort.x + edge.fromPort.width / 2,
        4,
      );
      expect(first.y, `${edge.id} Start am Port (y)`).toBeCloseTo(
        edge.fromPort.y + edge.fromPort.height,
        4,
      );
    }
    if (edge.toPort) {
      expect(edge.toPort.nodeId).toBe(edge.edge.to);
      expect(last.x, `${edge.id} Ende am Port (x)`).toBeCloseTo(
        edge.toPort.x + edge.toPort.width / 2,
        4,
      );
      expect(last.y, `${edge.id} Ende am Port (y)`).toBeCloseTo(edge.toPort.y, 4);
    }
    const from = byId.get(edge.edge.from);
    const to = byId.get(edge.edge.to);
    expect(from, `${edge.id} Startknoten`).toBeDefined();
    expect(to, `${edge.id} Zielknoten`).toBeDefined();
    if (from && !edge.fromPort) {
      expect(onBoxBorder(first, box(from)), `${edge.id} Start an ${from.id}`).toBe(true);
    }
    if (to && !edge.toPort) {
      expect(onBoxBorder(last, box(to)), `${edge.id} Ende an ${to.id}`).toBe(true);
    }
    for (const node of nodes) {
      if (node.id === edge.edge.from || node.id === edge.edge.to) continue;
      for (let i = 0; i + 1 < edge.points.length; i += 1) {
        expect(
          segmentHitsBoxInterior(edge.points[i]!, edge.points[i + 1]!, box(node)),
          `${edge.id} durchquert Karte ${node.id}`,
        ).toBe(false);
      }
    }
  }

  // 6. Vollständige Labels kollidieren weder mit Karten noch untereinander;
  //    Tag-Pillen sind vollständig definiert.
  const fullLabels = layout.edges.filter(
    (edge) => edge.kind === 'edge' && edge.labelMode === 'full',
  );
  for (const edge of layout.edges) {
    if (edge.kind !== 'edge') continue;
    expect(edge.labelBox, `${edge.id} labelBox`).toBeDefined();
    expect(['full', 'tag']).toContain(edge.labelMode);
    if (edge.labelMode === 'full') {
      for (const node of nodes) {
        if (node.embeddedIn) continue;
        expect(
          overlaps(edge.labelBox!, box(node), 0.2),
          `${edge.id} Label auf Karte ${node.id}`,
        ).toBe(false);
      }
    }
  }
  for (let i = 0; i < fullLabels.length; i += 1) {
    for (let j = i + 1; j < fullLabels.length; j += 1) {
      expect(
        overlaps(fullLabels[i]!.labelBox!, fullLabels[j]!.labelBox!, 0.2),
        `${fullLabels[i]!.id}/${fullLabels[j]!.id} Labels überlappen`,
      ).toBe(false);
    }
  }

  // 7. Die Bounds umfassen Karten, Ports, Kanten, Labels und Gruppen.
  const bounds = layout.bounds;
  const withinBounds = (value: number, min: number, max: number): boolean =>
    value >= min - 0.01 && value <= max + 0.01;
  for (const node of nodes) {
    expect(withinBounds(node.x, bounds.minX, bounds.maxX), `${node.id} x in Bounds`).toBe(true);
    expect(withinBounds(node.y, bounds.minY, bounds.maxY), `${node.id} y in Bounds`).toBe(true);
    expect(
      withinBounds(node.x + node.width, bounds.minX, bounds.maxX),
      `${node.id} rechts in Bounds`,
    ).toBe(true);
    expect(
      withinBounds(node.y + node.height, bounds.minY, bounds.maxY),
      `${node.id} unten in Bounds`,
    ).toBe(true);
    for (const port of node.ports) {
      expect(withinBounds(port.x, bounds.minX, bounds.maxX), `${node.id}:${port.id} x`).toBe(true);
      expect(
        withinBounds(port.x + port.width, bounds.minX, bounds.maxX),
        `${node.id}:${port.id} rechts`,
      ).toBe(true);
      expect(withinBounds(port.y, bounds.minY, bounds.maxY), `${node.id}:${port.id} y`).toBe(true);
      expect(
        withinBounds(port.y + port.height, bounds.minY, bounds.maxY),
        `${node.id}:${port.id} unten`,
      ).toBe(true);
    }
  }
  for (const group of layout.groups ?? []) {
    expect(withinBounds(group.x, bounds.minX, bounds.maxX), `${group.id} links`).toBe(true);
    expect(withinBounds(group.y, bounds.minY, bounds.maxY), `${group.id} oben`).toBe(true);
    expect(
      withinBounds(group.x + group.width, bounds.minX, bounds.maxX),
      `${group.id} rechts`,
    ).toBe(true);
    expect(
      withinBounds(group.y + group.height, bounds.minY, bounds.maxY),
      `${group.id} unten`,
    ).toBe(true);
  }
  for (const edge of layout.edges) {
    for (const point of edge.points) {
      expect(withinBounds(point.x, bounds.minX, bounds.maxX), `${edge.id} Punkt x`).toBe(true);
      expect(withinBounds(point.y, bounds.minY, bounds.maxY), `${edge.id} Punkt y`).toBe(true);
    }
    if (edge.labelBox) {
      const b = edge.labelBox;
      expect(withinBounds(b.x, bounds.minX, bounds.maxX), `${edge.id} Label links`).toBe(true);
      expect(withinBounds(b.y, bounds.minY, bounds.maxY), `${edge.id} Label oben`).toBe(true);
      expect(withinBounds(b.x + b.width, bounds.minX, bounds.maxX), `${edge.id} Label rechts`).toBe(
        true,
      );
      expect(
        withinBounds(b.y + b.height, bounds.minY, bounds.maxY),
        `${edge.id} Label unten`,
      ).toBe(true);
    }
  }
}

function positionSignature(layout: DiagramLayout): unknown {
  return {
    nodes: [...layout.nodes]
      .map((node) => [
        node.id,
        node.x,
        node.y,
        node.width,
        node.height,
        node.region
          ? [node.region.x, node.region.y, node.region.width, node.region.height]
          : null,
        node.badgeText ?? null,
        node.embeddedIn ?? null,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ports: [...layout.ports.entries()]
      .map(([key, port]) => [key, port.x, port.y, port.width, port.height])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    edges: [...layout.edges]
      .map((edge) => [
        edge.id,
        edge.kind,
        edge.points,
        edge.labelBox ?? null,
        edge.labelMode ?? null,
        edge.label ?? null,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  };
}

function geometrySignature(layout: DiagramLayout): unknown {
  return {
    nodes: [...layout.nodes]
      .map((node) => [node.id, node.x, node.y, node.width, node.height])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    edges: [...layout.edges]
      .map((edge) => [edge.id, edge.kind, edge.points])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  };
}

function buildSyntheticProject(counts: readonly number[]): Project {
  const nodes: ProjectNode[] = [
    {
      id: 'HVP-T',
      type: 'HVP',
      system: 'ELT',
      location_id: 'EG-01',
      name: 'Hauptverteilung Test',
    },
  ];
  const edges: Edge[] = [];
  counts.forEach((count, index) => {
    const uvId = `UV-T-${index + 1}`;
    const locationId = index === 0 ? 'EG-01' : index === 1 ? 'EG-02' : 'OG-01';
    nodes.push({
      id: uvId,
      type: 'UV',
      system: 'ELT',
      location_id: locationId,
      name: `Unterverteiler Test ${index + 1}`,
      parent_id: 'HVP-T',
    });
    edges.push({
      id: `E-UV-${index + 1}`,
      from: 'HVP-T',
      to: uvId,
      system: 'ELT',
      cable_type: 'NYM-J 5x10',
      length_m: 10 + index,
    });
    for (let serial = 0; serial < count; serial += 1) {
      const leafId = `S-T-${index + 1}-${String(serial + 1).padStart(2, '0')}`;
      nodes.push({
        id: leafId,
        type: 'SOCKET',
        system: 'ELT',
        location_id: locationId,
        name: `Steckdose Test ${serial + 1}`,
        parent_id: uvId,
      });
      edges.push({
        id: `E-S-${index + 1}-${serial + 1}`,
        from: uvId,
        to: leafId,
        system: 'ELT',
        cable_type: 'NYM-J 3x1.5',
        length_m: 5,
      });
    }
  });
  return { ...project, nodes, edges };
}

describe('Flächenlayout (aspect-2d): Ziel-Seitenverhältnis', () => {
  it('klemmt das automatische Ziel auf 1,3–1,85 und nutzt 1,414 als Rückfall', () => {
    expect(resolveTargetAspect({ canvasAspect: 0.8 })).toBe(1.3);
    expect(resolveTargetAspect({ canvasAspect: 1.3 })).toBe(1.3);
    expect(resolveTargetAspect({ canvasAspect: 1.6 })).toBe(1.6);
    expect(resolveTargetAspect({ canvasAspect: 3.2 })).toBe(1.85);
    expect(resolveTargetAspect({ canvasAspect: Number.NaN })).toBe(1.414);
    expect(resolveTargetAspect({ canvasAspect: 0 })).toBe(1.414);
    expect(resolveTargetAspect({ canvasAspect: 1.1, targetAspectRatio: 1.77 })).toBe(1.77);
    expect(resolveTargetAspect({ canvasAspect: 1.1, targetAspectRatio: Number.NaN })).toBe(1.3);
  });

  it('ist die Standardschaltung von computeDiagramLayout, ELK bleibt expliziter Fallback', async () => {
    const standard = await computeDiagramLayout(project, options());
    const direct = await computeAspect2dLayout(project, options());
    const classic = await computeDiagramLayout(project, options({ layoutMode: 'elk' }));

    expect(standard.layoutMode).toBe('aspect2d');
    expect(direct.layoutMode).toBe('aspect2d');
    expect(classic.layoutMode).toBe('elk');
    expect(standard.nodes.filter((node) => node.region).length).toBeGreaterThan(0);
    expect(classic.nodes.some((node) => node.region)).toBe(false);
    expect(classic.nodes.some((node) => node.badgeText !== undefined)).toBe(false);
    expect(standard.groups).toEqual([]);
    expect(standard.containers).toEqual([]);
    assertLayoutIntegrity(standard);
  });
});

describe('Flächenlayout (aspect-2d): eigenständige Karten in ELT, GA und GMA', () => {
  it('legt ELT als Karten ohne sichtbare Verschachtelung aus und integriert nur Z-01', async () => {
    const layout = await computeDiagramLayout(project, options());
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));

    expect(layout.nodes).toHaveLength(148);
    expect(layout.edges).toHaveLength(146);
    expect(layout.ports.size).toBe(26);
    expect(layout.rings).toEqual([]);
    expect(layout.edges.every((edge) => edge.kind === 'edge')).toBe(true);

    // 25 Strukturkarten (HVP, 4 UV, 20 AD) mit unsichtbarem Bereich + Badge;
    // 122 Blattkarten (Steckdosen, Schalter, Leuchten); Z-01 ist nur integrierte Zeile.
    const regions = layout.nodes.filter((node) => node.region);
    expect(regions).toHaveLength(25);
    expect(layout.nodes.filter((node) => !node.region && !node.embeddedIn)).toHaveLength(122);
    expect(layout.nodes.filter((node) => node.embeddedIn)).toHaveLength(1);
    // Strukturkarten sind normale, gleichwertige Karten – keine Container.
    for (const node of regions) {
      expect(node.width).toBeGreaterThanOrEqual(196);
      expect(node.height).toBeGreaterThanOrEqual(60 + GROUP_BAR_HEIGHT);
    }

    const hvp = byId.get('HVP-01')!;
    expect(hvp.region).toBeDefined();
    expect(hvp.parentId).toBeNull();
    expect(hvp.embeddedIds).toEqual(['Z-01']);
    expect(hvp.childIds).toEqual(['Z-01', 'UV-EG-01', 'UV-EG-02', 'UV-OG-01', 'UV-OG-02']);
    expect(hvp.badgeText).toBe('147 Elemente');
    // Einzige Wurzel: ihr Bereich umfasst das gesamte ELT-Diagramm.
    for (const node of layout.nodes) {
      expect(contains(hvp.region!, box(node)), `${node.id} in HVP-Bereich`).toBe(true);
    }
    // Ankerkarte oben links in ihrem Bereich, Kinder rechts oder darunter.
    expect(hvp.x - hvp.region!.x).toBeLessThanOrEqual(28);
    expect(hvp.y - hvp.region!.y).toBeLessThanOrEqual(28);
    for (const childId of ['UV-EG-01', 'UV-EG-02', 'UV-OG-01', 'UV-OG-02']) {
      const child = byId.get(childId)!;
      const below = child.x >= hvp.x && child.y >= hvp.y + hvp.height;
      const beside = child.x >= hvp.x + hvp.width && child.y >= hvp.y;
      expect(below || beside, `${childId} rechts oder unter dem Anker`).toBe(true);
    }

    const uv = byId.get('UV-EG-01')!;
    expect(uv.region).toBeDefined();
    expect(uv.parentId).toBe('HVP-01');
    expect(uv.depth).toBe(1);
    expect(uv.badgeText).toBe('35 Elemente');
    expect(uv.ports).toHaveLength(5);

    const ad = byId.get('AD-EG-01')!;
    expect(ad.region).toBeDefined();
    expect(ad.parentId).toBe('UV-EG-01');
    expect(ad.badgeText).toBe('6 Elemente');
    // AD ist eine ganz normale Karte – nicht in UV eingeschachtelt.
    expect(contains(box(uv), box(ad))).toBe(false);
    expect(overlaps(box(uv), box(ad))).toBe(false);

    // Z-01: integrierte Zeile oberhalb der Struktur-Leiste, unterhalb des
    // Titelblocks, nicht als eigene Karte.
    const meter = byId.get('Z-01')!;
    expect(meter.embeddedIn).toBe('HVP-01');
    expect(meter.region).toBeUndefined();
    expect(meter.badgeText).toBeUndefined();
    expect(meter.height).toBe(26);
    expect(meter.x).toBeCloseTo(hvp.x + 10, 4);
    expect(meter.width).toBeCloseTo(hvp.width - 20, 4);
    expect(meter.y).toBeGreaterThanOrEqual(hvp.y + 60);
    expect(meter.y + meter.height).toBeLessThanOrEqual(
      hvp.y + hvp.height - GROUP_BAR_HEIGHT - 42 - PORT_BAR_HEIGHT + 0.01,
    );
    assertLayoutIntegrity(layout);
  });

  it('erzeugt bei gleichen Daten identische Positionen, auch bei permutierter Eingabe', async () => {
    const first = await computeDiagramLayout(project, options());
    const second = await computeDiagramLayout(project, options());
    expect(positionSignature(second)).toEqual(positionSignature(first));

    const permuted: Project = {
      ...project,
      nodes: [...project.nodes].reverse(),
      edges: [...project.edges].reverse(),
    };
    const third = await computeDiagramLayout(permuted, options());
    expect(positionSignature(third)).toEqual(positionSignature(first));
  });

  it('legt GA mit DDC- und Controller-Karten ohne Verschachtelung aus', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'GA' }));
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));

    expect(layout.nodes).toHaveLength(26);
    expect(layout.edges).toHaveLength(25);
    expect(layout.ports.size).toBe(0);
    expect(layout.nodes.filter((node) => node.region)).toHaveLength(9);
    expect(layout.nodes.filter((node) => !node.region)).toHaveLength(17);

    const ddc = byId.get('DDC-01')!;
    expect(ddc.region).toBeDefined();
    expect(ddc.parentId).toBeNull();
    expect(ddc.badgeText).toBe('25 Elemente');
    expect(ddc.interfaces.map((badge) => badge.edgeId)).toEqual(['K-402']);
    const controllers = layout.nodes.filter(
      (node) => node.region && node.parentId === 'DDC-01',
    );
    expect(controllers).toHaveLength(8);
    for (const controller of controllers) {
      expect(controller.badgeText).toBe('2 Elemente');
      const sensors = layout.nodes.filter((node) => node.parentId === controller.id);
      expect(sensors).toHaveLength(2);
      expect(sensors.every((sensor) => !sensor.region)).toBe(true);
      // Controller-Karte liegt im DDC-Bereich, aber außerhalb der DDC-Karte.
      expect(contains(ddc.region!, box(controller))).toBe(true);
      expect(contains(box(ddc), box(controller))).toBe(false);
      expect(overlaps(box(ddc), box(controller))).toBe(false);
    }
    const smgw = byId.get('SMGW-01')!;
    expect(smgw.parentId).toBe('DDC-01');
    expect(smgw.region).toBeUndefined();
    expect(smgw.badgeText).toBeUndefined();
    assertLayoutIntegrity(layout);
  });

  it('hält den GMA-Ring als Detektorkarten im Bereich der BMZ-Karte zusammen', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'GMA' }));
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));

    expect(layout.nodes).toHaveLength(41);
    expect(layout.edges).toHaveLength(41);
    expect(layout.rings).toHaveLength(1);
    expect(layout.nodes.filter((node) => node.region)).toHaveLength(1);

    const bmz = byId.get('BMZ-01')!;
    expect(bmz.region).toBeDefined();
    expect(bmz.badgeText).toBe('40 Elemente');
    expect(bmz.embeddedIn).toBeFalsy();

    const ring = layout.rings[0]!;
    expect(ring.id).toBe('L1');
    expect(ring.rootId).toBe('BMZ-01');
    expect(ring.nodeIds).toHaveLength(41);
    expect(ring.nodeIds[0]).toBe('BMZ-01');
    expect(ring.nodeIds[1]).toBe('DET-EG-01');
    expect(ring.nodeIds[40]).toBe('DET-OG-20');

    const detectors = layout.nodes.filter((node) => node.id !== 'BMZ-01');
    expect(detectors).toHaveLength(40);
    for (const detector of detectors) {
      expect(detector.region).toBeUndefined();
      expect(detector.ringId).toBe('L1');
      expect(detector.parentId).toBe('BMZ-01');
      expect(contains(bmz.region!, box(detector)), `${detector.id} im BMZ-Bereich`).toBe(true);
      expect(contains(box(bmz), box(detector)), `${detector.id} nicht in BMZ-Karte`).toBe(false);
      expect(overlaps(box(bmz), box(detector)), `${detector.id} überlappt BMZ`).toBe(false);
    }

    const ringEdges = layout.edges.filter((edge) => edge.ringId === 'L1');
    expect(ringEdges).toHaveLength(41);
    expect(ringEdges.map((edge) => edge.id)).toEqual(
      Array.from({ length: 41 }, (_, index) => `K-${501 + index}`),
    );
    for (const edge of ringEdges) {
      expect(edge.kind).toBe('edge');
      expect(edge.label).toBe('Ring L1');
      expect(edge.labelBox).toBeDefined();
      expect(['full', 'tag']).toContain(edge.labelMode);
      expect(edge.fromPort).toBeNull();
      expect(edge.toPort).toBeNull();
    }
    expect(ringEdges.filter((edge) => edge.labelMode === 'full').length).toBeGreaterThanOrEqual(35);
    // Öffnungs- und Schließkante setzen am Rand der BMZ-Karte an.
    const first = ringEdges[0]!;
    const last = ringEdges[40]!;
    expect(onBoxBorder(first.points[0]!, box(bmz))).toBe(true);
    expect(onBoxBorder(last.points[last.points.length - 1]!, box(bmz))).toBe(true);
    // Ringkanten sind normale `edge`-Kanten; keine Sonder-Rückleiterkennung.
    expect(layout.edges.some((edge) => (edge.kind as string) === 'ring-return')).toBe(false);
    assertLayoutIntegrity(layout);
  });
});

describe('Flächenlayout (aspect-2d): Kanten, Labels, Ports und Überlagerung', () => {
  it('beschriftet full nur kollisionsfrei und fällt sonst auf Tag-Pillen zurück', async () => {
    const layout = await computeDiagramLayout(project, options());
    const labeled = layout.edges.filter((edge) => edge.kind === 'edge');
    expect(labeled).toHaveLength(146);
    for (const edge of labeled) {
      expect(edge.labelBox, `${edge.id} labelBox`).toBeDefined();
      expect(['full', 'tag']).toContain(edge.labelMode);
    }
    const full = labeled.filter((edge) => edge.labelMode === 'full');
    const tag = labeled.filter((edge) => edge.labelMode === 'tag');
    expect(full.length).toBeGreaterThan(0);
    expect(tag.length).toBeGreaterThan(0);
    expect(full.length + tag.length).toBe(146);
    assertLayoutIntegrity(layout);

    const withoutLabels = await computeDiagramLayout(project, options({ showEdgeLabels: false }));
    expect(withoutLabels.edges.every((edge) => edge.labelBox === undefined)).toBe(true);
    // Geometrie bleibt unabhängig von der Label-Einstellung.
    expect(geometrySignature(withoutLabels)).toEqual(geometrySignature(layout));
  });

  it('docket Portkanten am Port und platziert die Portleiste unten mittig auf jeder Karte', async () => {
    const layout = await computeDiagramLayout(project, options());
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    const hvp = byId.get('HVP-01')!;
    const hvpPorts = hvp.ports;
    expect(hvpPorts).toHaveLength(6);
    expect(hvpPorts.map((port) => port.id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6']);
    const firstPort = hvpPorts[0]!;
    const lastPort = hvpPorts[hvpPorts.length - 1]!;
    // Portleiste sitzt am unteren Kartenrand (24 px Reserve, 2 px Fugen).
    expect(firstPort.y).toBeCloseTo(hvp.y + hvp.height - PORT_BAR_HEIGHT + 2, 4);
    expect(firstPort.y + firstPort.height).toBeLessThanOrEqual(hvp.y + hvp.height + 0.01);
    const leftGap = firstPort.x - hvp.x;
    const rightGap = hvp.x + hvp.width - (lastPort.x + lastPort.width);
    expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(1);

    // Auch normale Verteilerkarten (UV) tragen ihre Portleiste unten mittig.
    const uv = byId.get('UV-EG-01')!;
    expect(uv.ports).toHaveLength(5);
    for (const port of uv.ports) {
      expect(port.y).toBeGreaterThanOrEqual(uv.y + uv.height - PORT_BAR_HEIGHT);
      expect(port.y + port.height).toBeLessThanOrEqual(uv.y + uv.height + 0.01);
      expect(port.x).toBeGreaterThanOrEqual(uv.x + 8);
      expect(port.x + port.width).toBeLessThanOrEqual(uv.x + uv.width - 8 + 0.01);
    }

    const portEdge = layout.edges.find((edge) => edge.id === 'K-201')!;
    expect(portEdge.fromPort?.id).toBe('F1');
    expect(portEdge.fromPort?.nodeId).toBe('UV-EG-01');
    expect(portEdge.toPort).toBeNull();
    expect(portEdge.points[0]!.x).toBeCloseTo(
      portEdge.fromPort!.x + portEdge.fromPort!.width / 2,
      5,
    );
    expect(portEdge.points[0]!.y).toBeCloseTo(
      portEdge.fromPort!.y + portEdge.fromPort!.height,
      5,
    );

    const overlayLayout = await computeDiagramLayout(project, options({ showInterfaces: true }));
    const overlay = overlayLayout.edges.find((edge) => edge.id === 'K-401')!;
    expect(overlay.fromPort?.nodeId).toBe('HVP-01');
    expect(overlay.fromPort?.id).toBe('F6');
    expect(overlay.points[0]!.y).toBeCloseTo(
      overlay.fromPort!.y + overlay.fromPort!.height,
      5,
    );
  });

  it('unterstützt Port-Details Punkt und Ausgeblendet ohne Kantenverlust', async () => {
    const dot = await computeDiagramLayout(project, options({ portDetail: 'dot' }));
    expect(dot.ports.size).toBe(26);
    expect([...dot.ports.values()].every((port) => port.width === 12 && port.height === 12)).toBe(
      true,
    );
    expect(dot.edges).toHaveLength(146);
    assertLayoutIntegrity(dot);

    const hidden = await computeDiagramLayout(project, options({ portDetail: 'hidden' }));
    expect(hidden.ports.size).toBe(0);
    expect(hidden.edges).toHaveLength(146);
    expect(hidden.edges.every((edge) => edge.fromPort === null && edge.toPort === null)).toBe(true);
    assertLayoutIntegrity(hidden);
  });

  it('blendet das Schnittstellen-Overlay als äußere Gruppe rechts neben dem Wurzelbereich ein', async () => {
    const layout = await computeDiagramLayout(project, options({ showInterfaces: true }));
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    const hvp = byId.get('HVP-01')!;

    expect(layout.nodes).toHaveLength(150);
    expect(layout.edges).toHaveLength(148);
    expect([...layout.ghostNodeIds].sort()).toEqual(['BMZ-01', 'DDC-01']);
    const ghosts = layout.nodes.filter((node) => node.ghost);
    expect(ghosts.map((ghost) => ghost.id).sort()).toEqual(['BMZ-01', 'DDC-01']);

    expect(layout.groups).toHaveLength(1);
    const group = layout.groups![0]!;
    expect(group).toMatchObject({ id: 'interfaces', kind: 'interface', label: 'Schnittstellen' });
    expect(group.x).toBeGreaterThanOrEqual(hvp.region!.x + hvp.region!.width + 40);
    for (const ghost of ghosts) {
      expect(ghost.parentId).toBeNull();
      expect(ghost.region).toBeUndefined();
      expect(ghost.badgeText).toBeUndefined();
      expect(ghost.x).toBeGreaterThanOrEqual(group.x);
      expect(ghost.y).toBeGreaterThanOrEqual(group.y);
      expect(ghost.x + ghost.width).toBeLessThanOrEqual(group.x + group.width + 0.01);
      expect(ghost.y + ghost.height).toBeLessThanOrEqual(group.y + group.height + 0.01);
    }

    const overlays = layout.edges.filter((edge) => edge.kind === 'interface-overlay');
    expect(overlays.map((edge) => edge.id).sort()).toEqual(['K-401', 'K-402']);
    for (const edge of overlays) {
      expect(edge.fromSystem).toBe('ELT');
      expect(edge.toSystem === 'GMA' || edge.toSystem === 'GA').toBe(true);
      expect(edge.labelBox).toBeUndefined();
      expect(edge.labelMode).toBeUndefined();
      expect(edge.fromPort?.nodeId).toBe('HVP-01');
      const target = byId.get(edge.edge.to)!;
      const end = edge.points[edge.points.length - 1]!;
      expect(onBoxBorder(end, box(target)), `${edge.id} Ende am Geist`).toBe(true);
    }
    // Reguläre sichtbare Kanten bleiben unverändert.
    expect(layout.edges.filter((edge) => edge.kind === 'edge')).toHaveLength(146);
    expect(layout.edges.filter((edge) => edge.kind === 'edge' && edge.labelBox)).toHaveLength(146);
    assertLayoutIntegrity(layout);
  });

  it('zeigt das Overlay auch im GMA-Gewerk mit Geist HVP-01', async () => {
    const layout = await computeDiagramLayout(
      project,
      options({ system: 'GMA', showInterfaces: true }),
    );
    expect(layout.nodes).toHaveLength(42);
    expect(layout.edges).toHaveLength(42);
    expect([...layout.ghostNodeIds]).toEqual(['HVP-01']);
    expect(layout.groups).toHaveLength(1);
    const overlay = layout.edges.filter((edge) => edge.kind === 'interface-overlay');
    expect(overlay.map((edge) => edge.id)).toEqual(['K-401']);
    // Richtung wie im ELK-Fallback und im Overlay-Label: ELT (Geist) → GMA.
    expect(overlay[0]!.fromSystem).toBe('ELT');
    expect(overlay[0]!.toSystem).toBe('GMA');
    expect(overlay[0]!.label).toContain('Schnittstelle ELT → GMA');
    expect(overlay[0]!.fromPort).toBeNull();
    assertLayoutIntegrity(layout);
  });
});

describe('Flächenlayout (aspect-2d): Zuklappen und Filter', () => {
  it('klappt die HVP zu einer kompakten Karte mit Ports und Aufklapp-Pfeil zusammen', async () => {
    const collapsed = await computeDiagramLayout(
      project,
      options({ collapsed: new Set(['HVP-01']) }),
    );
    expect(collapsed.nodes).toHaveLength(1);
    expect(collapsed.edges).toHaveLength(0);
    expect(collapsed.ports.size).toBe(6);
    const hvp = collapsed.nodes[0]!;
    expect(hvp.collapsed).toBe(true);
    expect(hvp.collapsedHiddenCount).toBe(147);
    expect(hvp.region).toBeUndefined();
    expect(hvp.badgeText).toBeUndefined();
    expect(hvp.width).toBeGreaterThan(200);
    expect(hvp.height).toBeGreaterThan(100);
    expect(collapsed.bounds.minX).toBeGreaterThanOrEqual(0);
    expect(collapsed.bounds.minY).toBeGreaterThanOrEqual(0);
    // Ports liegen vollständig in der Karte ganz unten (24 px Portleiste).
    for (const port of hvp.ports) {
      expect(port.y + port.height).toBeLessThanOrEqual(hvp.y + hvp.height + 0.01);
      expect(port.y).toBeGreaterThanOrEqual(hvp.y + hvp.height - PORT_BAR_HEIGHT - 2);
    }
    assertLayoutIntegrity(collapsed);
  });

  it('klappt einen Unterverteiler zusammen und stellt beim Aufklappen exakt das Ausgangsbild her', async () => {
    const base = await computeDiagramLayout(project, options());
    const collapsed = await computeDiagramLayout(
      project,
      options({ collapsed: new Set(['UV-EG-01']) }),
    );
    expect(collapsed.nodes).toHaveLength(113);
    expect(collapsed.edges).toHaveLength(111);
    expect(collapsed.ports.size).toBe(26);
    const uv = collapsed.nodes.find((node) => node.id === 'UV-EG-01')!;
    expect(uv.collapsed).toBe(true);
    expect(uv.region).toBeUndefined();
    expect(uv.badgeText).toBeUndefined();
    expect(uv.collapsedHiddenCount).toBe(35);
    expect(collapsed.visibleNodeIds.has('S-EG-01')).toBe(false);
    assertLayoutIntegrity(collapsed);

    const expanded = await computeDiagramLayout(
      project,
      options({ collapsed: new Set<string>() }),
    );
    expect(positionSignature(expanded)).toEqual(positionSignature(base));
  });

  it('klappt eine Abzweigdose zur kompakten Karte zusammen, ohne Karten zu verschachteln', async () => {
    const collapsed = await computeDiagramLayout(
      project,
      options({ collapsed: new Set(['AD-EG-01']) }),
    );
    expect(collapsed.nodes).toHaveLength(142);
    expect(collapsed.edges).toHaveLength(140);
    const ad = collapsed.nodes.find((node) => node.id === 'AD-EG-01')!;
    expect(ad.collapsed).toBe(true);
    expect(ad.region).toBeUndefined();
    expect(ad.badgeText).toBeUndefined();
    expect(ad.collapsedHiddenCount).toBe(6);
    expect(ad.height).toBe(72);
    const uv = collapsed.nodes.find((node) => node.id === 'UV-EG-01')!;
    expect(uv.region).toBeDefined();
    expect(uv.badgeText).toBe('29 Elemente');
    assertLayoutIntegrity(collapsed);
  });

  it('blendet gefilterte Typen samt Kanten aus und hält die Integrität', async () => {
    const withoutSockets = {
      ...createDefaultFilters(project),
      types: { ...createDefaultFilters(project).types, SOCKET: false },
    };
    const layout = await computeDiagramLayout(project, options({ filters: withoutSockets }));
    expect(layout.nodes.some((node) => node.node.type === 'SOCKET')).toBe(false);
    expect(layout.nodes).toHaveLength(106);
    expect(layout.edges).toHaveLength(104);
    expect(layout.edges.every((edge) => edge.kind === 'edge')).toBe(true);
    expect(layout.edges.some((edge) => edge.id === 'K-202')).toBe(false);
    const hvp = layout.nodes.find((node) => node.id === 'HVP-01')!;
    expect(hvp.region).toBeDefined();
    expect(hvp.badgeText).toBe('105 Elemente');
    expect(hvp.embeddedIds).toEqual(['Z-01']);
    assertLayoutIntegrity(layout);

    // Ohne sichtbare UVs rücken deren AD-Kinder direkt unter die HVP; Z-01
    // bleibt als integrierte Zeile in der HVP-Karte erhalten.
    const withoutUvs = {
      ...createDefaultFilters(project),
      types: { ...createDefaultFilters(project).types, UV: false },
    };
    const flat = await computeDiagramLayout(project, options({ filters: withoutUvs }));
    expect(flat.nodes.some((node) => node.node.type === 'UV')).toBe(false);
    expect(flat.nodes).toHaveLength(144);
    expect(flat.edges).toHaveLength(122);
    const flatHvp = flat.nodes.find((node) => node.id === 'HVP-01')!;
    const ad = flat.nodes.find((node) => node.id === 'AD-EG-01')!;
    expect(flatHvp.region).toBeDefined();
    expect(flatHvp.badgeText).toBe('143 Elemente');
    expect(flatHvp.embeddedIds).toEqual(['Z-01']);
    expect(ad.parentId).toBe('HVP-01');
    expect(ad.region).toBeDefined();
    expect(overlaps(box(flatHvp), box(ad))).toBe(false);
    const angle = flat.nodes.find((node) => node.id === 'Z-01')!;
    expect(angle.embeddedIn).toBe('HVP-01');
    expect(angle.y + angle.height).toBeLessThanOrEqual(flatHvp.y + flatHvp.height);
    expect(flatHvp.interfaces.map((badge) => badge.edgeId).sort()).toEqual(['K-401', 'K-402']);
    assertLayoutIntegrity(flat);

    // Ohne sichtbare Knoten liefert das Layout ein leeres, gültiges Ergebnis.
    const noNodes = {
      ...createDefaultFilters(project),
      types: Object.fromEntries(
        Object.keys(createDefaultFilters(project).types).map((type) => [type, false]),
      ) as Record<keyof ReturnType<typeof createDefaultFilters>['types'], boolean>,
    };
    const empty = await computeDiagramLayout(project, options({ filters: noNodes }));
    expect(empty.nodes).toEqual([]);
    expect(empty.edges).toEqual([]);
    expect(empty.bounds.width).toBe(0);
    expect(empty.layoutMode).toBe('aspect2d');
  });
});

describe('Flächenlayout (aspect-2d): Abnahme 1 HVP + 3 UVs mit 15–30 Endelementen', () => {
  it('rendert vollständig ohne Überlappungen und hält das Gesamt-Seitenverhältnis zwischen 1,1 und 2,0', async () => {
    for (const counts of [
      [15, 15, 15],
      [20, 20, 20],
      [24, 24, 24],
      [30, 30, 30],
      [15, 22, 30],
    ]) {
      const synthetic = buildSyntheticProject(counts);
      const totalLeaves = counts.reduce((sum, value) => sum + value, 0);
      for (const targetAspectRatio of [undefined, 1.77, 1.3, 1.85]) {
        const layout = await computeDiagramLayout(
          synthetic,
          options({
            filters: createDefaultFilters(synthetic),
            targetAspectRatio,
          }),
        );
        expect(layout.nodes).toHaveLength(1 + 3 + totalLeaves);
        expect(layout.edges).toHaveLength(3 + totalLeaves);
        expect(layout.nodes.filter((node) => node.region)).toHaveLength(4);
        expect(layout.ports.size).toBe(0);
        const aspect = layout.bounds.width / layout.bounds.height;
        expect(
          aspect,
          `Ziel ${String(targetAspectRatio)} / ${counts.join('/')}`,
        ).toBeGreaterThanOrEqual(1.1);
        expect(
          aspect,
          `Ziel ${String(targetAspectRatio)} / ${counts.join('/')}`,
        ).toBeLessThanOrEqual(2.0);
        assertLayoutIntegrity(layout);
      }
    }
  });

  it('erreicht mit automatischem Ziel aus der Zeichenfläche ebenfalls das Akzeptanzband', async () => {
    const synthetic = buildSyntheticProject([16, 18, 20]);
    for (const canvasAspect of [1.0, 1.6, 2.4]) {
      const layout = await computeDiagramLayout(
        synthetic,
        options({ filters: createDefaultFilters(synthetic), canvasAspect }),
      );
      const aspect = layout.bounds.width / layout.bounds.height;
      expect(aspect).toBeGreaterThanOrEqual(1.1);
      expect(aspect).toBeLessThanOrEqual(2.0);
      assertLayoutIntegrity(layout);
    }
  });
});
