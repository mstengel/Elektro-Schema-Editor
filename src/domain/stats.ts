import { buildNodeIndex, edgeIsInterface } from './topology';
import { SYSTEMS, type Project, type System } from './types';

export interface ProjectStats {
  nodeCount: number;
  edgeCount: number;
  portCount: number;
  spaceCount: number;
  roomCount: number;
  rootCount: number;
  ringCount: number;
  interfaceEdgeCount: number;
  nodesBySystem: Record<System, number>;
  edgesBySystem: Record<System, number>;
}

function emptySystemCounts(): Record<System, number> {
  return Object.fromEntries(SYSTEMS.map((system) => [system, 0])) as Record<System, number>;
}

export function computeProjectStats(project: Project): ProjectStats {
  const nodesBySystem = emptySystemCounts();
  const edgesBySystem = emptySystemCounts();
  const nodeIndex = buildNodeIndex(project.nodes);
  let portCount = 0;
  let rootCount = 0;
  let roomCount = 0;
  let interfaceEdgeCount = 0;
  const ringIds = new Set<string>();

  for (const space of project.spaces) {
    if (space.kind === 'room') roomCount += 1;
  }
  for (const node of project.nodes) {
    nodesBySystem[node.system] += 1;
    portCount += node.ports?.length ?? 0;
    if (!node.parent_id) rootCount += 1;
  }
  for (const edge of project.edges) {
    edgesBySystem[edge.system] += 1;
    if (edge.ring_id) ringIds.add(edge.ring_id);
    if (edgeIsInterface(edge, nodeIndex)) interfaceEdgeCount += 1;
  }

  return {
    nodeCount: project.nodes.length,
    edgeCount: project.edges.length,
    portCount,
    spaceCount: project.spaces.length,
    roomCount,
    rootCount,
    ringCount: ringIds.size,
    interfaceEdgeCount,
    nodesBySystem,
    edgesBySystem,
  };
}
