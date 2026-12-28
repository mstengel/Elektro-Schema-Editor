import { describe, expect, it } from 'vitest';
import projectJson from '../src/data/examples/project.json';
import type { Edge, Project, ProjectNode } from '../src/domain/types';
import {
  computeDiagramLayout,
  createDefaultFilters,
  interfaceBadgeText,
  layoutFitScore,
  measureNodeCard,
  resolveDirection,
  type DiagramLayout,
  type DiagramLayoutOptions,
} from '../src/render/layout';
import { minimalProject } from './helpers';

const project = projectJson as unknown as Project;

function options(overrides: Partial<DiagramLayoutOptions> = {}): DiagramLayoutOptions {
  return {
    viewMode: 'technik',
    system: 'ELT',
    filters: createDefaultFilters(project),
    collapsed: new Set<string>(),
    portDetail: 'full',
    layoutMode: 'elk',
    direction: 'DOWN',
    showInterfaces: false,
    showCables: false,
    showEdgeLabels: true,
    canvasAspect: 1.6,
    ...overrides,
  };
}

function nodeIds(layout: DiagramLayout): string[] {
  return layout.nodes
    .filter((node) => !node.ghost)
    .map((node) => node.id)
    .sort();
}

describe('Technik-Layout: getrennte Gewerke', () => {
  it('legt das ELT-Gewerk flach und vollständig aus (ohne andere Gewerke)', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT' }));
    const expectedNodeIds = project.nodes
      .filter((node) => node.system === 'ELT')
      .map((node) => node.id)
      .sort();
    expect(expectedNodeIds).toHaveLength(148);
    expect(nodeIds(layout)).toEqual(expectedNodeIds);
    const expectedEdgeIds = project.edges
      .filter((edge) => edge.system === 'ELT' && edge.role !== 'supply')
      .map((edge) => edge.id)
      .sort();
    expect(expectedEdgeIds).toHaveLength(146);
    expect(layout.edges).toHaveLength(146);
    expect(layout.edges.map((edge) => edge.id).sort()).toEqual(expectedEdgeIds);
    expect(layout.edges.every((edge) => edge.kind === 'edge')).toBe(true);
    expect(layout.ports.size).toBe(26);
    expect(layout.rings).toHaveLength(0);
    expect(layout.containers).toHaveLength(0);
    expect(layout.ghostNodeIds.size).toBe(0);
    expect(layout.totalNodes).toBe(215);
    expect(layout.totalEdges).toBe(214);
    expect(layout.hiddenNodeCount).toBe(67);
    expect(layout.hiddenEdgeCount).toBe(68);
    for (const node of layout.nodes) {
      expect(node.width).toBeGreaterThan(0);
      expect(node.height).toBeGreaterThan(0);
      expect(node.ghost).toBe(false);
      expect(node.roomId).not.toBeNull();
      expect(node.roomLabel.length).toBeGreaterThan(0);
    }
    for (const edge of layout.edges) {
      expect(edge.points.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('trägt Raumkennungen aus den spaces als Untertitel (nicht als Gebäude-Container)', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT' }));
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    expect(byId.get('HVP-01')).toMatchObject({ roomId: 'EG-01', roomLabel: 'EG.01', roomName: 'Technikraum EG' });
    expect(byId.get('S-EG-03')).toMatchObject({ roomId: 'EG-03', roomLabel: 'EG.03', roomName: 'Büro EG 01' });
    expect(byId.get('S-OG-03-1')).toMatchObject({ roomId: 'OG-03', roomLabel: 'OG.03', roomName: 'Büro OG' });
    // Technische Tiefe innerhalb des Gewerks: HVP 0, Z-01/UVs 1, Abgänge 2,
    // Geräte (Steckdosen, Schalter) 3, Leuchten 4.
    expect(byId.get('HVP-01')!.depth).toBe(0);
    expect(byId.get('Z-01')!.depth).toBe(1);
    expect(byId.get('UV-EG-01')!.depth).toBe(1);
    expect(byId.get('AD-EG-01')!.depth).toBe(2);
    expect(byId.get('S-EG-01')!.depth).toBe(3);
    expect(byId.get('L-EG-01')!.depth).toBe(4);
    const depthCounts = new Map<number, number>();
    for (const node of layout.nodes) depthCounts.set(node.depth, (depthCounts.get(node.depth) ?? 0) + 1);
    expect(Object.fromEntries([...depthCounts].sort(([a], [b]) => a - b))).toEqual({
      0: 1,
      1: 5,
      2: 20,
      3: 82,
      4: 40,
    });
  });

  it('integriert kantenlose Kindknoten (Z-01) in der HVP-Karte statt sie frei schweben zu lassen', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT' }));
    const hvp = layout.nodes.find((node) => node.id === 'HVP-01')!;
    const meter = layout.nodes.find((node) => node.id === 'Z-01')!;
    expect(hvp.embeddedIds).toEqual(['Z-01']);
    expect(hvp.embeddedIn ?? null).toBeNull();
    expect(meter.embeddedIn).toBe('HVP-01');
    expect(hvp.childIds).toEqual(['Z-01', 'UV-EG-01', 'UV-EG-02', 'UV-OG-01', 'UV-OG-02']);
    // Z-01 liegt vollständig innerhalb der HVP-Karte und hat keine eigenen ELK-Kindeinträge.
    expect(meter.x).toBeGreaterThanOrEqual(hvp.x);
    expect(meter.y).toBeGreaterThanOrEqual(hvp.y);
    expect(meter.x + meter.width).toBeLessThanOrEqual(hvp.x + hvp.width + 0.01);
    expect(meter.y + meter.height).toBeLessThanOrEqual(hvp.y + hvp.height + 0.01);
    // Die integrierte Zeile reserviert Platz: die HVP-Karte ist höher als ohne Einbettung.
    expect(hvp.height).toBeGreaterThan(120);
    // Kein unbeabsichtigtes Einbetten anderer Geräte.
    expect(layout.nodes.filter((node) => node.embeddedIn).map((node) => node.id)).toEqual(['Z-01']);
  });

  it('blendet die integrierte Z-01-Zeile beim Zuklappen der HVP mit aus', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT', collapsed: new Set(['HVP-01']) }));
    expect(nodeIds(layout)).toEqual(['HVP-01']);
    const hvp = layout.nodes.find((node) => node.id === 'HVP-01')!;
    expect(hvp.collapsed).toBe(true);
    expect(hvp.embeddedIds).toEqual([]);
    expect(layout.visibleNodeIds.has('Z-01')).toBe(false);
    expect(layout.ports.size).toBe(6);
  });

  it('zeigt Schnittstellen-Badges am sichtbaren Gerät und blendet Fremdgewerke aus', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT' }));
    const hvp = layout.nodes.find((node) => node.id === 'HVP-01')!;
    expect(hvp.interfaces.map((badge) => `${badge.direction}:${badge.otherNodeSystem}:${badge.otherNodeId}:${badge.edgeId}:${badge.role}`)).toEqual([
      'out:GMA:BMZ-01:K-401:supply',
      'out:GA:DDC-01:K-402:supply',
    ]);
    expect(interfaceBadgeText(hvp.interfaces[0]!)).toBe('→ GMA · BMZ-01');
    expect(interfaceBadgeText({ direction: 'in', otherNodeSystem: 'ELT', otherNodeId: 'HVP-01' })).toBe('← ELT · HVP-01');
    for (const node of layout.nodes) {
      if (node.id !== 'HVP-01') expect(node.interfaces).toEqual([]);
    }
  });

  it('blendet im Schnittstellen-Overlay Geisterkarten und gestrichelte Kanten ein', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT', showInterfaces: true }));
    expect(layout.ghostNodeIds).toEqual(new Set(['BMZ-01', 'DDC-01']));
    expect(layout.nodes.filter((node) => node.ghost).map((node) => node.id).sort()).toEqual(['BMZ-01', 'DDC-01']);
    expect(layout.visibleNodeIds.size).toBe(148);
    expect(layout.nodes).toHaveLength(150);
    const overlay = layout.edges.filter((edge) => edge.kind === 'interface-overlay');
    expect(overlay.map((edge) => edge.id).sort()).toEqual(['K-401', 'K-402']);
    expect(overlay.find((edge) => edge.id === 'K-401')!.label).toContain('Schnittstelle ELT → GMA');
    expect(overlay.find((edge) => edge.id === 'K-402')!.label).toContain('Schnittstelle ELT → GA');
    expect(layout.edges).toHaveLength(148);
    // Geisterkarten haben keine Ports und keine Badges.
    for (const ghost of layout.nodes.filter((node) => node.ghost)) {
      expect(ghost.ports).toEqual([]);
      expect(ghost.interfaces).toEqual([]);
    }
  });

  it('legt das GMA-Gewerk mit geschlossenem Ring als Ringkette (Schleife) aus', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'GMA' }));
    const expectedIds = [
      'BMZ-01',
      ...Array.from({ length: 20 }, (_, index) => `DET-EG-${String(index + 1).padStart(2, '0')}`),
      ...Array.from({ length: 20 }, (_, index) => `DET-OG-${String(index + 1).padStart(2, '0')}`),
    ];
    expect(nodeIds(layout)).toEqual([...expectedIds].sort());
    expect(layout.rings).toHaveLength(1);
    const ring = layout.rings[0]!;
    expect(ring.id).toBe('L1');
    expect(ring.rootId).toBe('BMZ-01');
    expect(ring.nodeIds).toEqual(expectedIds);
    expect(new Set(ring.nodeIds).size).toBe(41);

    // Alle Ringketten-Kanten sind fachlich gleichwertige Kanten (kind: 'edge');
    // die Traversierungsreihenfolge zeichnet keine einzelne Kante aus.
    const ringEdges = layout.edges.filter((edge) => edge.ringId === 'L1');
    expect(ringEdges).toHaveLength(41);
    expect(ringEdges.map((edge) => edge.id)).toEqual(
      Array.from({ length: 41 }, (_, index) => `K-${501 + index}`),
    );
    expect(layout.edges).toHaveLength(41);
    expect(ringEdges.every((edge) => edge.kind === 'edge')).toBe(true);
    expect(ringEdges[40]).toMatchObject({ id: 'K-541', kind: 'edge' });
    expect(ringEdges.every((edge) => edge.label === 'Ring L1')).toBe(true);
    expect('returnEdgeId' in ring).toBe(false);
    expect(layout.edges.every((edge) => edge.points.length >= 2)).toBe(true);

    // Der Anker (BMZ) bleibt normale ELK-Karte; die übrigen Geräte bilden die
    // umbrochene Kette innerhalb der Modul-Box.
    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    for (const id of ring.nodeIds) {
      const node = byId.get(id)!;
      expect(node.ringId).toBe('L1');
      if (id === 'BMZ-01') {
        expect(node.parentId).toBeNull();
        expect(node.depth).toBe(0);
      } else {
        expect(node.parentId).toBe('BMZ-01');
        expect(node.depth).toBe(1);
      }
    }
    const left = ring.cx - ring.width / 2;
    const top = ring.cy - ring.height / 2;
    const right = ring.cx + ring.width / 2;
    const bottom = ring.cy + ring.height / 2;
    for (const node of layout.nodes) {
      if (node.id === 'BMZ-01') {
        // Die Zentrale steht außerhalb der Ketten-Box und wird über eine
        // Dummy-Kante im ELK-Graphen neben ihr platziert.
        const inside =
          node.x >= left - 0.5 && node.x + node.width <= right + 0.5 && node.y >= top - 0.5 && node.y + node.height <= bottom + 0.5;
        expect(inside).toBe(false);
        continue;
      }
      expect(node.x).toBeGreaterThanOrEqual(left - 0.5);
      expect(node.x + node.width).toBeLessThanOrEqual(right + 0.5);
      expect(node.y).toBeGreaterThanOrEqual(top - 0.5);
      expect(node.y + node.height).toBeLessThanOrEqual(bottom + 0.5);
    }

    // Kette: Kanten verbinden aufeinanderfolgende Geräte (Serpentine); die
    // schließende Kante startet am letzten Gerät und endet am Anker.
    const pointOnBorder = (
      point: { x: number; y: number },
      node: { x: number; y: number; width: number; height: number },
    ) => {
      const withinX = point.x >= node.x - 0.5 && point.x <= node.x + node.width + 0.5;
      const withinY = point.y >= node.y - 0.5 && point.y <= node.y + node.height + 0.5;
      const onVerticalEdge = (Math.abs(point.x - node.x) <= 0.5 || Math.abs(point.x - (node.x + node.width)) <= 0.5) && withinY;
      const onHorizontalEdge = (Math.abs(point.y - node.y) <= 0.5 || Math.abs(point.y - (node.y + node.height)) <= 0.5) && withinX;
      return onVerticalEdge || onHorizontalEdge;
    };
    for (let index = 0; index < ringEdges.length; index += 1) {
      const edge = ringEdges[index]!;
      expect(edge.points.length).toBeGreaterThanOrEqual(2);
      expect(edge.fromPort).toBeNull();
      expect(edge.toPort).toBeNull();
      const fromNode = byId.get(ring.nodeIds[index]!)!;
      const toNode = byId.get(ring.nodeIds[(index + 1) % ring.nodeIds.length]!)!;
      const start = edge.points[0]!;
      const end = edge.points[edge.points.length - 1]!;
      expect(pointOnBorder(start, fromNode)).toBe(true);
      expect(pointOnBorder(end, toNode)).toBe(true);
    }
    // Serpentine mit vier Spalten: erste Zeile läuft nach rechts, die zweite
    // nach links, danach beginnt die nächste Zeile wieder links.
    const first = byId.get('DET-EG-01')!;
    const second = byId.get('DET-EG-02')!;
    const fourth = byId.get('DET-EG-04')!;
    const fifth = byId.get('DET-EG-05')!;
    const sixth = byId.get('DET-EG-06')!;
    expect(second.x).toBeGreaterThan(first.x);
    expect(Math.abs(second.y - first.y)).toBeLessThan(1);
    expect(fourth.x).toBeGreaterThan(second.x);
    expect(fifth.y).toBeGreaterThan(fourth.y);
    expect(Math.abs(fifth.x - fourth.x)).toBeLessThan(1);
    expect(sixth.x).toBeLessThan(fifth.x);
    expect(Math.abs(sixth.y - fifth.y)).toBeLessThan(1);

    // Der Ring mit 40 Meldern bleibt ein kompaktes Rastermodul (4 Spalten).
    expect(ring.width / ring.height).toBeGreaterThan(0.8);
    expect(ring.width / ring.height).toBeLessThan(2.4);

    // BMZ zeigt Schnittstelle zur ELT-Versorgung.
    const bmzLayout = byId.get('BMZ-01')!;
    expect(bmzLayout.interfaces).toHaveLength(1);
    expect(bmzLayout.interfaces[0]).toMatchObject({
      direction: 'in',
      otherNodeId: 'HVP-01',
      otherNodeSystem: 'ELT',
      edgeId: 'K-401',
      role: 'supply',
    });
    expect(interfaceBadgeText(bmzLayout.interfaces[0]!)).toBe('← ELT · HVP-01');
  });

  it('blendet im GMA-Overlay die versorgende HVP-01 als Geisterkarte ein, ohne den Ring aufzulösen', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'GMA', showInterfaces: true }));
    expect(layout.ghostNodeIds).toEqual(new Set(['HVP-01']));
    const ghost = layout.nodes.find((node) => node.id === 'HVP-01')!;
    expect(ghost.ghost).toBe(true);
    expect(ghost.node.system).toBe('ELT');
    expect(layout.rings).toHaveLength(1);
    expect(layout.edges.filter((edge) => edge.kind === 'interface-overlay').map((edge) => edge.id)).toEqual(['K-401']);
    expect(layout.edges.filter((edge) => edge.ringId === 'L1' && edge.kind === 'edge')).toHaveLength(41);
    expect(layout.edges).toHaveLength(42);
  });

  it('legt das GA-Gewerk als eigenen Baum mit Schnittstelle zur ELT-Versorgung aus', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'GA' }));
    const expectedNodeIds = project.nodes
      .filter((node) => node.system === 'GA')
      .map((node) => node.id)
      .sort();
    expect(expectedNodeIds).toHaveLength(26);
    expect(nodeIds(layout)).toEqual(expectedNodeIds);
    expect(layout.edges).toHaveLength(25);
    expect(layout.edges.map((edge) => edge.id).sort()).toEqual(
      Array.from({ length: 25 }, (_, index) => `K-${601 + index}`),
    );
    expect(layout.edges.every((edge) => edge.kind === 'edge')).toBe(true);
    expect(layout.rings).toHaveLength(0);
    const ddc = layout.nodes.find((node) => node.id === 'DDC-01')!;
    expect(ddc.interfaces).toHaveLength(1);
    expect(ddc.interfaces[0]).toMatchObject({ direction: 'in', otherNodeId: 'HVP-01', otherNodeSystem: 'ELT' });
  });

  it('liefert für das leere Gewerk BRAND ein leeres Layout', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'BRAND' }));
    expect(layout.nodes).toEqual([]);
    expect(layout.edges).toEqual([]);
    expect(layout.bounds).toMatchObject({ width: 0, height: 0 });
    expect(layout.hiddenNodeCount).toBe(215);
  });

  it('blendet Schnittstellenkanten nicht als normale Kanten dupliziert ein', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT', showInterfaces: false }));
    expect(layout.edges.some((edge) => edge.id === 'K-401' || edge.id === 'K-402')).toBe(false);
    expect(layout.visibleEdgeIds.has('K-401')).toBe(false);
  });
});

describe('Technik-Layout: Filter, Zuklappen, Ports, Richtung', () => {
  it('filtert Elementtypen und behält nur Kanten zwischen sichtbaren Geräten', async () => {
    const filters = createDefaultFilters(project);
    filters.types.SOCKET = false;
    const layout = await computeDiagramLayout(project, options({ system: 'ELT', filters }));
    const expectedNodeIds = project.nodes
      .filter((node) => node.system === 'ELT' && node.type !== 'SOCKET')
      .map((node) => node.id)
      .sort();
    expect(expectedNodeIds).toHaveLength(106);
    expect(nodeIds(layout)).toEqual(expectedNodeIds);
    const socketIds = new Set(
      project.nodes.filter((node) => node.type === 'SOCKET').map((node) => node.id),
    );
    const expectedEdgeIds = project.edges
      .filter(
        (edge) =>
          edge.system === 'ELT' &&
          edge.role !== 'supply' &&
          !socketIds.has(edge.from) &&
          !socketIds.has(edge.to),
      )
      .map((edge) => edge.id)
      .sort();
    expect(expectedEdgeIds).toHaveLength(104);
    expect(layout.edges.map((edge) => edge.id).sort()).toEqual(expectedEdgeIds);
    // Schalter und Leuchten bleiben ohne Steckdosen sichtbar.
    expect(nodeIds(layout)).toContain('SW-EG-01');
    expect(nodeIds(layout)).toContain('L-EG-01');
  });

  it('klappt einen Verteiler zu: sichtbare Nachfahren und deren Kanten verschwinden', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT', collapsed: new Set(['HVP-01']) }));
    expect(nodeIds(layout)).toEqual(['HVP-01']);
    expect(layout.edges).toHaveLength(0);
    expect(layout.ports.size).toBe(6);
    const hvp = layout.nodes.find((node) => node.id === 'HVP-01')!;
    expect(hvp.collapsed).toBe(true);
    expect(hvp.collapsedHiddenCount).toBe(147);
    expect(hvp.childIds).toEqual([]);
    expect(layout.collapsedHiddenCount).toBe(147);
    expect(layout.visibleNodeIds).toEqual(new Set(['HVP-01']));
    // Schnittstellen-Badges bleiben auch am zugeklappten Knoten sichtbar.
    expect(hvp.interfaces).toHaveLength(2);
  });

  it('zählt beim Zuklappen nur sichtbare Nachfahren (Typfilter wirkt zuerst)', async () => {
    const filters = createDefaultFilters(project);
    filters.types.SOCKET = false;
    const layout = await computeDiagramLayout(
      project,
      options({ system: 'ELT', filters, collapsed: new Set(['HVP-01']) }),
    );
    const hvp = layout.nodes.find((node) => node.id === 'HVP-01')!;
    // Z-01, 4 UVs, 20 ADs, 40 Schalter und 40 Leuchten (die 42 Steckdosen sind
    // per Typfilter ausgeblendet).
    expect(hvp.collapsedHiddenCount).toBe(105);
  });

  it('zuklappen der UV blendet nur deren Abgänge aus, nicht den Rest des Gewerks', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT', collapsed: new Set(['UV-EG-01']) }));
    expect(nodeIds(layout)).not.toContain('S-EG-01');
    expect(nodeIds(layout)).not.toContain('SW-EG-01');
    expect(nodeIds(layout)).toContain('S-OG-01');
    expect(nodeIds(layout)).toContain('UV-OG-01');
    expect(layout.edges.map((edge) => edge.id)).not.toContain('K-201');
    const uv = layout.nodes.find((node) => node.id === 'UV-EG-01')!;
    // 5 Abzweigdosen mit je 6 Geräten (2 Steckdosen, 2 Schalter, 2 Leuchten).
    expect(uv.collapsedHiddenCount).toBe(35);
    expect(layout.ports.size).toBe(26);
  });

  it('behält Ports bei „dot“ und blendet sie bei „hidden“ aus', async () => {
    const dot = await computeDiagramLayout(project, options({ portDetail: 'dot' }));
    expect(dot.ports.size).toBe(26);
    for (const port of dot.ports.values()) {
      expect(port.width).toBe(12);
      expect(port.height).toBe(12);
    }
    const hidden = await computeDiagramLayout(project, options({ portDetail: 'hidden' }));
    expect(hidden.ports.size).toBe(0);
    expect(hidden.edges).toHaveLength(146);
    expect(hidden.edges.every((edge) => edge.fromPort === null && edge.toPort === null)).toBe(true);
  });

  it('dockt Kanten an den Ports an (Punkte liegen am Port-Rand)', async () => {
    const layout = await computeDiagramLayout(project, options({ system: 'ELT' }));
    const checked: string[] = [];
    for (const edge of layout.edges) {
      const first = edge.points[0]!;
      const last = edge.points[edge.points.length - 1]!;
      if (edge.fromPort) {
        const p = edge.fromPort;
        const dx = Math.max(p.x - first.x, 0, first.x - (p.x + p.width));
        const dy = Math.max(p.y - first.y, 0, first.y - (p.y + p.height));
        expect(Math.min(dx, dy), `${edge.id} startet nicht am Port ${p.key}`).toBeLessThan(0.75);
        checked.push(`from:${edge.id}`);
      }
      if (edge.toPort) {
        const p = edge.toPort;
        const dx = Math.max(p.x - last.x, 0, last.x - (p.x + p.width));
        const dy = Math.max(p.y - last.y, 0, last.y - (p.y + p.height));
        expect(Math.min(dx, dy), `${edge.id} endet nicht am Port ${p.key}`).toBeLessThan(0.75);
        checked.push(`to:${edge.id}`);
      }
    }
    expect(checked.length).toBeGreaterThanOrEqual(10);
  });

  it('hält die Ports zugeklappter Verteiler auf der Karte (Breite wächst mit der Portreihe)', async () => {
    const collapsed = await computeDiagramLayout(project, options({ system: 'ELT', collapsed: new Set(['UV-EG-01']) }));
    const collapsedUv = collapsed.nodes.find((node) => node.id === 'UV-EG-01')!;
    expect(collapsedUv.collapsed).toBe(true);
    expect(collapsedUv.width).toBeGreaterThanOrEqual(310);
    for (const port of collapsedUv.ports) {
      expect(port.x).toBeGreaterThanOrEqual(collapsedUv.x - 0.01);
      expect(port.x + port.width).toBeLessThanOrEqual(collapsedUv.x + collapsedUv.width + 0.01);
    }
  });

  it('erweitert die Kartenhöhe um die Badge-Zeile der Schnittstellen', () => {
    const node = project.nodes.find((candidate) => candidate.id === 'HVP-01')!;
    const location = project.spaces.find((space) => space.id === node.location_id);
    const base = measureNodeCard({
      node,
      location,
      portDetail: 'full',
      direction: 'DOWN',
      collapsed: false,
      interfaces: [],
    });
    const withBadges = measureNodeCard({
      node,
      location,
      portDetail: 'full',
      direction: 'DOWN',
      collapsed: false,
      interfaces: [
        {
          edgeId: 'K-401',
          edge: project.edges[0]!,
          direction: 'out',
          otherNodeId: 'BMZ-01',
          otherNodeSystem: 'GMA',
          otherNodeName: 'Brandmeldezentrale',
          role: 'supply',
        },
        {
          edgeId: 'K-402',
          edge: project.edges[1]!,
          direction: 'out',
          otherNodeId: 'DDC-01',
          otherNodeSystem: 'GA',
          otherNodeName: 'DDC',
          role: 'supply',
        },
      ],
    });
    expect(withBadges.height).toBe(base.height + (2 * 18 + 6));
    expect(withBadges.width).toBeGreaterThanOrEqual(base.width);
  });

  it('wählt bei Layout-Richtung „auto“ die besser in die Zeichenfläche passende Richtung', async () => {
    expect(resolveDirection({ direction: 'DOWN', canvasAspect: 0.6 })).toBe('DOWN');
    expect(resolveDirection({ direction: 'auto', canvasAspect: 0.6 })).toBe('RIGHT');
    expect(resolveDirection({ direction: 'auto', canvasAspect: 1.7 })).toBe('DOWN');

    const down = await computeDiagramLayout(project, options({ system: 'ELT', direction: 'DOWN' }));
    const right = await computeDiagramLayout(project, options({ system: 'ELT', direction: 'RIGHT' }));
    // ELT: breite Portreihen machen das horizontale Layout in jeder Fläche kompakter.
    for (const aspect of [0.6, 1.0, 1.7, 2.4]) {
      const auto = await computeDiagramLayout(project, options({ system: 'ELT', direction: 'auto', canvasAspect: aspect }));
      const expected = layoutFitScore(right.bounds, aspect) > layoutFitScore(down.bounds, aspect) * 1.02 ? right : down;
      expect(auto.bounds.width).toBeCloseTo(expected.bounds.width, 3);
      expect(auto.bounds.height).toBeCloseTo(expected.bounds.height, 3);
      const score = layoutFitScore(auto.bounds, aspect);
      expect(score).toBeGreaterThanOrEqual(Math.min(layoutFitScore(down.bounds, aspect), layoutFitScore(right.bounds, aspect)) - 1e-9);
    }
    // Ringketten bilden ihr Raster passend zur Zeichenfläche und bleiben in
    // beiden Richtungen als ein Ringmodul erhalten.
    const ringAuto = await computeDiagramLayout(project, options({ system: 'GMA', direction: 'auto', canvasAspect: 1.2 }));
    expect(ringAuto.rings).toHaveLength(1);
    expect(ringAuto.rings[0]!.width).toBeGreaterThan(ringAuto.rings[0]!.height);
    expect(ringAuto.bounds.width).toBeGreaterThan(ringAuto.bounds.height);
  });

  it('fällt bei nicht geschlossenen oder verzweigten Ringen auf ELK-Routing mit Ringkennzeichnung zurück', async () => {
    const base = minimalProject();
    // Drei Ringknoten unter A mit Ringkanten A–R1, R1–R2, R2–A; eine Kante verliert ring_id.
    base.spaces[0] = { id: 'BLDG', kind: 'building', name: 'Testgebäude' };
    const extraNodes: ProjectNode[] = [
      { id: 'R1', parent_id: 'A', type: 'DETECTOR', system: 'ELT', location_id: 'R1', tag: '=ELT+EG-0.01-R1' },
      { id: 'R2', parent_id: 'A', type: 'DETECTOR', system: 'ELT', location_id: 'R1', tag: '=ELT+EG-0.01-R2' },
    ];
    const broken: Project = {
      ...base,
      nodes: [...base.nodes, ...extraNodes],
      edges: [
        ...base.edges,
        { id: 'E2', from: 'A', to: 'R1', system: 'ELT', role: 'data', ring_id: 'L1', cable_type: 'J-Y(St)Y', length_m: 5 },
        { id: 'E3', from: 'R1', to: 'R2', system: 'ELT', role: 'data', ring_id: 'L1', cable_type: 'J-Y(St)Y', length_m: 5 },
        { id: 'E4', from: 'R2', to: 'A', system: 'ELT', role: 'data', cable_type: 'J-Y(St)Y', length_m: 5 },
      ],
    };
    const layout = await computeDiagramLayout(broken, {
      ...options(),
      filters: createDefaultFilters(broken),
    });
    expect(layout.rings).toHaveLength(0);
    expect(layout.nodes.every((node) => node.ringId === undefined)).toBe(true);
    expect(layout.edges).toHaveLength(4);
    const e2 = layout.edges.find((edge) => edge.id === 'E2')!;
    const e3 = layout.edges.find((edge) => edge.id === 'E3')!;
    expect(e2.ringId).toBe('L1');
    expect(e2.kind).toBe('edge');
    expect(e3.points.length).toBeGreaterThanOrEqual(2);
  });

  it('rendert einen Ring mit nach außen verbundenem Ringgerät als regulären ELK-Graphen', async () => {
    const base = minimalProject();
    const extraNodes: ProjectNode[] = [
      { id: 'R1', parent_id: 'A', type: 'DETECTOR', system: 'ELT', location_id: 'R1', tag: '=ELT+EG-0.01-R1' },
      { id: 'R2', parent_id: 'A', type: 'DETECTOR', system: 'ELT', location_id: 'R1', tag: '=ELT+EG-0.01-R2' },
    ];
    const ring: Edge[] = [
      { id: 'E2', from: 'A', to: 'R1', system: 'ELT', role: 'data', ring_id: 'L1', cable_type: 'J-Y(St)Y', length_m: 5 },
      { id: 'E3', from: 'R1', to: 'R2', system: 'ELT', role: 'data', ring_id: 'L1', cable_type: 'J-Y(St)Y', length_m: 5 },
      { id: 'E4', from: 'R2', to: 'A', system: 'ELT', role: 'data', ring_id: 'L1', cable_type: 'J-Y(St)Y', length_m: 5 },
      // Nicht-Ring-Kante an einem Kettenkandidaten: der Ring bleibt im ELK-Graphen.
      { id: 'E5', from: 'R1', to: 'B', system: 'ELT', cable_type: 'NYM-J 3x1.5', length_m: 4 },
    ];
    const connected: Project = {
      ...base,
      nodes: [...base.nodes, ...extraNodes],
      edges: [...base.edges, ...ring],
    };
    const layout = await computeDiagramLayout(connected, {
      ...options(),
      filters: createDefaultFilters(connected),
    });
    expect(layout.rings).toHaveLength(0);
    expect(layout.nodes.every((node) => node.ringId === undefined)).toBe(true);
    expect(layout.edges.map((edge) => edge.id).sort()).toEqual(['E1', 'E2', 'E3', 'E4', 'E5']);
    const ringEdges = layout.edges.filter((edge) => edge.ringId === 'L1');
    expect(ringEdges).toHaveLength(3);
    expect(ringEdges.every((edge) => edge.kind === 'edge' && edge.points.length >= 2)).toBe(true);
  });

  it('erlaubt mehrere Ringe an derselben Zentrale und legt auch große Ringe (40 Melder) als Kette aus', async () => {
    const base = minimalProject();
    const ringSizes = [40, 12, 6];
    const nodes: ProjectNode[] = [
      {
        id: 'BMZ-01',
        type: 'BMZ',
        system: 'GMA',
        location_id: 'R1',
        tag: '=GMA+EG-0.01-BMZ01',
        name: 'Brandmeldezentrale',
      },
    ];
    const edges: Edge[] = [];
    ringSizes.forEach((size, ringIndex) => {
      const ringId = `L${ringIndex + 1}`;
      let previous = 'BMZ-01';
      for (let index = 1; index <= size; index += 1) {
        const id = `D${ringIndex + 1}-${String(index).padStart(2, '0')}`;
        nodes.push({
          id,
          parent_id: 'BMZ-01',
          type: 'DETECTOR',
          system: 'GMA',
          location_id: 'R1',
          tag: `=GMA+EG-0.01-${id}`,
          name: `Melder ${ringId}-${index}`,
        });
        edges.push({
          id: `K${ringIndex + 1}-${String(index).padStart(2, '0')}`,
          from: previous,
          to: id,
          system: 'GMA',
          role: 'data',
          ring_id: ringId,
          cable_type: 'J-Y(St)Y 2x2x0.8',
          length_m: 10,
        });
        previous = id;
      }
      edges.push({
        id: `K${ringIndex + 1}-${String(size + 1).padStart(2, '0')}`,
        from: previous,
        to: 'BMZ-01',
        system: 'GMA',
        role: 'data',
        ring_id: ringId,
        cable_type: 'J-Y(St)Y 2x2x0.8',
        length_m: 10,
      });
    });
    const multi: Project = { ...base, nodes, edges };
    const started = performance.now();
    const layout = await computeDiagramLayout(multi, {
      ...options({ system: 'GMA', direction: 'RIGHT' }),
      filters: createDefaultFilters(multi),
    });
    expect(performance.now() - started).toBeLessThan(2000);

    // Alle drei Ringe teilen sich dieselbe Zentrale als Anker.
    expect(layout.rings.map((ring) => ring.id)).toEqual(['L1', 'L2', 'L3']);
    expect(layout.rings.map((ring) => ring.rootId)).toEqual(['BMZ-01', 'BMZ-01', 'BMZ-01']);
    expect(layout.rings.map((ring) => ring.nodeIds.length)).toEqual([41, 13, 7]);
    expect(layout.nodes).toHaveLength(59);
    expect(layout.edges).toHaveLength(61);
    expect(layout.edges.filter((edge) => edge.ringId !== undefined)).toHaveLength(61);
    expect(layout.edges.every((edge) => edge.kind === 'edge')).toBe(true);
    expect(layout.edges.every((edge) => edge.points.length >= 2)).toBe(true);

    const byId = new Map(layout.nodes.map((node) => [node.id, node]));
    const bmz = byId.get('BMZ-01')!;
    expect(bmz.ringId).toBe('L1');
    expect(bmz.parentId).toBeNull();
    for (const ring of layout.rings) {
      const left = ring.cx - ring.width / 2;
      const top = ring.cy - ring.height / 2;
      const right = ring.cx + ring.width / 2;
      const bottom = ring.cy + ring.height / 2;
      // Die Zentrale liegt außerhalb jeder Ketten-Box.
      const rootInside =
        bmz.x >= left - 0.5 && bmz.x + bmz.width <= right + 0.5 && bmz.y >= top - 0.5 && bmz.y + bmz.height <= bottom + 0.5;
      expect(rootInside).toBe(false);
      for (const nodeId of ring.nodeIds) {
        if (nodeId === 'BMZ-01') continue;
        const node = byId.get(nodeId)!;
        expect(node.ringId).toBe(ring.id);
        expect(node.x).toBeGreaterThanOrEqual(left - 0.5);
        expect(node.x + node.width).toBeLessThanOrEqual(right + 0.5);
        expect(node.y).toBeGreaterThanOrEqual(top - 0.5);
        expect(node.y + node.height).toBeLessThanOrEqual(bottom + 0.5);
      }
    }
    // Modul-Boxen und Karten überlappen sich nicht.
    const boxes = layout.nodes.map((node) => ({ x: node.x, y: node.y, width: node.width, height: node.height }));
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap =
          a.x < b.x + b.width - 0.5 &&
          a.x + a.width > b.x + 0.5 &&
          a.y < b.y + b.height - 0.5 &&
          a.y + a.height > b.y + 0.5;
        expect(overlap).toBe(false);
      }
    }
    for (let i = 0; i < layout.rings.length; i += 1) {
      for (let j = i + 1; j < layout.rings.length; j += 1) {
        const a = layout.rings[i]!;
        const b = layout.rings[j]!;
        const overlap =
          a.cx - a.width / 2 < b.cx + b.width / 2 &&
          a.cx + a.width / 2 > b.cx - b.width / 2 &&
          a.cy - a.height / 2 < b.cy + b.height / 2 &&
          a.cy + a.height / 2 > b.cy - b.height / 2;
        expect(overlap).toBe(false);
      }
    }
    // Der größte Ring (40 Melder) wird nicht zu einem Langstreifen: sein
    // Raster ist kompakt (Breite/Höhe deutlich unter der Geräteanzahl).
    const large = layout.rings[0]!;
    expect(large.width / large.height).toBeLessThan(2.4);
    expect(large.width / large.height).toBeGreaterThan(0.8);
  });
});

describe('Kantenbeschriftung im ELK-Layout', () => {
  const overlaps = (
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
  ): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

  it('reserviert volle Labels im ELK-Layout und hält sie frei von Knoten und anderen Labels', async () => {
    for (const direction of ['DOWN', 'RIGHT'] as const) {
      for (const system of ['ELT', 'GA'] as const) {
        const layout = await computeDiagramLayout(project, options({ system, direction }));
        const labeled = layout.edges.filter((edge) => edge.kind === 'edge');
        expect(labeled.length).toBe(system === 'ELT' ? 146 : 25);
        for (const edge of labeled) {
          expect(edge.labelMode, `${system}/${direction} ${edge.id}`).toBe('full');
          expect(edge.labelBox, `${system}/${direction} ${edge.id}`).toBeDefined();
          const box = edge.labelBox!;
          expect(box.width).toBeGreaterThan(0);
          expect(box.height).toBeGreaterThan(0);
          // Die Bounding-Box des Layouts umfasst die Label-Boxen.
          expect(box.x).toBeGreaterThanOrEqual(layout.bounds.minX - 0.01);
          expect(box.y).toBeGreaterThanOrEqual(layout.bounds.minY - 0.01);
          expect(box.x + box.width).toBeLessThanOrEqual(layout.bounds.maxX + 0.01);
          expect(box.y + box.height).toBeLessThanOrEqual(layout.bounds.maxY + 0.01);
          for (const node of layout.nodes) {
            const nodeBox = { x: node.x, y: node.y, width: node.width, height: node.height };
            expect(
              overlaps(box, nodeBox),
              `${system}/${direction} ${edge.id} überlappt Knoten ${node.id}`,
            ).toBe(false);
          }
        }
        for (let i = 0; i < labeled.length; i += 1) {
          for (let j = i + 1; j < labeled.length; j += 1) {
            expect(
              overlaps(labeled[i]!.labelBox!, labeled[j]!.labelBox!),
              `${system}/${direction} ${labeled[i]!.id} überlappt ${labeled[j]!.id}`,
            ).toBe(false);
          }
        }
      }
    }
  });

  it('lässt Labels im ELK-Graphen weg, wenn die Kantenbeschriftung aus ist', async () => {
    const withLabels = await computeDiagramLayout(project, options({ system: 'ELT' }));
    const withoutLabels = await computeDiagramLayout(project, options({ system: 'ELT', showEdgeLabels: false }));
    expect(withLabels.edges.every((edge) => edge.labelMode === 'full' && edge.labelBox)).toBe(true);
    expect(withoutLabels.edges.every((edge) => edge.labelBox === undefined && edge.labelMode === undefined)).toBe(true);
    expect(withoutLabels.edges.map((edge) => edge.id)).toEqual(withLabels.edges.map((edge) => edge.id));
    // Ohne Labels ist das ELK-Layout kompakter (weniger reservierter Platz).
    // Im breiten ELT-Baum wirkt sich das vor allem auf die Höhe aus.
    expect(withoutLabels.bounds.width).toBeLessThanOrEqual(withLabels.bounds.width);
    expect(withoutLabels.bounds.height).toBeLessThan(withLabels.bounds.height);
    expect(withoutLabels.nodes.map((node) => node.id).sort()).toEqual(withLabels.nodes.map((node) => node.id).sort());
  });

  it('beschriftet Ringketten (GMA) mit vollständigen Labels und bleibt kollisionsfrei', async () => {
    for (const direction of ['DOWN', 'RIGHT'] as const) {
      const layout = await computeDiagramLayout(project, options({ system: 'GMA', direction }));
      expect(layout.rings).toHaveLength(1);
      expect(layout.edges).toHaveLength(41);
      const labeled = layout.edges.filter((edge) => edge.labelBox !== undefined);
      expect(labeled).toHaveLength(41);
      expect(layout.edges.every((edge) => edge.kind === 'edge')).toBe(true);
      for (const edge of labeled) {
        expect(edge.labelMode, `GMA/${direction} ${edge.id}`).toBe('full');
        const box = edge.labelBox!;
        expect(box.width).toBeGreaterThan(0);
        expect(box.height).toBeGreaterThan(0);
        // Bounds umfassen auch die Labels der Ringkanten.
        expect(box.x).toBeGreaterThanOrEqual(layout.bounds.minX - 0.01);
        expect(box.y).toBeGreaterThanOrEqual(layout.bounds.minY - 0.01);
        expect(box.x + box.width).toBeLessThanOrEqual(layout.bounds.maxX + 0.01);
        expect(box.y + box.height).toBeLessThanOrEqual(layout.bounds.maxY + 0.01);
        for (const node of layout.nodes) {
          const nodeBox = { x: node.x, y: node.y, width: node.width, height: node.height };
          expect(
            overlaps(box, nodeBox),
            `GMA/${direction} ${edge.id} überlappt Knoten ${node.id}`,
          ).toBe(false);
        }
      }
      for (let i = 0; i < labeled.length; i += 1) {
        for (let j = i + 1; j < labeled.length; j += 1) {
          expect(
            overlaps(labeled[i]!.labelBox!, labeled[j]!.labelBox!),
            `GMA/${direction} ${labeled[i]!.id} überlappt ${labeled[j]!.id}`,
          ).toBe(false);
        }
      }
    }
  });

  it('lässt Ringketten-Labels bei ausgeschalteter Kantenbeschriftung weg und bleibt kompakter', async () => {
    const withLabels = await computeDiagramLayout(project, options({ system: 'GMA' }));
    const withoutLabels = await computeDiagramLayout(project, options({ system: 'GMA', showEdgeLabels: false }));
    expect(withLabels.edges.every((edge) => edge.labelBox && edge.labelMode === 'full')).toBe(true);
    expect(withoutLabels.edges.every((edge) => edge.labelBox === undefined && edge.labelMode === undefined)).toBe(true);
    expect(withoutLabels.bounds.width).toBeLessThan(withLabels.bounds.width);
    expect(withoutLabels.nodes.map((node) => node.id).sort()).toEqual(withLabels.nodes.map((node) => node.id).sort());
  });
});

describe('Ortsansicht-Layout (Gebäude › Geschoss › Raum)', () => {
  const ort = (overrides: Partial<DiagramLayoutOptions> = {}) =>
    computeDiagramLayout(project, options({ viewMode: 'ort', ...overrides }));

  it('gruppiert alle Geräte nach Gebäude, Geschoss und Raum – ohne technische Container', async () => {
    const layout = await ort();
    expect(nodeIds(layout)).toHaveLength(215);
    expect(layout.edges).toHaveLength(0);
    expect(layout.visibleEdgeIds.size).toBe(0);
    expect(layout.rings).toHaveLength(0);

    const byKind = (kind: string) => layout.containers.filter((container) => container.kind === kind);
    expect(byKind('building').map((container) => container.id)).toEqual(['BLDG-01']);
    expect(byKind('floor').map((container) => container.id)).toEqual(['EG', 'OG']);
    const expectedRooms = project.spaces
      .filter((space) => space.kind === 'room')
      .map((space) => space.id)
      .sort();
    expect(expectedRooms).toHaveLength(40);
    expect(byKind('room').map((container) => container.id).sort()).toEqual(expectedRooms);
    for (const node of layout.nodes) {
      expect(node.ports).toEqual([]);
      expect(node.interfaces).toEqual([]);
      const room = layout.containers.find((container) => container.id === node.roomId)!;
      expect(room.kind).toBe('room');
      expect(node.x).toBeGreaterThanOrEqual(room.x);
      expect(node.y).toBeGreaterThanOrEqual(room.y + 26);
      expect(node.x + node.width).toBeLessThanOrEqual(room.x + room.width + 0.01);
      expect(node.y + node.height).toBeLessThanOrEqual(room.y + room.height + 0.01);
    }
    // Gebäude umschließt Geschosse, Geschosse umschließen Räume.
    const building = byKind('building')[0]!;
    for (const floor of byKind('floor')) {
      expect(floor.x).toBeGreaterThanOrEqual(building.x);
      expect(floor.y).toBeGreaterThanOrEqual(building.y + 36);
      expect(floor.x + floor.width).toBeLessThanOrEqual(building.x + building.width + 0.01);
      expect(floor.y + floor.height).toBeLessThanOrEqual(building.y + building.height + 0.01);
      for (const room of byKind('room').filter((candidate) => candidate.space.parent_id === floor.id)) {
        expect(room.x).toBeGreaterThanOrEqual(floor.x);
        expect(room.y).toBeGreaterThanOrEqual(floor.y + 28);
        expect(room.x + room.width).toBeLessThanOrEqual(floor.x + floor.width + 0.01);
        expect(room.y + room.height).toBeLessThanOrEqual(floor.y + floor.height + 0.01);
      }
    }
    // Geräte im selben Raum überlappen nicht.
    const byRoom = new Map<string, typeof layout.nodes>();
    for (const node of layout.nodes) {
      const list = byRoom.get(node.roomId ?? '') ?? [];
      list.push(node);
      byRoom.set(node.roomId ?? '', list);
    }
    for (const devices of byRoom.values()) {
      for (let i = 0; i < devices.length; i += 1) {
        for (let j = i + 1; j < devices.length; j += 1) {
          const a = devices[i]!;
          const b = devices[j]!;
          const overlap =
            a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
          expect(overlap).toBe(false);
        }
      }
    }
  });

  it('blendet Kabel standardmäßig aus und routet sie auf Wunsch orthogonal', async () => {
    const layout = await ort({ showCables: true });
    expect(layout.edges).toHaveLength(214);
    expect(layout.edges.filter((edge) => edge.kind === 'cable')).toHaveLength(212);
    expect(layout.edges.filter((edge) => edge.kind === 'cable-interface').map((edge) => edge.id).sort()).toEqual(['K-401', 'K-402']);
    for (const edge of layout.edges) {
      expect(edge.points.length).toBeGreaterThanOrEqual(2);
      for (const point of edge.points) {
        expect(Number.isFinite(point.x)).toBe(true);
        expect(Number.isFinite(point.y)).toBe(true);
      }
    }
    const ringEdge = layout.edges.find((edge) => edge.id === 'K-501')!;
    expect(ringEdge.ringId).toBe('L1');
    expect(ringEdge.label).toBe('Ring L1');
    expect(ringEdge.kind).toBe('cable');
  });

  it('filtert Geschosse, Gewerke und Elementtypen', async () => {
    const filters = createDefaultFilters(project);
    filters.floors.OG = false;
    const egOnly = await ort({ filters });
    expect(nodeIds(egOnly)).toHaveLength(109);
    expect(egOnly.containers.filter((container) => container.kind === 'floor').map((container) => container.id)).toEqual(['EG']);
    expect(egOnly.containers.filter((container) => container.kind === 'room')).toHaveLength(20);
    for (const id of [
      'UV-OG-01', 'S-OG-01', 'S-OG-02', 'SW-OG-01', 'S-OG-03-1',
      'AD-OG-01', 'S-OG-04-1', 'SW-OG-03', 'L-OG-03',
      'DET-OG-01', 'DET-OG-20', 'CTRL-OG-01', 'SENSOR-OG-01',
    ]) {
      expect(nodeIds(egOnly)).not.toContain(id);
    }
    expect(egOnly.hiddenNodeCount).toBe(106);

    const systems = createDefaultFilters(project);
    systems.systems.ELT = false;
    const noElt = await ort({ filters: systems });
    expect(nodeIds(noElt)).toHaveLength(67);
    expect(noElt.nodes.every((node) => node.node.system !== 'ELT')).toBe(true);
    expect(noElt.nodes.filter((node) => node.node.system === 'GMA')).toHaveLength(41);
    expect(noElt.nodes.filter((node) => node.node.system === 'GA')).toHaveLength(26);

    const types = createDefaultFilters(project);
    for (const type of Object.keys(types.types) as Array<keyof typeof types.types>) {
      types.types[type] = type === 'HVP';
    }
    const onlyHvp = await ort({ filters: types });
    expect(nodeIds(onlyHvp)).toEqual(['HVP-01']);
    // Leere Räume/Geschosse werden nicht als Container gerendert.
    expect(onlyHvp.containers.map((container) => container.id).sort()).toEqual(
      ['BLDG-01', 'EG', 'EG-01'].sort(),
    );
  });

  it('skaliert auf viele Geräte (Rasterlayout ohne ELK)', async () => {
    const rooms = Array.from({ length: 12 }, (_, index) => ({
      id: `R${index}`,
      kind: 'room' as const,
      parent_id: 'EG',
      name: `Raum ${index}`,
      code: `EG.${String(index).padStart(2, '0')}`,
    }));
    const nodes: ProjectNode[] = Array.from({ length: 240 }, (_, index) => ({
      id: `N${String(index).padStart(3, '0')}`,
      type: 'SOCKET' as const,
      system: 'ELT' as const,
      location_id: `R${index % rooms.length}`,
      tag: `=ELT+EG.00-N${index}`,
    }));
    const large: Project = {
      meta: { project: 'Groß', version: '2.0', updated_at: '2026-12-26' },
      spaces: [
        { id: 'BLDG', kind: 'building', name: 'Großgebäude' },
        { id: 'EG', kind: 'floor', parent_id: 'BLDG', name: 'Erdgeschoss' },
        ...rooms,
      ],
      nodes,
      edges: [],
    };
    const start = performance.now();
    const layout = await computeDiagramLayout(large, {
      ...options({ viewMode: 'ort' }),
      filters: createDefaultFilters(large),
    });
    const elapsed = performance.now() - start;
    expect(layout.nodes).toHaveLength(240);
    expect(layout.containers).toHaveLength(1 + 1 + 12);
    expect(layout.bounds.width).toBeGreaterThan(0);
    expect(layout.bounds.height).toBeGreaterThan(0);
    expect(Number.isFinite(layout.bounds.width)).toBe(true);
    expect(elapsed).toBeLessThan(2000);
  });
});

describe('40-Raum-Datensatz: Performance und Kollisionen', () => {
  const overlap = (
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
  ): boolean => a.x < b.x + b.width - 0.5 && a.x + a.width > b.x + 0.5 && a.y < b.y + b.height - 0.5 && a.y + a.height > b.y + 0.5;

  it('berechnet Technik- und Ortslayout inklusive Kabelrouting in vertretbarer Zeit', async () => {
    const measure = async (layoutOptions: DiagramLayoutOptions): Promise<{ layout: DiagramLayout; elapsed: number }> => {
      const start = performance.now();
      const layout = await computeDiagramLayout(project, layoutOptions);
      return { layout, elapsed: performance.now() - start };
    };
    const elt = await measure(options({ system: 'ELT' }));
    const gma = await measure(options({ system: 'GMA' }));
    const ga = await measure(options({ system: 'GA' }));
    const ort = await measure(options({ viewMode: 'ort' }));
    const ortCables = await measure(options({ viewMode: 'ort', showCables: true }));

    expect(elt.layout.nodes).toHaveLength(148);
    expect(gma.layout.nodes).toHaveLength(41);
    expect(ga.layout.nodes).toHaveLength(26);
    expect(ort.layout.nodes).toHaveLength(215);
    expect(ortCables.layout.edges).toHaveLength(214);

    // Großzügige Obergrenzen für langsame CI-Rechner; die eigentlichen Zeiten
    // liegen deutlich darunter (ELT ~0,1 s, Ort mit Kabeln ~0,1 s).
    expect(elt.elapsed).toBeLessThan(4000);
    expect(gma.elapsed).toBeLessThan(1500);
    expect(ga.elapsed).toBeLessThan(1500);
    expect(ort.elapsed).toBeLessThan(1000);
    expect(ortCables.elapsed).toBeLessThan(3000);
  });

  it('überlappt Gerätekarten in Technik- und Ortsansicht nicht (außer der integrierten Z-01-Zeile)', async () => {
    for (const layoutOptions of [
      options({ system: 'ELT' }),
      options({ system: 'GMA' }),
      options({ system: 'GA' }),
      options({ viewMode: 'ort' }),
    ]) {
      const layout = await computeDiagramLayout(project, layoutOptions);
      const cards = layout.nodes.filter((node) => !node.embeddedIn && !node.ghost);
      for (let i = 0; i < cards.length; i += 1) {
        for (let j = i + 1; j < cards.length; j += 1) {
          expect(
            overlap(cards[i]!, cards[j]!),
            `${layoutOptions.system}/${layoutOptions.viewMode}: ${cards[i]!.id} überlappt ${cards[j]!.id}`,
          ).toBe(false);
        }
      }
    }
    // Die eingebettete Z-01-Zeile liegt vollständig in der HVP-01-Karte.
    const elt = await computeDiagramLayout(project, options({ system: 'ELT' }));
    const embedded = elt.nodes.filter((node) => node.embeddedIn);
    expect(embedded.map((node) => node.id)).toEqual(['Z-01']);
    const hvp = elt.nodes.find((node) => node.id === 'HVP-01')!;
    const meter = embedded[0]!;
    expect(meter.x).toBeGreaterThanOrEqual(hvp.x);
    expect(meter.y).toBeGreaterThanOrEqual(hvp.y);
    expect(meter.x + meter.width).toBeLessThanOrEqual(hvp.x + hvp.width + 0.01);
    expect(meter.y + meter.height).toBeLessThanOrEqual(hvp.y + hvp.height + 0.01);
  });
});
