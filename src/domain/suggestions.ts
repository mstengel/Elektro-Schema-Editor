import { resolveNodeSymbol, resolveProjectDefinitions } from './definitions';
import type { ValidationIssue } from './issues';
import type { NodeType, Project, System } from './types';

export interface DeviceSuggestion {
  key: string;
  type: NodeType;
  system: System;
  symbol?: string;
  count: number;
  /** Häufigster Gerätename der Gruppe (nur Anzeige). */
  sampleName?: string;
}

/**
 * Leitet Geräte-Vorschläge aus den im Projekt vorhandenen Knoten ab
 * (Kombination aus Typ, Gewerk und Symbol) – keine feste Betriebsmittelliste.
 */
export function deriveDeviceSuggestions(project: Project, limit = 12): DeviceSuggestion[] {
  const groups = new Map<string, { suggestion: DeviceSuggestion; names: Map<string, number> }>();
  const defs = resolveProjectDefinitions(project);
  for (const node of project.nodes) {
    const symbol = resolveNodeSymbol(node, defs).symbol ?? '';
    const key = `${node.type}|${node.system}|${symbol}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        suggestion: {
          key,
          type: node.type,
          system: node.system,
          ...(symbol ? { symbol } : {}),
          count: 0,
        },
        names: new Map(),
      };
      groups.set(key, group);
    }
    group.suggestion.count += 1;
    if (node.name) group.names.set(node.name, (group.names.get(node.name) ?? 0) + 1);
  }
  const list = [...groups.values()].map(({ suggestion, names }) => {
    let sampleName: string | undefined;
    let best = 0;
    for (const [name, count] of names) {
      if (count > best) {
        best = count;
        sampleName = name;
      }
    }
    return sampleName ? { ...suggestion, sampleName } : suggestion;
  });
  list.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type) || a.system.localeCompare(b.system));
  return list.slice(0, limit);
}

/**
 * Häufigste vorhandene Symbolzuordnung eines Typs (für „Nach Typ anlegen“).
 */
export function mostCommonSymbolForType(project: Project, type: NodeType): string | undefined {
  const counts = new Map<string, number>();
  const defs = resolveProjectDefinitions(project);
  for (const node of project.nodes) {
    if (node.type !== type) continue;
    const symbol = resolveNodeSymbol(node, defs).symbol;
    if (symbol) counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestCount = 0;
  for (const [symbol, count] of counts) {
    if (count > bestCount) {
      best = symbol;
      bestCount = count;
    }
  }
  return best;
}

/** Im Projekt verwendete Kabeltypen, häufigste zuerst; Freitext bleibt möglich. */
export function suggestCableTypes(project: Project): string[] {
  const counts = new Map<string, number>();
  for (const edge of project.edges) {
    const value = edge.cable_type?.trim();
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value]) => value);
}

export function suggestNames(project: Project, type?: NodeType): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const node of project.nodes) {
    if (type && node.type !== type) continue;
    if (node.name && !seen.has(node.name)) {
      seen.add(node.name);
      result.push(node.name);
    }
    if (result.length >= 20) break;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Befunde → Objekte/Felder

export type SelectionTarget =
  | { kind: 'node'; id: string; field?: string }
  | { kind: 'space'; id: string; field?: string }
  | { kind: 'edge'; id: string; field?: string }
  | { kind: 'port'; nodeId: string; portId: string; field?: string };

function fieldFromPath(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const parts = path.split('.').filter((part) => !/^\[?\d+\]?$/.test(part) && !part.includes('['));
  const segment = path.split('.').pop() ?? '';
  const match = /^(.*?)(?:\[\d+\])?$/.exec(segment);
  void parts;
  const cleaned = match?.[1]?.replace(/\[\d+\]/g, '') ?? '';
  if (!cleaned) return undefined;
  return cleaned;
}

function targetFromPath(project: Project | null, path: string | undefined): SelectionTarget | null {
  if (!path || !project) return null;
  const field = fieldFromPath(path);
  const nodeMatch = /^nodes\[(\d+)\](?:\.(.+))?$/.exec(path);
  if (nodeMatch) {
    const node = project.nodes[Number(nodeMatch[1])];
    if (!node) return null;
    const rest = nodeMatch[2] ?? '';
    const portMatch = /^ports\[(\d+)\]/.exec(rest);
    if (portMatch) {
      const port = node.ports?.[Number(portMatch[1])];
      if (port) return { kind: 'port', nodeId: node.id, portId: port.id, field };
    }
    return { kind: 'node', id: node.id, field };
  }
  const edgeMatch = /^edges\[(\d+)\]/.exec(path);
  if (edgeMatch) {
    const edge = project.edges[Number(edgeMatch[1])];
    return edge ? { kind: 'edge', id: edge.id, field } : null;
  }
  const spaceMatch = /^spaces\[(\d+)\]/.exec(path);
  if (spaceMatch) {
    const space = project.spaces[Number(spaceMatch[1])];
    return space ? { kind: 'space', id: space.id, field } : null;
  }
  return null;
}

/**
 * Ordnet einen Validierungsbefund dem betroffenen Objekt (und möglichst dem
 * Feld) im Projekt zu, damit die Workbench direkt dorthin springen kann.
 */
export function resolveIssueTarget(issue: ValidationIssue, project: Project | null): SelectionTarget | null {
  if (issue.nodeId && issue.portId) {
    return { kind: 'port', nodeId: issue.nodeId, portId: issue.portId, field: fieldFromPath(issue.path) };
  }
  if (issue.nodeId) {
    return { kind: 'node', id: issue.nodeId, field: fieldFromPath(issue.path) };
  }
  if (issue.edgeId) return { kind: 'edge', id: issue.edgeId, field: fieldFromPath(issue.path) };
  const byPath = targetFromPath(project, issue.path);
  if (byPath) return byPath;
  if (!project) return null;
  if (issue.symbolId) {
    const defs = resolveProjectDefinitions(project);
    const node = project.nodes.find((entry) => resolveNodeSymbol(entry, defs).symbol === issue.symbolId);
    if (node) return { kind: 'node', id: node.id, field: 'symbol' };
    for (const entry of project.nodes) {
      const port = (entry.ports ?? []).find((candidate) => candidate.symbol === issue.symbolId);
      if (port) return { kind: 'port', nodeId: entry.id, portId: port.id, field: 'symbol' };
    }
  }
  if (issue.ringId) {
    const edge = project.edges.find((entry) => entry.ring_id === issue.ringId);
    if (edge) return { kind: 'edge', id: edge.id, field: 'ring_id' };
  }
  if (issue.portId) {
    for (const node of project.nodes) {
      if ((node.ports ?? []).some((port) => port.id === issue.portId)) {
        return { kind: 'port', nodeId: node.id, portId: issue.portId, field: fieldFromPath(issue.path) };
      }
    }
  }
  return null;
}

export function targetKey(target: SelectionTarget): string {
  if (target.kind === 'port') return `port:${target.nodeId}:${target.portId}`;
  return `${target.kind}:${target.id}`;
}

/** Anzahl Befunde je Objekt (für Badges in Bäumen/Listen). */
export function issueCountsByTarget(issues: readonly ValidationIssue[], project: Project | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    if (issue.severity === 'info') continue;
    const target = resolveIssueTarget(issue, project);
    if (!target) continue;
    const key = targetKey(target);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
