import {
  expectedNodeClass,
  resolveNodeSymbol,
  resolveProjectDefinitions,
  type ResolvedProjectDefinitions,
} from './definitions';
import { getExpectedPortClass } from './en81346';
import type { ValidationIssue } from './issues';
import { buildSpaceIndex, spacePathLabel } from './spaces';
import {
  createSymbolIndex,
  isSafeSymbolPath,
  type SymbolManifest,
} from './symbols';
import { isInterfaceEdge } from './topology';
import type {
  Edge,
  NodeType,
  Project,
  ProjectNode,
  System,
} from './types';
import { validateProject, type ProjectValidationOptions } from './validation';

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function systemRank(defs: ResolvedProjectDefinitions, system: System): number {
  const index = defs.systems.findIndex((entry) => entry.id === system);
  return index >= 0 ? index : defs.systems.length;
}

function nodeTypeRank(defs: ResolvedProjectDefinitions, type: NodeType): number {
  const index = defs.nodeTypes.findIndex((entry) => entry.id === type);
  return index >= 0 ? index : defs.nodeTypes.length;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Kabelliste

export interface CableListRow {
  system: System;
  cableType: string;
  count: number;
  netLengthM: number;
  reserveLengthM: number;
  grossLengthM: number;
  ringEdgeCount: number;
  interfaceEdgeCount: number;
  edgeIds: string[];
}

export interface CableListTotals {
  count: number;
  netLengthM: number;
  reserveLengthM: number;
  grossLengthM: number;
  ringEdgeCount: number;
  interfaceEdgeCount: number;
}

export interface CableListReport {
  rows: CableListRow[];
  totals: CableListTotals;
}

/** Reservezuschlag einer Kante in Prozent (`attrs.reserve_pct`), sonst 0. */
export function edgeReservePct(edge: Edge): number {
  const value = finiteNumber(edge.attrs?.reserve_pct);
  return value !== null && value > 0 ? value : 0;
}

/**
 * Kabelliste: Summe `length_m` (netto und inkl. Reservezuschlag), gruppiert
 * nach `system` und `cable_type`, inklusive Ring- und Schnittstellenkennzeichnung.
 */
export function buildCableList(project: Project): CableListReport {
  const defs = resolveProjectDefinitions(project);
  const nodeById = new Map<string, ProjectNode>();
  for (const node of project.nodes) {
    if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  }

  interface Bucket {
    system: System;
    cableType: string;
    count: number;
    netLengthM: number;
    reserveLengthM: number;
    ringEdgeCount: number;
    interfaceEdgeCount: number;
    edgeIds: string[];
  }
  const buckets = new Map<string, Bucket>();
  const totals: CableListTotals = {
    count: 0,
    netLengthM: 0,
    reserveLengthM: 0,
    grossLengthM: 0,
    ringEdgeCount: 0,
    interfaceEdgeCount: 0,
  };

  for (const edge of project.edges) {
    const key = `${edge.system}\u0000${edge.cable_type}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        system: edge.system,
        cableType: edge.cable_type,
        count: 0,
        netLengthM: 0,
        reserveLengthM: 0,
        ringEdgeCount: 0,
        interfaceEdgeCount: 0,
        edgeIds: [],
      };
      buckets.set(key, bucket);
    }
    const length = finiteNumber(edge.length_m) ?? 0;
    const reserve = length * (edgeReservePct(edge) / 100);
    const isRing = Boolean(edge.ring_id);
    const isInterface = isInterfaceEdge(nodeById.get(edge.from), nodeById.get(edge.to));
    bucket.count += 1;
    bucket.netLengthM += length;
    bucket.reserveLengthM += reserve;
    if (isRing) bucket.ringEdgeCount += 1;
    if (isInterface) bucket.interfaceEdgeCount += 1;
    bucket.edgeIds.push(edge.id);
    totals.count += 1;
    totals.netLengthM += length;
    totals.reserveLengthM += reserve;
    if (isRing) totals.ringEdgeCount += 1;
    if (isInterface) totals.interfaceEdgeCount += 1;
  }
  totals.grossLengthM = totals.netLengthM + totals.reserveLengthM;

  const rows: CableListRow[] = [...buckets.values()]
    .map((bucket) => ({
      ...bucket,
      edgeIds: [...bucket.edgeIds].sort(cmpStr),
      grossLengthM: bucket.netLengthM + bucket.reserveLengthM,
    }))
    .sort(
      (a, b) =>
        systemRank(defs, a.system) - systemRank(defs, b.system) ||
        cmpStr(a.cableType, b.cableType),
    );

  return { rows, totals };
}

// ---------------------------------------------------------------------------
// Leistungsbilanz

export interface PowerBalanceRow {
  nodeId: string;
  name: string | null;
  type: NodeType;
  system: System;
  ownPowerW: number;
  aggregatePowerW: number;
  suppliedViaEdgeId: string | null;
  sourceNodeId: string | null;
  sourceSystem: System | null;
  isInterfaceFeed: boolean;
  isSupplyRoot: boolean;
  childCount: number;
}

export interface PowerBalanceReport {
  rows: PowerBalanceRow[];
  totalPowerW: number;
  rootCount: number;
}

function isPowerFlowEdge(edge: Edge): boolean {
  return edge.role === undefined || edge.role === 'power' || edge.role === 'supply';
}

function powerTypePriority(defs: ResolvedProjectDefinitions, type: NodeType): number {
  const def = defs.nodeTypeById.get(type);
  // Verteilende Typen zuerst, danach Feldgeräte in Definitionsreihenfolge.
  return def?.role === 'distribution' ? nodeTypeRank(defs, type) : 1000 + nodeTypeRank(defs, type);
}

/**
 * Leistungsbilanz: rekursive Summation von `power_w` entlang der
 * Versorgungsbäume (`power`/`supply`, inkl. Schnittstellenversorgung). Kandidaten
 * sind verteilende Typen (Rolle `distribution`), Knoten mit eigener Leistung
 * und Schnittstelleneinspeisungen. Zyklen werden deterministisch aufgelöst
 * (Rückkanten zählen nicht als Versorgungsfluss).
 */
export function buildPowerBalance(project: Project): PowerBalanceReport {
  const defs = resolveProjectDefinitions(project);
  const nodeById = new Map<string, ProjectNode>();
  for (const node of project.nodes) {
    if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  }

  const flowEdges = project.edges
    .filter((edge) => {
      if (!isPowerFlowEdge(edge) || edge.from === edge.to) return false;
      return nodeById.has(edge.from) && nodeById.has(edge.to);
    })
    .sort((a, b) => cmpStr(a.id, b.id));

  const outgoing = new Map<string, Edge[]>();
  const incoming = new Map<string, Edge[]>();
  for (const edge of flowEdges) {
    const out = outgoing.get(edge.from) ?? [];
    out.push(edge);
    outgoing.set(edge.from, out);
    const inc = incoming.get(edge.to) ?? [];
    inc.push(edge);
    incoming.set(edge.to, inc);
  }

  const ownPower = (node: ProjectNode): number => {
    const value = finiteNumber(node.power_w);
    return value !== null && value > 0 ? value : 0;
  };

  const aggregateMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const aggregate = (nodeId: string): number => {
    const cached = aggregateMemo.get(nodeId);
    if (cached !== undefined) return cached;
    if (visiting.has(nodeId)) return 0;
    const node = nodeById.get(nodeId);
    if (!node) return 0;
    visiting.add(nodeId);
    let sum = ownPower(node);
    for (const edge of outgoing.get(nodeId) ?? []) {
      if (visiting.has(edge.to)) continue;
      sum += aggregate(edge.to);
    }
    visiting.delete(nodeId);
    aggregateMemo.set(nodeId, sum);
    return sum;
  };

  const isRootCandidate = (node: ProjectNode): boolean => {
    const hasIncoming = (incoming.get(node.id)?.length ?? 0) > 0;
    const hasOutgoing = (outgoing.get(node.id)?.length ?? 0) > 0;
    return !hasIncoming && (ownPower(node) > 0 || hasOutgoing);
  };

  const rows: PowerBalanceRow[] = [];
  for (const node of nodeById.values()) {
    const out = outgoing.get(node.id) ?? [];
    const inc = incoming.get(node.id) ?? [];
    const interfaceFeed = inc.find((edge) => {
      const source = nodeById.get(edge.from);
      return Boolean(source && source.system !== node.system);
    });
    const isCandidate =
      ownPower(node) > 0 ||
      defs.nodeTypeById.get(node.type)?.role === 'distribution' ||
      Boolean(interfaceFeed);
    if (!isCandidate) continue;

    const supplyEdge = interfaceFeed ?? inc[0] ?? null;
    const source = supplyEdge ? nodeById.get(supplyEdge.from) : undefined;
    rows.push({
      nodeId: node.id,
      name: node.name?.trim() || null,
      type: node.type,
      system: node.system,
      ownPowerW: ownPower(node),
      aggregatePowerW: aggregate(node.id),
      suppliedViaEdgeId: supplyEdge?.id ?? null,
      sourceNodeId: source?.id ?? null,
      sourceSystem: source?.system ?? null,
      isInterfaceFeed: Boolean(interfaceFeed),
      isSupplyRoot: isRootCandidate(node),
      childCount: out.length,
    });
  }

  rows.sort(
    (a, b) =>
      systemRank(defs, a.system) - systemRank(defs, b.system) ||
      powerTypePriority(defs, a.type) - powerTypePriority(defs, b.type) ||
      cmpStr(a.nodeId, b.nodeId),
  );

  let totalPowerW = 0;
  let rootCount = 0;
  for (const node of nodeById.values()) {
    if (isRootCandidate(node)) {
      totalPowerW += aggregate(node.id);
      rootCount += 1;
    }
  }

  return { rows, totalPowerW, rootCount };
}

// ---------------------------------------------------------------------------
// Stückliste

export interface BomNodeRow {
  system: System;
  locationId: string;
  roomPath: string;
  type: NodeType;
  count: number;
}

export interface BomPortRow {
  system: System;
  locationId: string;
  roomPath: string;
  deviceType: string;
  count: number;
}

export interface BillOfMaterialsReport {
  nodes: BomNodeRow[];
  ports: BomPortRow[];
  nodeTotal: number;
  portTotal: number;
}

/**
 * Stückliste: Anzahl der Knoten (inkl. integrierter Komponenten) sowie der
 * Ports gruppiert nach `system`, Raum (`location_id`/`spaces`-Pfad) und
 * `type`/`device_type`.
 */
export function buildBillOfMaterials(project: Project): BillOfMaterialsReport {
  const defs = resolveProjectDefinitions(project);
  const spaceIndex = buildSpaceIndex(project.spaces);
  const roomPathOf = (locationId: string): string => {
    const space = spaceIndex.byId.get(locationId);
    return space ? spacePathLabel(space, spaceIndex.byId) : locationId;
  };

  const nodeCounts = new Map<string, BomNodeRow>();
  const portCounts = new Map<string, BomPortRow>();
  let nodeTotal = 0;
  let portTotal = 0;

  for (const node of project.nodes) {
    const roomPath = roomPathOf(node.location_id);
    const nodeKey = `${node.system}\u0000${node.location_id}\u0000${node.type}`;
    const existingNode = nodeCounts.get(nodeKey);
    if (existingNode) {
      existingNode.count += 1;
    } else {
      nodeCounts.set(nodeKey, {
        system: node.system,
        locationId: node.location_id,
        roomPath,
        type: node.type,
        count: 1,
      });
    }
    nodeTotal += 1;

    for (const port of node.ports ?? []) {
      const portKey = `${node.system}\u0000${node.location_id}\u0000${port.device_type}`;
      const existingPort = portCounts.get(portKey);
      if (existingPort) {
        existingPort.count += 1;
      } else {
        portCounts.set(portKey, {
          system: node.system,
          locationId: node.location_id,
          roomPath,
          deviceType: port.device_type,
          count: 1,
        });
      }
      portTotal += 1;
    }
  }

  const nodes = [...nodeCounts.values()].sort(
    (a, b) =>
      systemRank(defs, a.system) - systemRank(defs, b.system) ||
      cmpStr(a.roomPath, b.roomPath) ||
      cmpStr(a.locationId, b.locationId) ||
      cmpStr(a.type, b.type),
  );
  const ports = [...portCounts.values()].sort(
    (a, b) =>
      systemRank(defs, a.system) - systemRank(defs, b.system) ||
      cmpStr(a.roomPath, b.roomPath) ||
      cmpStr(a.locationId, b.locationId) ||
      cmpStr(a.deviceType, b.deviceType),
  );

  return { nodes, ports, nodeTotal, portTotal };
}

// ---------------------------------------------------------------------------
// Missing-Symbols-Report

export type MissingSymbolReason =
  | 'unassigned'
  | 'unknown-symbol'
  | 'manifest-missing'
  | 'file-not-loaded';

export interface MissingSymbolUsage {
  kind: 'node' | 'port';
  nodeId: string;
  portId?: string;
  system: System;
  expectedClass: string | null;
}

export interface MissingSymbolRow {
  key: string;
  symbolId: string | null;
  reason: MissingSymbolReason;
  label: string;
  en81346Class: string | null;
  normRef: string | null;
  usageCount: number;
  usages: MissingSymbolUsage[];
}

export interface MissingSymbolsReport {
  rows: MissingSymbolRow[];
  totalUsages: number;
}

export interface MissingSymbolsOptions {
  /**
   * Tatsächlich geladene Symbol-Assets. Ist diese Menge gesetzt, gelten im
   * Manifest vorhandene, aber nicht ladbare Symbole ebenfalls als fehlend
   * (der Canvas zeigt dafür einen Platzhalter).
   */
  loadedSymbolIds?: ReadonlySet<string>;
}

/**
 * Missing-Symbols-Report: alle im Projekt genutzten Knoten und Ports, deren
 * Symbol auf einen Platzhalter fällt – gruppiert nach Symbol-ID mit
 * `en81346_class`, `norm_ref` und Verwendungszähler.
 */
export function buildMissingSymbolsReport(
  project: Project,
  manifest: SymbolManifest | null,
  options: MissingSymbolsOptions = {},
): MissingSymbolsReport {
  const defs = resolveProjectDefinitions(project);
  const manifestIndex = manifest ? createSymbolIndex(manifest) : new Map();
  const loaded = options.loadedSymbolIds;
  const rows = new Map<string, MissingSymbolRow>();
  let totalUsages = 0;

  const addUsage = (
    symbolId: string | null,
    usage: MissingSymbolUsage,
  ): void => {
    const entry = symbolId ? manifestIndex.get(symbolId) : undefined;
    let reason: MissingSymbolReason | null = null;
    if (!symbolId) {
      reason = 'unassigned';
    } else if (!entry) {
      reason = 'unknown-symbol';
    } else if (entry.status !== 'present' || !entry.file || !isSafeSymbolPath(entry.file)) {
      reason = 'manifest-missing';
    } else if (loaded && !loaded.has(symbolId)) {
      reason = 'file-not-loaded';
    }
    if (!reason) return;

    const classKey = symbolId ? '' : (usage.expectedClass ?? '?');
    const key = `${symbolId ?? '\u0000'}\u0001${reason}\u0001${classKey}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        key,
        symbolId,
        reason,
        label: symbolId
          ? (entry?.label ?? symbolId)
          : '(kein Symbol zugewiesen)',
        en81346Class: symbolId
          ? (entry?.en81346_class ?? null)
          : usage.expectedClass,
        normRef: symbolId ? (entry?.norm_ref ?? null) : null,
        usageCount: 0,
        usages: [],
      };
      rows.set(key, row);
    }
    row.usageCount += 1;
    row.usages.push(usage);
    totalUsages += 1;
  };

  for (const node of project.nodes) {
    const expectedClass = expectedNodeClass(defs, node.type);
    const nodeSymbol = resolveNodeSymbol(node, defs).symbol;
    addUsage(nodeSymbol, {
      kind: 'node',
      nodeId: node.id,
      system: node.system,
      expectedClass,
    });
    for (const port of node.ports ?? []) {
      const portSymbol = port.symbol?.trim() ? port.symbol.trim() : null;
      addUsage(portSymbol, {
        kind: 'port',
        nodeId: node.id,
        portId: port.id,
        system: node.system,
        expectedClass: getExpectedPortClass(port.device_type),
      });
    }
  }

  const sorted = [...rows.values()].sort((a, b) => {
    if (a.symbolId !== b.symbolId) {
      if (a.symbolId === null) return 1;
      if (b.symbolId === null) return -1;
      return cmpStr(a.symbolId, b.symbolId);
    }
    return (
      cmpStr(a.reason, b.reason) ||
      cmpStr(a.en81346Class ?? '', b.en81346Class ?? '')
    );
  });
  for (const row of sorted) {
    row.usages.sort(
      (a, b) =>
        cmpStr(a.nodeId, b.nodeId) ||
        cmpStr(a.kind, b.kind) ||
        cmpStr(a.portId ?? '', b.portId ?? ''),
    );
  }

  return { rows: sorted, totalUsages };
}

// ---------------------------------------------------------------------------
// Qualitäts-Checks (IDS-light)

export type QualityCategoryId =
  | 'duplicates'
  | 'class-mismatch'
  | 'orphan-edges'
  | 'required-attributes'
  | 'room-system-conflicts'
  | 'cycles'
  | 'rings'
  | 'other';

export interface QualityCheckCategory {
  id: QualityCategoryId;
  label: string;
  description: string;
  issues: ValidationIssue[];
  passed: boolean;
}

export interface QualityChecksReport {
  categories: QualityCheckCategory[];
  totalIssues: number;
  /** Alle Befunde in Prüfreihenfolge (ohne den Info-Befund gültiger Ringe). */
  issues: ValidationIssue[];
}

const QUALITY_CATEGORIES: Array<Omit<QualityCheckCategory, 'issues' | 'passed'>> = [
  {
    id: 'duplicates',
    label: 'Doppelte Tags & BMKs',
    description: 'Tag oder BMK ist mehrfach vergeben.',
  },
  {
    id: 'class-mismatch',
    label: 'BMK-Kennbuchstabe vs. Typ',
    description: 'Kennbuchstabe passt nicht zum Knotentyp oder Port-Gerätetyp.',
  },
  {
    id: 'orphan-edges',
    label: 'Verwaiste Kanten',
    description: 'Kante zeigt auf fehlende Knoten/Ports oder auf sich selbst.',
  },
  {
    id: 'required-attributes',
    label: 'Pflichtattribute & Schema',
    description: 'Pflichtfelder fehlen oder Werte verletzen das Schema.',
  },
  {
    id: 'room-system-conflicts',
    label: 'Raum- & Systemkonflikte',
    description: 'Raumzuordnung, Gewerkszuordnung oder Raumhierarchie widersprüchlich.',
  },
  {
    id: 'cycles',
    label: 'Unmarkierte Zyklen',
    description: 'Versorgungszyklus ohne Ringkennzeichnung oder zyklische Hierarchie.',
  },
  {
    id: 'rings',
    label: 'Fehlerhafte Ringe',
    description: 'Ring nicht geschlossen, Grad ≠ 2 oder Systemkonflikt.',
  },
  {
    id: 'other',
    label: 'Weitere Befunde',
    description: 'Sonstige Prüfhinweise aus der Validierung.',
  },
];

function qualityCategoryOf(issue: ValidationIssue): QualityCategoryId {
  switch (issue.code) {
    case 'W_DUPLICATE_TAG':
    case 'W_DUPLICATE_BMK':
      return 'duplicates';
    case 'W_BMK_CLASS_MISMATCH':
      return 'class-mismatch';
    case 'E_UNKNOWN_EDGE_NODE':
    case 'E_UNKNOWN_EDGE_PORT':
    case 'E_EDGE_SELF_LOOP':
      return 'orphan-edges';
    case 'E_UNKNOWN_LOCATION':
    case 'E_LOCATION_NOT_ROOM':
    case 'E_EDGE_SYSTEM_MISMATCH':
    case 'E_PARENT_SYSTEM_MISMATCH':
    case 'E_PARENT_ROLE':
    case 'E_UNKNOWN_SYSTEM':
    case 'E_UNKNOWN_NODE_TYPE':
    case 'E_UNKNOWN_PARENT':
    case 'E_UNKNOWN_SPACE_PARENT':
    case 'E_SPACE_PARENT_KIND':
    case 'E_SPACE_PARENT_MISSING':
      return 'room-system-conflicts';
    case 'E_PARENT_CYCLE':
    case 'E_SPACE_CYCLE':
    case 'W_UNMARKED_CYCLE':
      return 'cycles';
    case 'E_RING_NOT_CLOSED':
    case 'E_RING_SYSTEM_MISMATCH':
      return 'rings';
    default:
      if (issue.code.startsWith('SCHEMA_')) return 'required-attributes';
      return 'other';
  }
}

/**
 * IDS-light-Qualitätsprüfung: bündelt die vorhandenen Schema-/Semantikbefunde
 * in feste Prüfkategorien (doppelte Tags/BMKs, BMK-Kennbuchstabe, verwaiste
 * Kanten, Pflichtattribute, Raum-/Systemkonflikte, unmarkierte Zyklen,
 * fehlerhafte Ringe).
 */
export function buildIdsLightChecks(
  project: Project,
  options: ProjectValidationOptions = {},
): QualityChecksReport {
  const analysis = validateProject(project, options);
  const skippedInfoCodes = new Set(['I_RING_VALID']);
  const issues = analysis.issues.filter((issue) => !skippedInfoCodes.has(issue.code));
  const grouped = new Map<QualityCategoryId, ValidationIssue[]>();
  for (const category of QUALITY_CATEGORIES) grouped.set(category.id, []);
  for (const issue of issues) {
    const category = qualityCategoryOf(issue);
    grouped.get(category)!.push(issue);
  }
  const categories: QualityCheckCategory[] = QUALITY_CATEGORIES.map((category) => {
    const list = grouped.get(category.id) ?? [];
    return {
      ...category,
      issues: list,
      passed: list.length === 0,
    };
  });
  return {
    categories,
    totalIssues: issues.length,
    issues,
  };
}

// ---------------------------------------------------------------------------
// Serialisierung

/** Deterministische JSON-Fassung des Manifests für den Download. */
export function serializeManifest(manifest: SymbolManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
