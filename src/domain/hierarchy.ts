import type { Project, ProjectNode, Space } from './types';
import { buildSpaceIndex } from './spaces';

export interface ProjectTreeNode {
  node: ProjectNode;
  depth: number;
  children: ProjectTreeNode[];
}

export interface SpaceTreeNode {
  space: Space;
  depth: number;
  children: SpaceTreeNode[];
}

/**
 * Baut den Hierarchiebaum der räumlichen Struktur (`spaces`) aus `parent_id`.
 * Reihenfolge: Gebäude → Geschoss → Raum gemäß den Kindern.
 */
export function buildSpaceTree(spaces: readonly Space[]): SpaceTreeNode[] {
  const index = buildSpaceIndex(spaces);
  const known = new Set(index.byId.keys());
  const build = (space: Space, depth: number, seen: Set<string>): SpaceTreeNode => {
    const nextSeen = new Set(seen);
    nextSeen.add(space.id);
    const children = (index.childrenByParent.get(space.id) ?? [])
      .filter((child) => !seen.has(child.id))
      .map((child) => build(child, depth + 1, nextSeen));
    return { space, depth, children };
  };
  // Wurzeln zuerst: Gebäude, dann verwaiste Strukturen (defensiv).
  const rootIds = new Set(index.roots.map((space) => space.id));
  for (const space of index.byId.values()) {
    if (!rootIds.has(space.id) && space.parent_id && !known.has(space.parent_id)) {
      rootIds.add(space.id);
      index.roots.push(space);
    }
  }
  return index.roots.map((root) => build(root, 0, new Set()));
}

/**
 * Baut technische Hierarchiebäume aus `parent_id`. `parent_id` ist eine
 * Baugruppen-Zuordnung innerhalb desselben Gewerkes; ohne `system`-Filter
 * werden systemfremde oder fehlende Eltern als Wurzel behandelt.
 */
export function buildNodeTree(project: Project, system?: string): ProjectTreeNode[] {
  const nodeById = new Map<string, ProjectNode>();
  for (const node of project.nodes) {
    if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  }
  const pool = project.nodes.filter((node) => system === undefined || node.system === system);

  const childrenByParent = new Map<string, ProjectNode[]>();
  const roots: ProjectNode[] = [];
  for (const node of pool) {
    const parent = node.parent_id ? nodeById.get(node.parent_id) : undefined;
    if (
      parent &&
      parent.id !== node.id &&
      parent.system === node.system &&
      (system === undefined || parent.system === system)
    ) {
      const siblings = childrenByParent.get(node.parent_id!) ?? [];
      siblings.push(node);
      childrenByParent.set(node.parent_id!, siblings);
    } else {
      roots.push(node);
    }
  }

  const visited = new Set<ProjectNode>();
  const build = (node: ProjectNode, depth: number): ProjectTreeNode => {
    const result: ProjectTreeNode = { node, depth, children: [] };
    if (visited.has(node)) return result;
    visited.add(node);
    for (const child of childrenByParent.get(node.id) ?? []) {
      if (!visited.has(child)) {
        result.children.push(build(child, depth + 1));
      }
    }
    return result;
  };

  return roots.map((root) => build(root, 0));
}
