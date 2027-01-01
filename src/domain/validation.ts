import { ajv, mapAjvErrors } from './ajv';
import { formatBmkTag, resolveNodeBmk, type ResolvedNodeBmk } from './bmk';
import {
  expectedNodeClass,
  resolveNodeSymbol,
  resolveProjectDefinitions,
  type ResolvedProjectDefinitions,
} from './definitions';
import {
  en81346Table,
  getExpectedPortClass,
  isKnownEn81346Class,
  type En81346Table,
} from './en81346';
import { hasErrors, type ValidationIssue } from './issues';
import { normalizeProjectDocument } from './normalize';
import { parseProjectText, type SourceFormat } from './parse';
import projectSchema from './schemas/project.schema.json';
import {
  createSymbolIndex,
  type SymbolEntry,
  type SymbolManifest,
} from './symbols';
import { isInterfaceEdge } from './topology';
import type { Edge, Project, ProjectNode, Space, System } from './types';

const validateProjectSchema = ajv.compile<Project>(projectSchema);

export interface ProjectValidationOptions {
  manifest?: SymbolManifest;
  en81346Table?: En81346Table;
}

export interface ResolvedNodeInfo extends ResolvedNodeBmk {
  expectedClass: string | null;
}

export interface ProjectAnalysis {
  valid: boolean;
  project: Project | null;
  issues: ValidationIssue[];
  resolved: Record<string, ResolvedNodeInfo> | null;
}

function symbolActualClasses(
  symbolId: string | undefined,
  productCode: string | undefined,
  manifestIndex: Map<string, SymbolEntry>,
  table: En81346Table,
): string[] {
  const classes = new Set<string>();
  if (symbolId) {
    const entry = manifestIndex.get(symbolId);
    if (entry && isKnownEn81346Class(entry.en81346_class, table)) {
      classes.add(entry.en81346_class);
    }
  }
  if (productCode) {
    const prefix = productCode.trim().charAt(0).toUpperCase();
    if (prefix && isKnownEn81346Class(prefix, table)) {
      classes.add(prefix);
    }
  }
  return [...classes];
}

function validateSpaces(
  project: Project,
  issues: ValidationIssue[],
): { firstSpaceById: Map<string, Space>; spaceIndexById: Map<string, number> } {
  const firstSpaceById = new Map<string, Space>();
  const spaceIndexById = new Map<string, number>();

  project.spaces.forEach((space, index) => {
    if (firstSpaceById.has(space.id)) {
      issues.push({
        severity: 'error',
        code: 'E_DUPLICATE_SPACE_ID',
        message: `Raum-/Struktur-ID "${space.id}" ist mehrfach vergeben.`,
        path: `spaces[${index}].id`,
      });
    } else {
      firstSpaceById.set(space.id, space);
      spaceIndexById.set(space.id, index);
    }
  });

  project.spaces.forEach((space, index) => {
    const parentId = space.parent_id;
    if (space.kind === 'building') {
      if (parentId !== undefined) {
        issues.push({
          severity: 'error',
          code: 'E_SPACE_PARENT_KIND',
          message: `Gebäude "${space.id}" darf kein übergeordnetes Element haben.`,
          path: `spaces[${index}].parent_id`,
        });
      }
      return;
    }
    if (!parentId) {
      issues.push({
        severity: 'error',
        code: 'E_SPACE_PARENT_MISSING',
        message: `${space.kind === 'floor' ? 'Geschoss' : 'Raum'} "${space.id}" benötigt ein übergeordnetes Element.`,
        path: `spaces[${index}].parent_id`,
      });
      return;
    }
    if (parentId === space.id) {
      issues.push({
        severity: 'error',
        code: 'E_SPACE_CYCLE',
        message: `Struktur "${space.id}" kann nicht zugleich ihr eigener Elternknoten sein.`,
        path: `spaces[${index}].parent_id`,
      });
      return;
    }
    const parent = firstSpaceById.get(parentId);
    if (!parent) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_SPACE_PARENT',
        message: `Übergeordnete Struktur "${parentId}" von "${space.id}" existiert nicht.`,
        path: `spaces[${index}].parent_id`,
      });
      return;
    }
    const expectedKind = space.kind === 'floor' ? 'building' : 'floor';
    if (parent.kind !== expectedKind) {
      issues.push({
        severity: 'error',
        code: 'E_SPACE_PARENT_KIND',
        message: `${space.kind === 'floor' ? 'Geschoss' : 'Raum'} "${space.id}" muss unter einem ${expectedKind === 'building' ? 'Gebäude' : 'Geschoss'} hängen, nicht unter "${parent.id}" (${parent.kind}).`,
        path: `spaces[${index}].parent_id`,
      });
    }
  });

  // Zyklenschutz für die Raumhierarchie (defensiv, auch bei verletzten Kindregeln).
  const visitState = new Map<string, 0 | 1 | 2>();
  const reportedCycles = new Set<string>();
  const visitChain = (id: string): void => {
    visitState.set(id, 1);
    const parentId = firstSpaceById.get(id)?.parent_id;
    if (parentId && parentId !== id && firstSpaceById.has(parentId)) {
      const parentState = visitState.get(parentId) ?? 0;
      if (parentState === 0) {
        visitChain(parentId);
      } else if (parentState === 1) {
        const cycle = new Set<string>([parentId]);
        let current: string | undefined = id;
        while (current !== undefined && current !== parentId) {
          cycle.add(current);
          current = firstSpaceById.get(current)?.parent_id;
        }
        const canonical = [...cycle].sort().join('|');
        if (!reportedCycles.has(canonical)) {
          reportedCycles.add(canonical);
          const index = spaceIndexById.get(id) ?? 0;
          issues.push({
            severity: 'error',
            code: 'E_SPACE_CYCLE',
            message: `Zyklische Raumhierarchie erkannt: ${[...cycle].join(' → ')}.`,
            path: `spaces[${index}].parent_id`,
          });
        }
      }
    }
    visitState.set(id, 2);
  };
  for (const id of firstSpaceById.keys()) {
    if ((visitState.get(id) ?? 0) === 0) visitChain(id);
  }

  return { firstSpaceById, spaceIndexById };
}

/**
 * Versorgungs-/Leistungskanten für die Ring- und Zyklusprüfung: Kanten innerhalb
 * eines Gewerkes, die nicht reine Daten-/Sonstig-Verbindungen sind. Schnittstellen
 * zwischen Gewerken sind ausgenommen.
 */
function isSupplyEdge(edge: Edge, fromNode: ProjectNode, toNode: ProjectNode): boolean {
  if (edge.from === edge.to) return false;
  if (fromNode.system !== toNode.system) return false;
  if (edge.system !== fromNode.system) return false;
  return edge.role === undefined || edge.role === 'power' || edge.role === 'supply';
}

function validateRings(
  project: Project,
  firstNodeById: ReadonlyMap<string, ProjectNode>,
  issues: ValidationIssue[],
): void {
  const ringGroups = new Map<string, Array<{ edge: Edge; index: number }>>();
  project.edges.forEach((edge, index) => {
    if (!edge.ring_id) return;
    const group = ringGroups.get(edge.ring_id) ?? [];
    group.push({ edge, index });
    ringGroups.set(edge.ring_id, group);
  });

  for (const [ringId, group] of ringGroups) {
    const firstIndex = group[0]!.index;
    const firstEdge = group[0]!.edge;
    const reportInvalid = (message: string) => {
      issues.push({
        severity: 'error',
        code: 'E_RING_NOT_CLOSED',
        message,
        path: `edges[${firstIndex}].ring_id`,
        edgeId: firstEdge.id,
        ringId,
      });
    };

    const systems = new Set(group.map(({ edge }) => edge.system));
    if (systems.size > 1) {
      issues.push({
        severity: 'error',
        code: 'E_RING_SYSTEM_MISMATCH',
        message: `Ring "${ringId}" enthält Kanten unterschiedlicher Gewerke (${[...systems].join(', ')}).`,
        path: `edges[${firstIndex}].ring_id`,
        edgeId: firstEdge.id,
        ringId,
      });
      continue;
    }

    const degree = new Map<string, number>();
    const adjacency = new Map<string, string[]>();
    let endpointsOk = true;
    for (const { edge } of group) {
      const fromNode = firstNodeById.get(edge.from);
      const toNode = firstNodeById.get(edge.to);
      if (!fromNode || !toNode || edge.from === edge.to) {
        endpointsOk = false;
        continue;
      }
      degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
      degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
      const fromAdj = adjacency.get(edge.from) ?? [];
      fromAdj.push(edge.to);
      adjacency.set(edge.from, fromAdj);
      const toAdj = adjacency.get(edge.to) ?? [];
      toAdj.push(edge.from);
      adjacency.set(edge.to, toAdj);
    }
    if (!endpointsOk) continue;

    if (group.length < 2) {
      reportInvalid(`Ring "${ringId}" benötigt mindestens zwei Kanten.`);
      continue;
    }
    const badDegree = [...degree.entries()].filter(([, count]) => count !== 2);
    if (badDegree.length > 0) {
      reportInvalid(
        `Ring "${ringId}" ist nicht geschlossen: ${badDegree
          .map(([id, count]) => `"${id}" hat Grad ${count}`)
          .join(', ')} (erwartet: Grad 2).`,
      );
      continue;
    }

    // Zusammenhangstest der Ringknoten.
    const start = degree.keys().next().value as string;
    const seen = new Set<string>([start]);
    const queue = [start];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!seen.has(neighbor)) {
          seen.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    if (seen.size !== degree.size) {
      reportInvalid(
        `Ring "${ringId}" zerfällt in mehrere Teilringe (${seen.size} von ${degree.size} Betriebsmitteln zusammenhängend).`,
      );
      continue;
    }

    issues.push({
      severity: 'info',
      code: 'I_RING_VALID',
      message: `Ring "${ringId}" ist geschlossen: ${degree.size} Betriebsmittel, ${group.length} Kanten.`,
      path: `edges[${firstIndex}].ring_id`,
      edgeId: firstEdge.id,
      ringId,
    });
  }
}

/**
 * Warnt vor Versorgungszyklen, die nicht vollständig als Ring (`ring_id`)
 * gekennzeichnet sind. Daten-/Meshtopologien bleiben davon unberührt.
 */
function warnUnmarkedSupplyCycles(
  project: Project,
  firstNodeById: ReadonlyMap<string, ProjectNode>,
  issues: ValidationIssue[],
): void {
  interface SupplyEdgeRef {
    edge: Edge;
    index: number;
    from: string;
    to: string;
  }
  const bySystem = new Map<System, SupplyEdgeRef[]>();
  project.edges.forEach((edge, index) => {
    const fromNode = firstNodeById.get(edge.from);
    const toNode = firstNodeById.get(edge.to);
    if (!fromNode || !toNode || !isSupplyEdge(edge, fromNode, toNode)) return;
    const list = bySystem.get(fromNode.system) ?? [];
    list.push({ edge, index, from: edge.from, to: edge.to });
    bySystem.set(fromNode.system, list);
  });

  for (const [system, systemEdges] of bySystem) {
    // 2-Core iterativ berechnen: Knoten mit Grad < 2 entfernen.
    const incident = new Map<string, Set<number>>();
    const addIncident = (nodeId: string, edgeIdx: number) => {
      const set = incident.get(nodeId) ?? new Set<number>();
      set.add(edgeIdx);
      incident.set(nodeId, set);
    };
    systemEdges.forEach((ref, idx) => {
      addIncident(ref.from, idx);
      addIncident(ref.to, idx);
    });
    const removed = new Set<number>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const [nodeId, edgeIdxs] of incident) {
        const active = [...edgeIdxs].filter((idx) => !removed.has(idx));
        if (active.length > 0 && active.length < 2) {
          for (const idx of active) {
            removed.add(idx);
            changed = true;
          }
        }
        if (active.length === 0 && edgeIdxs.size > 0) {
          // bereits vollständig entfernt
          continue;
        }
        void nodeId;
      }
    }
    // Zusammenhangskomponenten der verbliebenen Kanten (2-Core).
    const remainingIdx = systemEdges.map((_, idx) => idx).filter((idx) => !removed.has(idx));
    if (remainingIdx.length === 0) continue;
    const nodeToRemaining = new Map<string, number[]>();
    for (const idx of remainingIdx) {
      const ref = systemEdges[idx]!;
      for (const nodeId of [ref.from, ref.to]) {
        const list = nodeToRemaining.get(nodeId) ?? [];
        list.push(idx);
        nodeToRemaining.set(nodeId, list);
      }
    }
    const visitedEdges = new Set<number>();
    for (const seed of remainingIdx) {
      if (visitedEdges.has(seed)) continue;
      const componentEdges: number[] = [];
      const componentNodes = new Set<string>();
      const stack = [seed];
      visitedEdges.add(seed);
      while (stack.length > 0) {
        const idx = stack.pop()!;
        componentEdges.push(idx);
        const ref = systemEdges[idx]!;
        componentNodes.add(ref.from);
        componentNodes.add(ref.to);
        for (const nodeId of [ref.from, ref.to]) {
          for (const nextIdx of nodeToRemaining.get(nodeId) ?? []) {
            if (!visitedEdges.has(nextIdx)) {
              visitedEdges.add(nextIdx);
              stack.push(nextIdx);
            }
          }
        }
      }
      if (componentEdges.every((idx) => systemEdges[idx]!.edge.ring_id)) continue;
      const unmarked = componentEdges.find((idx) => !systemEdges[idx]!.edge.ring_id);
      const firstRef = systemEdges[unmarked ?? componentEdges[0]!]!;
      issues.push({
        severity: 'warning',
        code: 'W_UNMARKED_CYCLE',
        message: `Nicht als Ring gekennzeichneter Versorgungszyklus im Gewerk ${system}: ${componentNodes.size} Betriebsmittel, ${componentEdges.length} Kanten (u. a. Kante "${firstRef.edge.id}").`,
        path: `edges[${firstRef.index}].ring_id`,
        edgeId: firstRef.edge.id,
      });
    }
  }
}

function validateDefinitions(
  project: Project,
  defs: ResolvedProjectDefinitions,
  issues: ValidationIssue[],
): void {
  const seenSystems = new Map<string, number>();
  (project.systems ?? []).forEach((entry, index) => {
    const first = seenSystems.get(entry.id);
    if (first !== undefined) {
      issues.push({
        severity: 'error',
        code: 'E_DUPLICATE_SYSTEM_ID',
        message: `Gewerks-ID "${entry.id}" ist mehrfach vergeben (u. a. in systems[${first}]).`,
        path: `systems[${index}].id`,
      });
    } else {
      seenSystems.set(entry.id, index);
    }
  });

  const seenTypes = new Map<string, number>();
  (project.node_types ?? []).forEach((entry, index) => {
    const first = seenTypes.get(entry.id);
    if (first !== undefined) {
      issues.push({
        severity: 'error',
        code: 'E_DUPLICATE_NODE_TYPE_ID',
        message: `Knotentyp-ID "${entry.id}" ist mehrfach vergeben (u. a. in node_types[${first}]).`,
        path: `node_types[${index}].id`,
      });
    } else {
      seenTypes.set(entry.id, index);
    }
    if (entry.en81346_class && !isKnownEn81346Class(entry.en81346_class)) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_EN_CLASS',
        message: `Knotentyp "${entry.id}" verweist auf die unbekannte EN-81346-Klasse "${entry.en81346_class}".`,
        path: `node_types[${index}].en81346_class`,
      });
    }
    const attributeKeys = new Set<string>();
    (entry.attribute_defs ?? []).forEach((attribute, attrIndex) => {
      if (attributeKeys.has(attribute.key)) {
        issues.push({
          severity: 'error',
          code: 'E_DUPLICATE_ATTRIBUTE_KEY',
          message: `Attributschlüssel "${attribute.key}" ist am Knotentyp "${entry.id}" mehrfach vergeben.`,
          path: `node_types[${index}].attribute_defs[${attrIndex}].key`,
        });
      }
      attributeKeys.add(attribute.key);
    });
  });

  project.nodes.forEach((node, index) => {
    if (!defs.systemById.has(node.system)) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_SYSTEM',
        message: `Knoten "${node.id}" verweist auf das nicht definierte Gewerk "${node.system}".`,
        path: `nodes[${index}].system`,
        nodeId: node.id,
      });
    }
    if (!defs.nodeTypeById.has(node.type)) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_NODE_TYPE',
        message: `Knoten "${node.id}" verweist auf den nicht definierten Knotentyp "${node.type}".`,
        path: `nodes[${index}].type`,
        nodeId: node.id,
      });
    }
  });

  project.edges.forEach((edge, index) => {
    if (!defs.systemById.has(edge.system)) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_SYSTEM',
        message: `Kante "${edge.id}" verweist auf das nicht definierte Gewerk "${edge.system}".`,
        path: `edges[${index}].system`,
        edgeId: edge.id,
      });
    }
  });
}

function validateSemantics(
  project: Project,
  options: ProjectValidationOptions,
  issues: ValidationIssue[],
): Record<string, ResolvedNodeInfo> {
  const table = options.en81346Table ?? en81346Table;
  const manifestIndex = options.manifest ? createSymbolIndex(options.manifest) : new Map();
  const defs = resolveProjectDefinitions(project);
  validateDefinitions(project, defs, issues);

  if (options.manifest) {
    (project.node_types ?? []).forEach((entry, index) => {
      const symbolId = entry.default_symbol?.trim();
      if (symbolId && !manifestIndex.has(symbolId)) {
        issues.push({
          severity: 'warning',
          code: 'W_SYMBOL_UNKNOWN',
          message: `Standardsymbol "${symbolId}" des Knotentyps "${entry.id}" ist nicht im Manifest enthalten; es wird ein Platzhalter gerendert.`,
          path: `node_types[${index}].default_symbol`,
          symbolId,
        });
      }
    });
  }

  const { firstSpaceById } = validateSpaces(project, issues);

  const firstNodeById = new Map<string, ProjectNode>();
  const nodeIndexById = new Map<string, number>();

  project.nodes.forEach((node, index) => {
    if (firstNodeById.has(node.id)) {
      issues.push({
        severity: 'error',
        code: 'E_DUPLICATE_NODE_ID',
        message: `Knoten-ID "${node.id}" ist mehrfach vergeben.`,
        path: `nodes[${index}].id`,
        nodeId: node.id,
      });
    } else {
      firstNodeById.set(node.id, node);
      nodeIndexById.set(node.id, index);
    }

    if (node.ports) {
      const portIds = new Set<string>();
      node.ports.forEach((port, portIndex) => {
        if (portIds.has(port.id)) {
          issues.push({
            severity: 'error',
            code: 'E_DUPLICATE_PORT_ID',
            message: `Port-ID "${port.id}" ist am Knoten "${node.id}" mehrfach vergeben.`,
            path: `nodes[${index}].ports[${portIndex}].id`,
            nodeId: node.id,
            portId: port.id,
          });
        } else {
          portIds.add(port.id);
        }
      });
    }
  });

  // Ortszuordnung, Parent-Referenzen und Zyklen
  for (const [index, node] of project.nodes.entries()) {
    const location = firstSpaceById.get(node.location_id);
    if (!location) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_LOCATION',
        message: `Ort "${node.location_id}" von "${node.id}" existiert nicht in spaces.`,
        path: `nodes[${index}].location_id`,
        nodeId: node.id,
      });
    } else if (location.kind !== 'room') {
      issues.push({
        severity: 'error',
        code: 'E_LOCATION_NOT_ROOM',
        message: `Ort "${node.location_id}" von "${node.id}" ist kein Raum (kind: ${location.kind}).`,
        path: `nodes[${index}].location_id`,
        nodeId: node.id,
      });
    }

    if (node.parent_id === undefined) continue;
    if (node.parent_id === node.id) {
      issues.push({
        severity: 'error',
        code: 'E_PARENT_CYCLE',
        message: `Knoten "${node.id}" kann nicht zugleich sein eigener Elternknoten sein.`,
        path: `nodes[${index}].parent_id`,
        nodeId: node.id,
      });
    } else {
      const parent = firstNodeById.get(node.parent_id);
      if (!parent) {
        issues.push({
          severity: 'error',
          code: 'E_UNKNOWN_PARENT',
          message: `Elternknoten "${node.parent_id}" von "${node.id}" existiert nicht.`,
          path: `nodes[${index}].parent_id`,
          nodeId: node.id,
        });
      } else if (parent.system !== node.system) {
        issues.push({
          severity: 'error',
          code: 'E_PARENT_SYSTEM_MISMATCH',
          message: `Übergeordneter Knoten "${node.parent_id}" gehört zum Gewerk ${parent.system}, Knoten "${node.id}" zu ${node.system}. Technische Baugruppen dürfen nur innerhalb desselben Gewerkes verschachtelt werden.`,
          path: `nodes[${index}].parent_id`,
          nodeId: node.id,
        });
      } else {
        const parentType = defs.nodeTypeById.get(parent.type);
        if (parentType && parentType.role !== 'distribution') {
          issues.push({
            severity: 'error',
            code: 'E_PARENT_ROLE',
            message: `Übergeordneter Knoten "${parent.id}" hat den Typ "${parent.type}" (Rolle field) und kann keine technischen Kinder tragen.`,
            path: `nodes[${index}].parent_id`,
            nodeId: node.id,
          });
        }
      }
    }
  }

  const visitState = new Map<string, 0 | 1 | 2>();
  const reportedCycles = new Set<string>();
  const visitParentChain = (id: string): void => {
    visitState.set(id, 1);
    const parentId = firstNodeById.get(id)?.parent_id;
    if (parentId && parentId !== id && firstNodeById.has(parentId)) {
      const parentState = visitState.get(parentId) ?? 0;
      if (parentState === 0) {
        visitParentChain(parentId);
      } else if (parentState === 1) {
        const cycle = new Set<string>([parentId]);
        let current: string | undefined = id;
        while (current !== undefined && current !== parentId) {
          cycle.add(current);
          current = firstNodeById.get(current)?.parent_id;
        }
        const canonical = [...cycle].sort().join('|');
        if (!reportedCycles.has(canonical)) {
          reportedCycles.add(canonical);
          const index = nodeIndexById.get(id) ?? 0;
          issues.push({
            severity: 'error',
            code: 'E_PARENT_CYCLE',
            message: `Zyklische parent_id-Hierarchie erkannt: ${[...cycle].join(' → ')}.`,
            path: `nodes[${index}].parent_id`,
            nodeId: id,
          });
        }
      }
    }
    visitState.set(id, 2);
  };
  for (const id of firstNodeById.keys()) {
    if ((visitState.get(id) ?? 0) === 0) {
      visitParentChain(id);
    }
  }

  // Kanten
  const edgeIds = new Set<string>();
  project.edges.forEach((edge, index) => {
    if (edgeIds.has(edge.id)) {
      issues.push({
        severity: 'error',
        code: 'E_DUPLICATE_EDGE_ID',
        message: `Kanten-ID "${edge.id}" ist mehrfach vergeben.`,
        path: `edges[${index}].id`,
        edgeId: edge.id,
      });
    } else {
      edgeIds.add(edge.id);
    }

    if (edge.from === edge.to) {
      issues.push({
        severity: 'error',
        code: 'E_EDGE_SELF_LOOP',
        message: `Kante "${edge.id}" verbindet Knoten "${edge.from}" mit sich selbst.`,
        path: `edges[${index}].to`,
        edgeId: edge.id,
      });
    }

    const fromNode = firstNodeById.get(edge.from);
    if (!fromNode) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_EDGE_NODE',
        message: `Startknoten "${edge.from}" der Kante "${edge.id}" existiert nicht.`,
        path: `edges[${index}].from`,
        edgeId: edge.id,
      });
    } else {
      if (edge.from_port && !fromNode.ports?.some((port) => port.id === edge.from_port)) {
        issues.push({
          severity: 'error',
          code: 'E_UNKNOWN_EDGE_PORT',
          message: `Port "${edge.from_port}" existiert nicht am Startknoten "${edge.from}" (Kante "${edge.id}").`,
          path: `edges[${index}].from_port`,
          edgeId: edge.id,
          nodeId: edge.from,
          portId: edge.from_port,
        });
      }
      if (edge.system !== fromNode.system) {
        issues.push({
          severity: 'error',
          code: 'E_EDGE_SYSTEM_MISMATCH',
          message: `Kante "${edge.id}" ist dem Gewerk ${edge.system} zugeordnet, Startknoten "${edge.from}" gehört aber zu ${fromNode.system}. Das Kabel gehört zum abgehenden Gewerk.`,
          path: `edges[${index}].system`,
          edgeId: edge.id,
        });
      }
    }

    const toNode = firstNodeById.get(edge.to);
    if (!toNode) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_EDGE_NODE',
        message: `Zielknoten "${edge.to}" der Kante "${edge.id}" existiert nicht.`,
        path: `edges[${index}].to`,
        edgeId: edge.id,
      });
    } else if (edge.to_port && !toNode.ports?.some((port) => port.id === edge.to_port)) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_EDGE_PORT',
        message: `Port "${edge.to_port}" existiert nicht am Zielknoten "${edge.to}" (Kante "${edge.id}").`,
        path: `edges[${index}].to_port`,
        edgeId: edge.id,
        nodeId: edge.to,
        portId: edge.to_port,
      });
    }

    if (fromNode && toNode && isInterfaceEdge(fromNode, toNode) && edge.role === undefined) {
      issues.push({
        severity: 'warning',
        code: 'W_INTERFACE_ROLE_MISSING',
        message: `Schnittstellenkante "${edge.id}" zwischen ${fromNode.system} und ${toNode.system} hat keine Rolle (z. B. role: supply).`,
        path: `edges[${index}].role`,
        edgeId: edge.id,
      });
    }
  });

  validateRings(project, firstNodeById, issues);
  warnUnmarkedSupplyCycles(project, firstNodeById, issues);

  // BMK/Tag-Auflösung und Qualitätswarnungen
  const entries = project.nodes.map((node, index) => {
    const resolved = resolveNodeBmk(node, firstSpaceById.get(node.location_id));
    const expectedClass = expectedNodeClass(defs, node.type);
    const effectiveSymbol = resolveNodeSymbol(node, defs);
    return { node, index, resolved, expectedClass, effectiveSymbol };
  });

  const resolved: Record<string, ResolvedNodeInfo> = {};
  for (const entry of entries) {
    if (!(entry.node.id in resolved)) {
      resolved[entry.node.id] = {
        ...entry.resolved,
        expectedClass: entry.expectedClass,
      };
    }
  }

  const tagGroups = new Map<string, typeof entries>();
  const bmkGroups = new Map<string, typeof entries>();
  for (const entry of entries) {
    const tag = entry.resolved.tag;
    const tagGroup = tagGroups.get(tag) ?? [];
    tagGroup.push(entry);
    tagGroups.set(tag, tagGroup);

    const bmkDesignation = formatBmkTag(entry.resolved.bmk);
    const bmkGroup = bmkGroups.get(bmkDesignation) ?? [];
    bmkGroup.push(entry);
    bmkGroups.set(bmkDesignation, bmkGroup);
  }

  for (const [tag, group] of tagGroups) {
    if (group.length < 2) continue;
    const first = group[0];
    for (const entry of group.slice(1)) {
      issues.push({
        severity: 'warning',
        code: 'W_DUPLICATE_TAG',
        message: `Tag "${tag}" ist mehrfach vergeben (u. a. bei "${first.node.id}").`,
        path: entry.node.tag ? `nodes[${entry.index}].tag` : `nodes[${entry.index}]`,
        nodeId: entry.node.id,
      });
    }
  }

  for (const [designation, group] of bmkGroups) {
    if (group.length < 2) continue;
    const first = group[0];
    for (const entry of group.slice(1)) {
      issues.push({
        severity: 'warning',
        code: 'W_DUPLICATE_BMK',
        message: `BMK "${designation}" ist mehrfach vergeben (u. a. bei "${first.node.id}").`,
        path: entry.node.bmk ? `nodes[${entry.index}].bmk` : `nodes[${entry.index}]`,
        nodeId: entry.node.id,
      });
    }
  }

  for (const entry of entries) {
    const { node, index, expectedClass, effectiveSymbol } = entry;
    if (expectedClass) {
      const actual = symbolActualClasses(effectiveSymbol.symbol ?? undefined, node.bmk?.product, manifestIndex, table);
      const mismatch = actual.find((letter) => letter !== expectedClass);
      if (mismatch) {
        issues.push({
          severity: 'warning',
          code: 'W_BMK_CLASS_MISMATCH',
          message: `BMK-Kennbuchstabe ${mismatch} passt nicht zum Knotentyp ${node.type} (erwartet: ${expectedClass}).`,
          path: `nodes[${index}]`,
          nodeId: node.id,
        });
      }
    }

    if (
      effectiveSymbol.source === 'override' &&
      effectiveSymbol.symbol &&
      options.manifest &&
      !manifestIndex.has(effectiveSymbol.symbol)
    ) {
      issues.push({
        severity: 'warning',
        code: 'W_SYMBOL_UNKNOWN',
        message: `Symbol-ID "${effectiveSymbol.symbol}" ist nicht im Manifest enthalten; es wird ein Platzhalter gerendert.`,
        path: `nodes[${index}].symbol`,
        nodeId: node.id,
        symbolId: effectiveSymbol.symbol,
      });
    }

    (node.ports ?? []).forEach((port, portIndex) => {
      const expectedPortClass = getExpectedPortClass(port.device_type, table);
      if (expectedPortClass) {
        const actual = symbolActualClasses(port.symbol, port.bmk_product, manifestIndex, table);
        const mismatch = actual.find((letter) => letter !== expectedPortClass);
        if (mismatch) {
          issues.push({
            severity: 'warning',
            code: 'W_BMK_CLASS_MISMATCH',
            message: `BMK-Kennbuchstabe ${mismatch} passt nicht zum Port-Gerätetyp ${port.device_type} (erwartet: ${expectedPortClass}).`,
            path: `nodes[${index}].ports[${portIndex}]`,
            nodeId: node.id,
            portId: port.id,
          });
        }
      }

      if (port.symbol && options.manifest && !manifestIndex.has(port.symbol)) {
        issues.push({
          severity: 'warning',
          code: 'W_SYMBOL_UNKNOWN',
          message: `Symbol-ID "${port.symbol}" ist nicht im Manifest enthalten; es wird ein Platzhalter gerendert.`,
          path: `nodes[${index}].ports[${portIndex}].symbol`,
          nodeId: node.id,
          portId: port.id,
          symbolId: port.symbol,
        });
      }
    });
  }

  return resolved;
}

export function validateProject(
  input: unknown,
  options: ProjectValidationOptions = {},
): ProjectAnalysis {
  const normalized = normalizeProjectDocument(input);
  const issues: ValidationIssue[] = [...normalized.issues];

  const schemaOk = validateProjectSchema(normalized.project);
  if (!schemaOk) {
    issues.push(...mapAjvErrors(validateProjectSchema.errors));
    return { valid: false, project: null, issues, resolved: null };
  }

  const project = normalized.project as Project;
  const resolved = validateSemantics(project, options, issues);
  const valid = !hasErrors(issues);

  return {
    valid,
    project: valid ? project : null,
    issues,
    resolved: valid ? resolved : null,
  };
}

export function analyzeProjectText(
  text: string,
  format: SourceFormat,
  options: ProjectValidationOptions = {},
): ProjectAnalysis {
  const parsed = parseProjectText(text, format);
  if (!parsed.ok) {
    return { valid: false, project: null, issues: parsed.issues, resolved: null };
  }
  return validateProject(parsed.value, options);
}
