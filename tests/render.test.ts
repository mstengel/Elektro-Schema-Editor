import { beforeAll, describe, expect, it } from 'vitest';
import projectJson from '../src/data/examples/project.json';
import { resolveProjectDefinitions } from '../src/domain/definitions';
import type { Project, ProjectNode } from '../src/domain/types';
import { validateSymbolManifest, type SymbolManifest } from '../src/domain/symbols';
import { escapeAttribute, escapeHtml, formatCoord, formatDecimal } from '../src/render/escape';
import {
  computeDiagramLayout,
  createDefaultFilters,
  type DiagramLayout,
  type DiagramLayoutOptions,
  type PortDetail,
  type ViewMode,
} from '../src/render/layout';
import { renderDiagramViewport, type DiagramRenderOptions } from '../src/render/svg';
import {
  buildManifestIndex,
  effectiveSymbolId,
  resolveSymbolDisplay,
  symbolOverrideKey,
  type SymbolAssetLookup,
} from '../src/render/symbols';
import { loadSampleManifest, readSampleManifestJson } from './helpers';

const project = projectJson as unknown as Project;
const manifest = loadSampleManifest();
const manifestIndex = buildManifestIndex(manifest);

const fakeSvg = {
  format: 'svg' as const,
  viewBox: '0 0 24 24',
  inner: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/>',
};

interface FakeStoreOptions {
  skip?: string[];
  fail?: Record<string, string>;
}

function createFakeStore(options: FakeStoreOptions = {}): SymbolAssetLookup {
  return {
    getAsset(symbolId) {
      const entry = manifestIndex.get(symbolId);
      if (!entry || entry.status !== 'present' || options.skip?.includes(symbolId)) return undefined;
      if (options.fail && symbolId in options.fail) return undefined;
      return fakeSvg;
    },
    getFailure(symbolId) {
      return options.fail?.[symbolId];
    },
  };
}

const store = createFakeStore();

function options(overrides: Partial<DiagramLayoutOptions> = {}): DiagramLayoutOptions {
  return {
    viewMode: 'technik' as ViewMode,
    system: 'ELT',
    filters: createDefaultFilters(project),
    collapsed: new Set<string>(),
    portDetail: 'full' as PortDetail,
    layoutMode: 'elk' as const,
    direction: 'DOWN',
    showInterfaces: false,
    showCables: false,
    showEdgeLabels: true,
    canvasAspect: 1.6,
    ...overrides,
  };
}

function count(html: string, pattern: RegExp): number {
  return html.match(pattern)?.length ?? 0;
}

function geometry(html: string): string[] {
  const nodes = [...html.matchAll(/data-entity="node" data-node-id="([^"]+)" transform="([^"]+)"/g)].map(
    (match) => `n:${match[1]}:${match[2]}`,
  );
  const ports = [
    ...html.matchAll(
      /data-entity="port" data-node-id="([^"]+)" data-port-id="([^"]+)" transform="([^"]+)"/g,
    ),
  ].map((match) => `p:${match[1]}:${match[2]}:${match[3]}`);
  const edges = [...html.matchAll(/<path class="edge-hit" d="([^"]+)"\/>/g)].map(
    (match) => `e:${match[1]}`,
  );
  return [...nodes.sort(), ...ports.sort(), ...edges.sort()];
}

describe('Symbolauflösung und Platzhalter', () => {
  it('löst vorhandene Symbole als Asset mit Klasse, Label und Titel auf', () => {
    const display = resolveSymbolDisplay(
      { symbolId: 'elt.mcb', expectedClass: 'F', fallbackLabel: 'MCB' },
      manifestIndex,
      store,
    );
    expect(display.status).toBe('asset');
    expect(display.asset).toBe(fakeSvg);
    expect(display.symbolId).toBe('elt.mcb');
    expect(display.classLetter).toBe('F');
    expect(display.label).toBe('Leitungsschutzschalter');
    expect(display.title).toBe('-F / Leitungsschutzschalter (elt.mcb)');
    expect(display.reason).toBeNull();
  });

  it('löst die neuen Symbole BMZ und DDC als eigene Assets auf', () => {
    const bmz = resolveSymbolDisplay(
      { symbolId: 'gma.bmz', expectedClass: 'A', fallbackLabel: 'BMZ' },
      manifestIndex,
      store,
    );
    expect(bmz.status).toBe('asset');
    expect(bmz.classLetter).toBe('A');
    expect(bmz.label).toBe('Brandmeldezentrale');

    const ddc = resolveSymbolDisplay(
      { symbolId: 'ga.ddc', expectedClass: 'A', fallbackLabel: 'CONTROLLER' },
      manifestIndex,
      store,
    );
    expect(ddc.status).toBe('asset');
    expect(ddc.label).toBe('Gebäudeleittechnik-Station (DDC)');
  });

  it('erzeugt für im Manifest fehlende Symbole einen TODO-Platzhalter', () => {
    const display = resolveSymbolDisplay(
      { symbolId: 'gma.smoke_detector', expectedClass: 'B', fallbackLabel: 'DETECTOR' },
      manifestIndex,
      store,
    );
    expect(display.status).toBe('placeholder');
    expect(display.asset).toBeNull();
    expect(display.classLetter).toBe('B');
    expect(display.label).toBe('Rauchmelder');
    expect(display.reason).toBe('manifest-missing');
    expect(display.title).toBe(
      'TODO: -B / Rauchmelder (Symbol im Manifest als fehlend markiert)',
    );
  });

  it('unterscheidet fehlende Datei und Ladefehler als Platzhaltergründe', () => {
    const missingFile = resolveSymbolDisplay(
      { symbolId: 'elt.mcb', expectedClass: 'F', fallbackLabel: 'MCB' },
      manifestIndex,
      createFakeStore({ skip: ['elt.mcb'] }),
    );
    expect(missingFile.status).toBe('placeholder');
    expect(missingFile.reason).toBe('file-missing');
    expect(missingFile.title).toBe('TODO: -F / Leitungsschutzschalter (Symboldatei fehlt)');

    const broken = resolveSymbolDisplay(
      { symbolId: 'elt.mcb', expectedClass: 'F', fallbackLabel: 'MCB' },
      manifestIndex,
      createFakeStore({ fail: { 'elt.mcb': 'HTTP 500' } }),
    );
    expect(broken.status).toBe('placeholder');
    expect(broken.reason).toBe('load-error');
    expect(broken.title).toBe('TODO: -F / Leitungsschutzschalter (Datei nicht ladbar: HTTP 500)');
  });

  it('behandelt unbekannte Symbol-IDs als Platzhalter mit erwarteter Klasse', () => {
    const display = resolveSymbolDisplay(
      { symbolId: 'unbekannt.symbol', expectedClass: 'Q', fallbackLabel: 'SWITCH' },
      manifestIndex,
      store,
    );
    expect(display.status).toBe('placeholder');
    expect(display.reason).toBe('unknown-symbol');
    expect(display.classLetter).toBe('Q');
    expect(display.label).toBe('unbekannt.symbol');
    expect(display.title).toBe('TODO: -Q / Symbol „unbekannt.symbol“ ist nicht im Manifest');

    const withoutClass = resolveSymbolDisplay(
      { symbolId: 'unbekannt.symbol', expectedClass: null, fallbackLabel: 'X' },
      manifestIndex,
      store,
    );
    expect(withoutClass.classLetter).toBe('?');
  });

  it('erzeugt ohne Symbol einen Platzhalter mit Klasse und Ersatzlabel', () => {
    const display = resolveSymbolDisplay(
      { symbolId: undefined, expectedClass: 'X', fallbackLabel: 'SOCKET' },
      manifestIndex,
      store,
    );
    expect(display.status).toBe('placeholder');
    expect(display.reason).toBe('unassigned');
    expect(display.symbolId).toBeNull();
    expect(display.classLetter).toBe('X');
    expect(display.label).toBe('SOCKET');
    expect(display.title).toBe('Kein Symbol zugewiesen: -X / SOCKET');
  });

  it('baut den Manifest-Index und behandelt Override-Schlüssel', () => {
    expect(manifestIndex.size).toBe(19);
    expect(buildManifestIndex(null).size).toBe(0);

    expect(symbolOverrideKey('node', 'S-EG-01')).toBe('node:S-EG-01');
    expect(symbolOverrideKey('port', 'UV-EG-01', 'F1')).toBe('port:UV-EG-01:F1');

    const overrides = new Map<string, string | null>([
      ['node:S-EG-01', 'gma.heat_detector'],
      ['node:S-EG-02', null],
    ]);
    expect(effectiveSymbolId('node:S-EG-01', 'elt.socket', overrides)).toBe('gma.heat_detector');
    expect(effectiveSymbolId('node:S-EG-02', 'elt.socket', overrides)).toBeUndefined();
    expect(effectiveSymbolId('node:S-EG-03', 'elt.socket', overrides)).toBe('elt.socket');
  });
});

describe('SVG-Diagrammrenderer: Technikansicht', () => {
  let elt: DiagramLayout;
  let eltOverlay: DiagramLayout;
  let gma: DiagramLayout;
  let gmaOverlay: DiagramLayout;
  let ga: DiagramLayout;
  let dotLayout: DiagramLayout;
  let hiddenLayout: DiagramLayout;
  let collapsedLayout: DiagramLayout;

  beforeAll(async () => {
    elt = await computeDiagramLayout(project, options());
    eltOverlay = await computeDiagramLayout(project, options({ showInterfaces: true }));
    gma = await computeDiagramLayout(project, options({ system: 'GMA' }));
    gmaOverlay = await computeDiagramLayout(project, options({ system: 'GMA', showInterfaces: true }));
    ga = await computeDiagramLayout(project, options({ system: 'GA' }));
    dotLayout = await computeDiagramLayout(project, options({ portDetail: 'dot' }));
    hiddenLayout = await computeDiagramLayout(project, options({ portDetail: 'hidden' }));
    collapsedLayout = await computeDiagramLayout(project, options({ collapsed: new Set(['UV-EG-01']) }));
  });

  function render(layoutArg: DiagramLayout = elt, patch: Partial<DiagramRenderOptions> = {}): string {
    return renderDiagramViewport({
      layout: layoutArg,
      definitions: resolveProjectDefinitions(project),
      resolved: null,
      manifestIndex,
      store,
      overrides: new Map(),
      selection: null,
      showSymbols: true,
      showEdgeLabels: true,
      portDetail: 'full',
      viewport: { x: 10, y: 20, scale: 0.5 },
      ...patch,
    });
  }

  function nodeMarkup(html: string, nodeId: string): string {
    const marker = `data-node-id="${nodeId}"`;
    let cursor = html.indexOf(marker);
    let found = -1;
    while (cursor !== -1) {
      const groupStart = html.lastIndexOf('<g class="diagram-node', cursor);
      if (groupStart !== -1 && cursor - groupStart < 320) {
        found = cursor;
        break;
      }
      cursor = html.indexOf(marker, cursor + 1);
    }
    expect(found, `Knoten ${nodeId} nicht im SVG`).toBeGreaterThanOrEqual(0);
    const start = html.lastIndexOf('<g class="diagram-node', found);
    const next = html.indexOf('<g class="diagram-node', found + 1);
    return html.slice(start, next === -1 ? undefined : next);
  }

  it('rendert ELT flach mit Geräten, Ports, Kanten und Labels in der richtigen Ebenenreihenfolge', () => {
    const html = render();
    expect(html.startsWith('<g id="diagram-viewport" transform="translate(10 20) scale(0.5)">')).toBe(true);
    expect(html).not.toContain('class="layer-containers"');
    const layers = [
      'class="layer-edges"',
      'class="layer-edge-labels"',
      'class="layer-leaves"',
      'class="layer-ports"',
    ].map((marker) => html.indexOf(marker));
    expect(layers.every((index) => index >= 0)).toBe(true);
    expect([...layers].sort((a, b) => a - b)).toEqual(layers);

    // 147 eigenständige Karten + die in HVP-01 integrierte Z-01-Zeile.
    expect(count(html, /data-entity="node"/g)).toBe(148);
    expect(count(html, /class="diagram-node node-leaf /g)).toBe(147);
    expect(count(html, /class="embedded-node /g)).toBe(1);
    expect(count(html, /data-entity="edge"/g)).toBe(146);
    expect(count(html, /data-entity="port"/g)).toBe(26);
    expect(count(html, /<g class="edge-label /g)).toBe(146);
    expect(count(html, /class="diagram-node node-container /g)).toBe(0);
    expect(count(html, /ort-container /g)).toBe(0);
    // 147 Karten-Symbole + 1 integrierte Z-01-Zeile + 26 Mini-Portsymbole.
    expect(count(html, /<g class="symbol-slot symbol-slot--asset/g)).toBe(174);
    expect(count(html, /<g class="symbol-slot symbol-slot--placeholder/g)).toBe(0);
    expect(count(html, /symbol-slot--mini/g)).toBe(26);
    // Die integrierte Zeile steht innerhalb der HVP-Karte und nicht als freie Karte.
    expect(html).toContain('class="embedded-node sys-ELT" data-entity="node" data-node-id="Z-01"');
    expect(html).not.toMatch(/class="diagram-node node-leaf[^"]*" data-entity="node" data-node-id="Z-01"/);
    expect(html).toContain('Z-01 · Drehstromzähler');
    // Raumkennung als Untertitel, nicht als Gebäude-Container.
    expect(nodeMarkup(html, 'HVP-01')).toContain('HVP · EG.01');
    expect(nodeMarkup(html, 'S-EG-03')).toContain('SOCKET · EG.03');
    expect(html).not.toMatch(/data-space-id=/);
  });

  it('kennzeichnet fehlende Symbole in GMA und GA mit TODO-Platzhalter und Tooltip', () => {
    const gmaHtml = render(gma, { portDetail: 'full' });
    expect(gmaHtml).toContain('>TODO</text>');
    // 36 Rauchmelder ohne Manifest-Symbol; BMZ und 4 Wärmemelder haben Assets.
    expect(count(gmaHtml, />TODO<\/text>/g)).toBe(36);
    expect(gmaHtml).toContain('>TODO: -B / Rauchmelder (Symbol im Manifest als fehlend markiert)</title>');
    expect(count(gmaHtml, /<g class="symbol-slot symbol-slot--asset/g)).toBe(5);
    expect(gmaHtml).toMatch(/placeholder-class[^>]*>-B<\/text>/);

    const gaHtml = render(ga);
    // 16 Sensoren ohne Manifest-Symbol; DDC, SMGW und 8 Controller haben Assets.
    expect(count(gaHtml, />TODO<\/text>/g)).toBe(16);
    expect(gaHtml).toContain('Raum-/CO2-Sensor');
    expect(count(gaHtml, /<g class="symbol-slot symbol-slot--asset/g)).toBe(10);
  });

  it('beschriftet normale Kanten mit Tag sowie Kabeltyp und Länge', () => {
    const html = render();
    expect(html).toContain('>W-101</text>');
    expect(html).toContain('>NYM-J 5x16 · 14,5 m</text>');
    expect(html).toContain('>W-301</text>');
    expect(html).toContain('>NYM-J 3x1.5 · 4 m</text>');
    expect(html).toContain('>W-304</text>');
    expect(html).toContain('>NYM-J 3x1.5 · 7 m</text>');
    // Feldszenario an AD-OG-01: Steckdosenkette und Leuchtenzweige tragen Labels.
    for (const tag of ['W-399', 'W-400', 'W-401', 'W-402', 'W-403', 'W-404', 'W-405', 'W-406', 'W-407']) {
      expect(html).toContain(`>${tag}</text>`);
    }
    expect(html).toContain('<title>W-400 · NYM-J 3x1.5 · 13 m</title>');
    // Kompakte Annotation statt Karte: Hintergrund + Farbkante, kein Rahmen.
    expect(count(html, /class="edge-label edge-label--full /g)).toBe(146);
    expect(count(html, /class="edge-label-bg"/g)).toBe(146);
    expect(count(html, /class="edge-label-accent"/g)).toBe(146);

    const gaHtml = render(ga);
    expect(gaHtml).toContain('>W-602</text>');
    expect(gaHtml).toContain('>Cat.7 S/FTP · 8 m</text>');
    expect(gaHtml).toContain('>W-610</text>');
    expect(gaHtml).toContain('>LiYCY 2x2x0.8 · 6,5 m</text>');
    // Ringkanten (GMA) werden wie jede andere Leitung beschriftet; nur
    // Schnittstellen-Overlay und Ortskabel bleiben unbeschriftet.
    const gmaHtml = render(gma);
    expect(count(gmaHtml, /<g class="edge-label /g)).toBe(41);
    for (let serial = 501; serial <= 541; serial += 1) {
      expect(gmaHtml).toContain(`>W-${serial}</text>`);
    }
    expect(gmaHtml).toContain('>J-Y(St)Y 2x2x0.8 · 18 m</text>');
    expect(count(render(gma, { showEdgeLabels: false }), /<g class="edge-label /g)).toBe(0);
    expect(count(render(eltOverlay), /<g class="edge-label /g)).toBe(146);
    expect(count(render(gmaOverlay), /<g class="edge-label /g)).toBe(41);
  });

  it('zeigt Schnittstellen-Badges auf den Gerätekarten', () => {
    const html = render();
    expect(count(html, /interface-chip--out/g)).toBe(2);
    expect(html).toContain('data-interface-edge="K-401"');
    expect(html).toContain('data-other-system="GMA"');
    expect(html).toContain('data-other-node="BMZ-01"');
    expect(html).toContain('>→ GMA · BMZ-01</text>');
    expect(html).toContain('data-interface-edge="K-402"');
    expect(html).toContain('>→ GA · DDC-01</text>');

    const gmaHtml = render(gma);
    expect(count(gmaHtml, /interface-chip--in/g)).toBe(1);
    expect(gmaHtml).toContain('data-interface-edge="K-401"');
    expect(gmaHtml).toContain('data-other-system="ELT"');
    expect(gmaHtml).toContain('>← ELT · HVP-01</text>');
  });

  it('blendet Symbole global aus, ohne die Geometrie zu verändern', () => {
    const withSymbols = render();
    const withoutSymbols = render(elt, { showSymbols: false });
    expect(count(withoutSymbols, /symbol-slot/g)).toBe(0);
    expect(geometry(withoutSymbols)).toEqual(geometry(withSymbols));
    expect(withoutSymbols).toMatch(/<text class="node-tag" x="14" /);
    expect(withSymbols).toMatch(/<text class="node-tag" x="46" /);
    expect(withoutSymbols).toMatch(/<text class="port-label" x="13" /);
    expect(withSymbols).toMatch(/<text class="port-label" x="29" /);
    expect(count(withoutSymbols, /<g class="edge-label /g)).toBe(146);
  });

  it('blendet die Label-Ebene aus, ohne die Geometrie zu verändern', () => {
    const withLabels = render();
    const withoutLabels = render(elt, { showEdgeLabels: false });
    expect(count(withoutLabels, /<g class="edge-label /g)).toBe(0);
    expect(geometry(withoutLabels)).toEqual(geometry(withLabels));
    expect(withoutLabels).not.toContain('class="layer-edge-labels"');
  });

  it('fällt ohne ELK-Labelbox auf kompakte Tag-Pillen mit Tooltip zurück', async () => {
    const plain = await computeDiagramLayout(project, options({ showEdgeLabels: false }));
    const html = render(plain);
    expect(count(html, /<g class="edge-label edge-label--tag /g)).toBe(146);
    expect(count(html, /edge-label--full/g)).toBe(0);
    expect(count(html, /edge-label-sub/g)).toBe(0);
    expect(html).toContain('<title>W-101 · NYM-J 5x16 · 14,5 m</title>');
    expect(html).not.toContain('>NYM-J 5x16 · 14,5 m</text>');
  });

  it('markiert ausgewählte Knoten, Ports und Kanten', () => {
    const nodeHtml = render(elt, { selection: { kind: 'node', nodeId: 'S-EG-01' } });
    expect(nodeHtml).toContain('class="selection-ring"');
    expect(count(nodeHtml, /is-selected/g)).toBe(1);
    expect(nodeHtml).toMatch(
      /class="diagram-node node-leaf sys-ELT is-selected" data-entity="node" data-node-id="S-EG-01"/,
    );

    const portHtml = render(elt, { selection: { kind: 'port', nodeId: 'HVP-01', portId: 'F3' } });
    expect(count(portHtml, /is-selected/g)).toBe(1);
    expect(portHtml).toContain('class="port-ring"');
    expect(portHtml).toMatch(
      /class="diagram-port sys-ELT is-selected" data-entity="port" data-node-id="HVP-01" data-port-id="F3"/,
    );

    const edgeHtml = render(ga, { selection: { kind: 'edge', edgeId: 'K-601' } });
    expect(count(edgeHtml, /is-selected/g)).toBe(1);
    expect(edgeHtml).toContain('class="edge-halo"');
    expect(edgeHtml).toMatch(
      /class="diagram-edge sys-GA kind-edge is-selected" data-entity="edge" data-edge-id="K-601"/,
    );
    expect(geometry(edgeHtml)).toEqual(geometry(render(ga)));
  });

  it('tauscht Symbole per Override, ohne das Layout zu verändern', () => {
    const base = render(ga);
    const overrides = new Map<string, string | null>([['node:SENSOR-EG-01', 'gma.heat_detector']]);
    const overridden = render(ga, { overrides });
    expect(geometry(overridden)).toEqual(geometry(base));
    expect(count(base, /<g class="symbol-slot symbol-slot--placeholder/g)).toBe(16);
    expect(count(base, /<g class="symbol-slot symbol-slot--asset/g)).toBe(10);
    expect(count(overridden, /<g class="symbol-slot symbol-slot--placeholder/g)).toBe(15);
    expect(count(overridden, /<g class="symbol-slot symbol-slot--asset/g)).toBe(11);
    expect(nodeMarkup(base, 'SENSOR-EG-01')).toContain('symbol-slot--placeholder');
    expect(nodeMarkup(base, 'SENSOR-EG-01')).toContain('Raum-/CO2-Sensor');
    expect(nodeMarkup(overridden, 'SENSOR-EG-01')).toContain('symbol-slot--asset');
    expect(nodeMarkup(overridden, 'SENSOR-EG-01')).not.toContain('symbol-slot--placeholder');
    expect(nodeMarkup(overridden, 'SENSOR-EG-01')).toContain('Wärmemelder');
    expect(nodeMarkup(overridden, 'SENSOR-EG-02')).toContain('symbol-slot--placeholder');
  });

  it('ersetzt ein Port-Symbol durch einen „kein Symbol“-Platzhalter im Mini-Slot', () => {
    const overrides = new Map<string, string | null>([['port:UV-EG-01:F1', null]]);
    const html = render(elt, { overrides });
    expect(count(html, />TODO<\/text>/g)).toBe(1);
    expect(count(html, /symbol-slot--placeholder symbol-slot--mini/g)).toBe(1);
    expect(html).toContain('Kein Symbol zugewiesen: -F / MCB');
  });

  it('rendert Port-Details als Punkt oder ausgeblendet', () => {
    const dot = render(dotLayout, { portDetail: 'dot' });
    expect(count(dot, /class="port-dot-box"/g)).toBe(26);
    expect(count(dot, /class="port-box"/g)).toBe(0);
    expect(count(dot, /symbol-slot--mini/g)).toBe(0);
    expect(count(dot, /data-entity="edge"/g)).toBe(146);
    expect(dot).toContain('<rect class="port-dot-box" width="12" height="12" rx="6"/>');

    const hidden = render(hiddenLayout, { portDetail: 'hidden' });
    expect(count(hidden, /data-entity="port"/g)).toBe(0);
    expect(count(hidden, /data-entity="edge"/g)).toBe(146);
    expect(count(hidden, /edge-anchor/g)).toBeGreaterThan(0);
  });

  it('rendert zugeklappte Verteiler als Karte mit Aufklapp-Pfeil und Zähler', () => {
    const html = render(collapsedLayout);
    expect(count(html, /data-entity="node"/g)).toBe(113);
    expect(count(html, /data-entity="edge"/g)).toBe(111);
    expect(html).not.toContain('data-node-id="S-EG-01"');
    expect(html).toContain('collapse-toggle--expand');
    expect(html).toMatch(/data-action="toggle-collapse" data-node-id="UV-EG-01"/);
    expect(html).toContain('35 Elemente eingeklappt');
    expect(html).toContain('node-sub node-sub--collapsed');
  });

  it('zeigt das Schnittstellen-Overlay mit Geisterkarten und gestrichelten Kanten', () => {
    const html = render(eltOverlay);
    expect(count(html, /data-entity="node"/g)).toBe(150);
    expect(count(html, /class="diagram-node node-ghost /g)).toBe(2);
    expect(count(html, /data-entity="edge"/g)).toBe(148);
    expect(count(html, /kind-interface-overlay/g)).toBe(2);
    expect(count(html, /<g class="edge-label /g)).toBe(146);
    const ghost = nodeMarkup(html, 'BMZ-01');
    expect(ghost).toContain('node-ghost sys-GMA');
    expect(ghost).toContain('data-other-system="GMA"');
    expect(ghost).toContain('data-ghost="true"');
    expect(ghost).toContain('↗ GMA · EG.01');
    expect(ghost).not.toContain('interface-chip');
    expect(ghost).not.toContain('data-entity="port"');

    const gmaHtml = render(gmaOverlay);
    expect(count(gmaHtml, /class="diagram-node node-ghost /g)).toBe(1);
    expect(nodeMarkup(gmaHtml, 'HVP-01')).toContain('node-ghost sys-ELT');
    expect(count(gmaHtml, /kind-interface-overlay/g)).toBe(1);
    expect(count(gmaHtml, /data-entity="edge"/g)).toBe(42);
  });

  it('stellt geschlossene Ringe als Ringkette aus gleichwertigen Kanten dar', () => {
    const html = render(gma);
    expect(count(html, /data-entity="node"/g)).toBe(41);
    expect(count(html, /data-entity="edge"/g)).toBe(41);
    // Alle Ringketten-Kanten sind normale Kanten – keine Sonderklasse, kein
    // Rückleiter-Badge und keine hervorgehobene Linienstärke.
    expect(count(html, /class="diagram-edge sys-GMA kind-edge"/g)).toBe(41);
    expect(html).not.toContain('edge-ring');
    expect(html).not.toContain('ring-return');
    expect(html).not.toContain('edge-return-badge');
    expect(html).not.toContain('↺');
    expect(html).not.toContain('Rückleiter');
    expect(html).toContain('data-edge-id="K-541"');
    expect(html).toContain('K-541 · W-541 · GMA · data · Ring L1');
    expect(count(html, /<g class="edge-label /g)).toBe(41);
    // Ringknoten bleiben normale Gerätekarten ohne Ports.
    expect(count(html, /data-entity="port"/g)).toBe(0);
    expect(nodeMarkup(html, 'BMZ-01')).toContain('node-leaf sys-GMA');
  });

  it('integriert Z-01 in der HVP-Karte, wählbar und mit dem Zuklappen ausgeblendet', async () => {
    const selected = render(elt, { selection: { kind: 'node', nodeId: 'Z-01' } });
    expect(selected).toContain('class="embedded-node sys-ELT is-selected" data-entity="node" data-node-id="Z-01"');
    expect(count(selected, /is-selected/g)).toBe(1);

    const collapsedHvp = await computeDiagramLayout(
      project,
      options({ system: 'ELT', collapsed: new Set(['HVP-01']) }),
    );
    const collapsedHtml = render(collapsedHvp);
    expect(collapsedHtml).not.toContain('data-node-id="Z-01"');
    expect(collapsedHtml).not.toContain('class="embedded-node');
    expect(count(collapsedHtml, /data-entity="node"/g)).toBe(1);

    const filters = createDefaultFilters(project);
    filters.types.METER = false;
    const withoutMeter = await computeDiagramLayout(project, options({ system: 'ELT', filters }));
    expect(withoutMeter.nodes.map((node) => node.id)).not.toContain('Z-01');
    expect(render(withoutMeter)).not.toContain('data-node-id="Z-01"');

    const withoutSymbols = render(elt, { showSymbols: false });
    expect(withoutSymbols).not.toContain('symbol-slot');
    expect(withoutSymbols).toContain('data-node-id="Z-01"');
  });

  it('enthält keine externen Ressourcen-URLs', () => {
    const html = render();
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/xlink:href/);
  });

  it('escaped Projektdaten und Symbol-IDs in Markup und Tooltips', async () => {
    const evilProject: Project = {
      meta: { project: 'Evil', version: '2.0', updated_at: '2026-12-26' },
      spaces: [{ id: 'R1', kind: 'room', name: 'Raum 1', code: 'EG.01' }],
      nodes: [
        {
          id: 'X1',
          type: 'HVP',
          system: 'ELT',
          location_id: 'R1',
          tag: '=ELT+R1-A" onmouseover="alert(1)',
          name: '<script>alert("x")</script>',
          symbol: 'evil"><script>alert(1)</script>',
        },
        {
          id: 'X2',
          type: 'HVP',
          system: 'ELT',
          location_id: 'R1',
          tag: '=ELT+R1-B',
          name: 'Zwei & <b>',
          symbol: 'elt.hvp',
        },
      ] as ProjectNode[],
      edges: [
        {
          id: 'E1',
          from: 'X1',
          to: 'X2',
          system: 'ELT',
          cable_type: 'NYM-J 3x1.5',
          length_m: 1,
          tag: '<b onmouseover=alert(1)>X</b>',
        },
      ],
    };
    const evilLayout = await computeDiagramLayout(evilProject, {
      ...options(),
      filters: createDefaultFilters(evilProject),
    });
    const html = render(evilLayout);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain('" onmouseover="');
    expect(html).not.toMatch(/<b onmouseover/);
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).toContain('=ELT+R1-A&quot; onmouseover=&quot;alert(1)');
    expect(html).toContain('Zwei &amp; &lt;b&gt;');
    expect(html).toContain('&lt;b onmouseover=alert(1)&gt;X&lt;/b&gt;');
    expect(html).toContain('Symbol „evil&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;“ ist nicht im Manifest');
    expect(count(html, /<g class="symbol-slot symbol-slot--placeholder/g)).toBe(1);
    expect(count(html, /<text class="placeholder-todo"[^>]*>TODO<\/text>/g)).toBe(1);
  });
});

describe('SVG-Diagrammrenderer: Flächenansicht (aspect2d)', () => {
  let eltAspect: DiagramLayout;
  let gmaAspect: DiagramLayout;
  let gaAspect: DiagramLayout;
  let overlayAspect: DiagramLayout;
  let collapsedUvAspect: DiagramLayout;
  let collapsedHvpAspect: DiagramLayout;

  beforeAll(async () => {
    eltAspect = await computeDiagramLayout(project, options({ layoutMode: 'aspect2d' }));
    gmaAspect = await computeDiagramLayout(
      project,
      options({ layoutMode: 'aspect2d', system: 'GMA' }),
    );
    gaAspect = await computeDiagramLayout(
      project,
      options({ layoutMode: 'aspect2d', system: 'GA' }),
    );
    overlayAspect = await computeDiagramLayout(
      project,
      options({ layoutMode: 'aspect2d', showInterfaces: true }),
    );
    collapsedUvAspect = await computeDiagramLayout(
      project,
      options({ layoutMode: 'aspect2d', collapsed: new Set(['UV-EG-01']) }),
    );
    collapsedHvpAspect = await computeDiagramLayout(
      project,
      options({ layoutMode: 'aspect2d', collapsed: new Set(['HVP-01']) }),
    );
  });

  function render(layoutArg: DiagramLayout, patch: Partial<DiagramRenderOptions> = {}): string {
    return renderDiagramViewport({
      layout: layoutArg,
      definitions: resolveProjectDefinitions(project),
      resolved: null,
      manifestIndex,
      store,
      overrides: new Map(),
      selection: null,
      showSymbols: true,
      showEdgeLabels: true,
      portDetail: 'full',
      viewport: { x: 10, y: 20, scale: 0.5 },
      ...patch,
    });
  }

  function nodeMarkup(html: string, nodeId: string): string {
    const marker = `data-node-id="${nodeId}"`;
    let cursor = html.indexOf(marker);
    let found = -1;
    while (cursor !== -1) {
      const groupStart = html.lastIndexOf('<g class="diagram-node', cursor);
      if (groupStart !== -1 && cursor - groupStart < 320) {
        found = cursor;
        break;
      }
      cursor = html.indexOf(marker, cursor + 1);
    }
    expect(found, `Knoten ${nodeId} nicht im SVG`).toBeGreaterThanOrEqual(0);
    const start = html.lastIndexOf('<g class="diagram-node', found);
    const next = html.indexOf('<g class="diagram-node', found + 1);
    return html.slice(start, next === -1 ? undefined : next);
  }

  it('rendert alle ELT-Knoten als normale Karten mit Badge, Aufklapp-Schalter und Portleiste', () => {
    const html = render(eltAspect);
    expect(html).not.toContain('node-container');
    expect(html).not.toContain('container-card');
    expect(html).not.toContain('container-header');
    expect(html).not.toContain('container-badge');
    expect(html).not.toContain('class="layer-containers"');

    const layers = [
      'class="layer-edges"',
      'class="layer-edge-labels"',
      'class="layer-leaves"',
      'class="layer-ports"',
    ].map((marker) => html.indexOf(marker));
    expect(layers.every((index) => index >= 0)).toBe(true);
    expect([...layers].sort((a, b) => a - b)).toEqual(layers);

    // 147 eigenständige Karten + 1 integrierte Z-01-Zeile, keine Container.
    expect(count(html, /data-entity="node"/g)).toBe(148);
    expect(count(html, /class="diagram-node node-leaf /g)).toBe(147);
    expect(count(html, /class="embedded-node /g)).toBe(1);
    expect(count(html, /data-entity="port"/g)).toBe(26);
    expect(count(html, /data-entity="edge"/g)).toBe(146);
    expect(count(html, /<g class="edge-label /g)).toBe(146);

    // 25 Strukturkarten (HVP, 4 UV, 20 AD) tragen Badge + Toggle.
    expect(count(html, /class="structure-bar"/g)).toBe(25);
    expect(count(html, /class="structure-badge"/g)).toBe(25);
    expect(count(html, /class="collapse-toggle collapse-toggle--collapse"/g)).toBe(25);
    expect(count(html, /class="structure-bar"/g)).toBe(
      count(html, /node-leaf--structure/g),
    );
    expect(html).toContain('>147 Elemente</text>');
    expect(html).toContain('>35 Elemente</text>');
    expect(html).toContain('>6 Elemente</text>');

    const hvp = nodeMarkup(html, 'HVP-01');
    expect(hvp).toContain('class="diagram-node node-leaf node-leaf--structure sys-ELT"');
    expect(hvp).toContain('class="structure-badge-bg"');
    expect(hvp).toContain('>147 Elemente</text>');
    expect(hvp).toContain(
      'data-action="toggle-collapse" data-node-id="HVP-01"',
    );
    expect(hvp).toContain('data-interface-edge="K-401"');
    expect(hvp).toContain('data-interface-edge="K-402"');
    expect(hvp).toContain('class="embedded-node sys-ELT" data-entity="node" data-node-id="Z-01"');
    expect(hvp).toContain('Z-01 · Drehstromzähler');
    // Z-01 bleibt integrierte Zeile, keine eigene Karte.
    expect(html).not.toMatch(/class="diagram-node node-leaf[^"]*" data-entity="node" data-node-id="Z-01"/);

    const ad = nodeMarkup(html, 'AD-EG-01');
    expect(ad).toContain('node-leaf--structure');
    expect(ad).toContain('>6 Elemente</text>');
    expect(ad).not.toContain('embedded-node');

    const light = nodeMarkup(html, 'L-EG-01');
    expect(light).not.toContain('structure-bar');
    expect(light).not.toContain('collapse-toggle');
    expect(light).toContain('LIGHT · EG.01');

    // Ports stehen am unteren Kartenrand in eigener Ebene.
    expect(count(html, /data-entity="port" data-node-id="HVP-01"/g)).toBe(6);
    expect(count(html, /data-entity="port" data-node-id="UV-EG-01"/g)).toBe(5);

    // Labels: kollisionsfreie Vollannotationen + Tag-Pillen als Rückfall.
    const fullCount = eltAspect.edges.filter((edge) => edge.labelMode === 'full').length;
    const tagCount = eltAspect.edges.filter((edge) => edge.labelMode === 'tag').length;
    expect(fullCount).toBeGreaterThan(0);
    expect(tagCount).toBeGreaterThan(0);
    expect(count(html, /class="edge-label edge-label--full /g)).toBe(fullCount);
    expect(count(html, /class="edge-label edge-label--tag /g)).toBe(tagCount);
    expect(count(html, /class="edge-label-bg"/g)).toBe(146);
  });

  it('rendert den GMA-Ring mit BMZ-Strukturkarte und normalen Detektorkarten', () => {
    const html = render(gmaAspect);
    expect(html).not.toContain('node-container');
    expect(count(html, /data-entity="node"/g)).toBe(41);
    expect(count(html, /class="diagram-node node-leaf /g)).toBe(41);
    expect(count(html, /class="structure-bar"/g)).toBe(1);
    expect(count(html, /class="structure-badge"/g)).toBe(1);
    expect(count(html, /data-entity="edge"/g)).toBe(41);
    expect(count(html, /<g class="edge-label /g)).toBe(41);
    expect(count(html, /data-entity="port"/g)).toBe(0);

    const bmz = nodeMarkup(html, 'BMZ-01');
    expect(bmz).toContain('node-leaf--structure');
    expect(bmz).toContain('>40 Elemente</text>');
    expect(bmz).toContain('data-action="toggle-collapse" data-node-id="BMZ-01"');
    const detector = nodeMarkup(html, 'DET-EG-01');
    expect(detector).not.toContain('structure-bar');
    expect(detector).not.toContain('collapse-toggle');

    const fullCount = gmaAspect.edges.filter((edge) => edge.labelMode === 'full').length;
    const tagCount = gmaAspect.edges.filter((edge) => edge.labelMode === 'tag').length;
    expect(fullCount + tagCount).toBe(41);
    expect(count(html, /class="edge-label edge-label--full /g)).toBe(fullCount);
    expect(count(html, /class="edge-label edge-label--tag /g)).toBe(tagCount);
  });

  it('rendert GA mit DDC- und Controller-Strukturkarten ohne Containerrahmen', () => {
    const html = render(gaAspect);
    expect(html).not.toContain('node-container');
    expect(count(html, /data-entity="node"/g)).toBe(26);
    expect(count(html, /class="diagram-node node-leaf /g)).toBe(26);
    expect(count(html, /class="structure-bar"/g)).toBe(9);
    expect(count(html, /class="structure-badge"/g)).toBe(9);
    expect(count(html, /<g class="edge-label /g)).toBe(25);
    const ddc = nodeMarkup(html, 'DDC-01');
    expect(ddc).toContain('>25 Elemente</text>');
    expect(ddc).toContain('data-interface-edge="K-402"');
    expect(ddc).toContain('data-action="toggle-collapse" data-node-id="DDC-01"');
    expect(count(html, />2 Elemente<\/text>/g)).toBe(8);
    const sensor = nodeMarkup(html, 'SENSOR-EG-01');
    expect(sensor).not.toContain('structure-bar');
  });

  it('rendert das Schnittstellen-Overlay mit Geisterkarten in der Gruppe', () => {
    const html = render(overlayAspect);
    expect(count(html, /data-entity="node"/g)).toBe(150);
    expect(count(html, /class="diagram-node node-leaf /g)).toBe(147);
    expect(count(html, /class="diagram-node node-ghost /g)).toBe(2);
    expect(count(html, /data-entity="edge"/g)).toBe(148);
    expect(count(html, /kind-interface-overlay/g)).toBe(2);
    expect(count(html, /<g class="edge-label /g)).toBe(146);
    expect(count(html, /class="interface-group"/g)).toBe(1);
    expect(html).toContain('class="interface-group-card"');
    expect(html).toContain('>Schnittstellen</text>');
    const ghost = nodeMarkup(html, 'BMZ-01');
    expect(ghost).toContain('class="diagram-node node-ghost sys-GMA"');
    expect(ghost).toContain('data-ghost="true"');
    expect(ghost).not.toContain('structure-bar');
    expect(html).not.toContain('node-container');
  });

  it('zeigt zugeklappte Strukturkarten kompakt mit Aufklapp-Pfeil statt Badge', () => {
    const uvHtml = render(collapsedUvAspect);
    expect(uvHtml).not.toContain('data-node-id="S-EG-01"');
    // 5 AD unterhalb der UV verschwinden; UV zeigt eingeklappt keine
    // Struktur-Leiste, die übrigen Bereiche schon (1 HVP + 3 UV + 15 AD = 19).
    expect(count(uvHtml, /class="structure-bar"/g)).toBe(19);
    expect(count(uvHtml, /class="collapse-toggle collapse-toggle--expand"/g)).toBe(1);
    const uv = nodeMarkup(uvHtml, 'UV-EG-01');
    expect(uv).toContain('node-leaf--collapsed node-leaf--structure');
    expect(uv).toContain('35 Elemente eingeklappt');
    expect(uv).toContain('data-action="toggle-collapse" data-node-id="UV-EG-01"');
    expect(uv).not.toContain('structure-bar');
    expect(uv).not.toContain('structure-badge');

    const hvpHtml = render(collapsedHvpAspect);
    expect(count(hvpHtml, /data-entity="node"/g)).toBe(1);
    expect(count(hvpHtml, /class="diagram-node node-leaf /g)).toBe(1);
    expect(count(hvpHtml, /data-entity="port"/g)).toBe(6);
    expect(count(hvpHtml, /class="structure-bar"/g)).toBe(0);
    expect(count(hvpHtml, /class="embedded-node /g)).toBe(0);
    expect(hvpHtml).not.toContain('data-node-id="Z-01"');
    expect(hvpHtml).toContain('147 Elemente eingeklappt');
    expect(hvpHtml).toContain('collapse-toggle--expand');
    expect(hvpHtml).not.toContain('node-container');
  });
});

describe('SVG-Diagrammrenderer: Ortsansicht', () => {
  let ort: DiagramLayout;
  let ortCables: DiagramLayout;

  beforeAll(async () => {
    ort = await computeDiagramLayout(project, options({ viewMode: 'ort' }));
    ortCables = await computeDiagramLayout(project, options({ viewMode: 'ort', showCables: true }));
  });

  function render(layoutArg: DiagramLayout, patch: Partial<DiagramRenderOptions> = {}): string {
    return renderDiagramViewport({
      layout: layoutArg,
      definitions: resolveProjectDefinitions(project),
      resolved: null,
      manifestIndex,
      store,
      overrides: new Map(),
      selection: null,
      showSymbols: true,
      showEdgeLabels: true,
      portDetail: 'full',
      viewport: { x: 0, y: 0, scale: 1 },
      ...patch,
    });
  }

  it('rendert Gebäude, Geschosse, Räume und Gerätekarten ohne Kabel', () => {
    const html = render(ort);
    const layers = ['class="layer-containers"', 'class="layer-edges"', 'class="layer-leaves"'].map(
      (marker) => html.indexOf(marker),
    );
    expect(layers.every((index) => index >= 0)).toBe(true);
    expect([...layers].sort((a, b) => a - b)).toEqual(layers);
    expect(count(html, /data-entity="node"/g)).toBe(215);
    expect(count(html, /data-entity="edge"/g)).toBe(0);
    expect(count(html, /data-entity="port"/g)).toBe(0);
    expect(count(html, /<g class="edge-label /g)).toBe(0);
    expect(count(html, /class="ort-container ort-container--building"/g)).toBe(1);
    expect(count(html, /class="ort-container ort-container--floor"/g)).toBe(2);
    expect(count(html, /class="ort-container ort-container--room"/g)).toBe(40);
    expect(count(html, /class="diagram-node node-leaf node-ort-device /g)).toBe(215);
    expect(count(html, /ort-device-card/g)).toBe(215);
    expect(count(html, /class="node-ort-sys"/g)).toBe(215);
    expect(html).toContain('data-space-id="BLDG-01"');
    expect(html).toContain('data-space-id="EG-01"');
    expect(html).toContain('data-space-id="OG-20"');
    expect(html).toContain('Bürogebäude');
    expect(html).toContain('Technikraum EG');
    // Symbole der Ortsansicht: 52 Platzhalter (36 Rauchmelder + 16 Sensoren),
    // 163 Assets (148 ELT + BMZ + 4 Wärmemelder + DDC/SMGW + 8 Controller).
    expect(count(html, /<g class="symbol-slot symbol-slot--placeholder/g)).toBe(52);
    expect(count(html, /<g class="symbol-slot symbol-slot--asset/g)).toBe(163);
  });

  it('zeichnet Kabel nur bei aktiviertem Schalter, Schnittstellen gestrichelt', () => {
    const html = render(ortCables);
    expect(count(html, /data-entity="edge"/g)).toBe(214);
    expect(count(html, /class="diagram-edge sys-ELT kind-cable edge-cable"/g)).toBe(146);
    expect(count(html, /class="diagram-edge sys-GMA kind-cable edge-cable"/g)).toBe(41);
    expect(count(html, /class="diagram-edge sys-GA kind-cable edge-cable"/g)).toBe(25);
    expect(count(html, /kind-cable-interface/g)).toBe(2);
    expect(html).toContain('data-edge-id="K-401"');
    expect(html).toContain('data-edge-id="K-402"');
    expect(count(html, /<g class="edge-label /g)).toBe(0);
    // Kabel beeinflussen die Gerätegeometrie nicht.
    const nodeGeometry = (markup: string) => geometry(markup).filter((entry) => !entry.startsWith('e:'));
    expect(nodeGeometry(html)).toEqual(nodeGeometry(render(ort)));
  });

  it('markiert ausgewählte Geräte der Ortsansicht', () => {
    const html = render(ort, { selection: { kind: 'node', nodeId: 'S-EG-01' } });
    expect(count(html, /is-selected/g)).toBe(1);
    expect(html).toMatch(
      /class="diagram-node node-leaf node-ort-device sys-ELT is-selected" data-entity="node" data-node-id="S-EG-01"/,
    );
    expect(geometry(html)).toEqual(geometry(render(ort)));
  });
});

describe('Render-Hilfsfunktionen', () => {
  it('escaped HTML und Attribute', () => {
    expect(escapeHtml('<a href="x">&\'')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
    expect(escapeAttribute('a\nb\r"')).toBe('a&#10;b&#13;&quot;');
    expect(escapeHtml(null)).toBe('');
  });

  it('formatiert Koordinaten und Dezimalzahlen deterministisch', () => {
    expect(formatCoord(12.3456)).toBe('12.35');
    expect(formatCoord(Number.NaN)).toBe('0');
    expect(formatDecimal(12.5)).toBe('12,5');
    expect(formatDecimal(15, 2)).toBe('15');
  });

  it('akzeptiert ein Beispiel-Manifest mit 19 Symbolen', () => {
    const result = validateSymbolManifest(JSON.parse(readSampleManifestJson()) as unknown);
    expect(result.valid).toBe(true);
    expect((result.manifest as SymbolManifest).symbols).toHaveLength(19);
    expect(result.manifest?.symbols.filter((entry) => entry.status === 'missing').map((entry) => entry.id)).toEqual([
      'gma.smoke_detector',
      'ga.sensor',
    ]);
  });
});
