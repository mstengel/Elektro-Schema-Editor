import type { Edge, ProjectNode } from './types';

export function buildNodeIndex(nodes: readonly ProjectNode[]): Map<string, ProjectNode> {
  const index = new Map<string, ProjectNode>();
  for (const node of nodes) {
    if (!index.has(node.id)) index.set(node.id, node);
  }
  return index;
}

/**
 * Eine Kante zwischen zwei verschiedenen Gewerken ist eine Schnittstelle
 * (z. B. ELT-Versorgungskabel zum BMZ im Gewerk GMA). Die Kante selbst läuft
 * im System des abgehenden Knotens.
 */
export function isInterfaceEdge(
  fromNode: ProjectNode | undefined,
  toNode: ProjectNode | undefined,
): boolean {
  return Boolean(fromNode && toNode && fromNode.system !== toNode.system);
}

export function edgeIsInterface(
  edge: Edge,
  nodeIndex: ReadonlyMap<string, ProjectNode>,
): boolean {
  return isInterfaceEdge(nodeIndex.get(edge.from), nodeIndex.get(edge.to));
}
