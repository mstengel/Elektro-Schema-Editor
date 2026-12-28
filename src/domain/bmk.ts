import type { Bmk, ProjectNode, Space } from './types';
import { spaceLocationLabel } from './spaces';

export type BmkSource = 'explicit' | 'derived' | 'mixed';

export interface ResolvedNodeBmk {
  bmk: Required<Bmk>;
  tag: string;
  tagSource: 'explicit' | 'derived';
  bmkSource: BmkSource;
}

type BmkInput = Pick<ProjectNode, 'id' | 'system' | 'bmk' | 'tag'>;

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function formatBmkTag(bmk: Required<Bmk>): string {
  return `=${bmk.function}+${bmk.location}-${bmk.product}`;
}

/**
 * Leitet die vollständige BMK aus expliziten Angaben und deterministischen
 * Fallbacks ab: function <- system, location <- Raumkennung (Code/ID des
 * zugeordneten Raums), product <- id.
 */
export function deriveBmk(
  node: BmkInput,
  location: string | Space | undefined,
): Required<Bmk> {
  const explicit = node.bmk ?? {};
  const fallbackLocation = typeof location === 'string' ? location : spaceLocationLabel(location);
  return {
    function: nonEmpty(explicit.function) ?? node.system,
    location: nonEmpty(explicit.location) ?? nonEmpty(fallbackLocation) ?? '-',
    product: nonEmpty(explicit.product) ?? node.id,
  };
}

export function resolveNodeBmk(
  node: BmkInput,
  location: string | Space | undefined,
): ResolvedNodeBmk {
  const explicit = node.bmk ?? {};
  const explicitParts = [explicit.function, explicit.location, explicit.product].filter(
    (part) => nonEmpty(part) !== undefined,
  ).length;
  const bmkSource: BmkSource =
    explicitParts === 3 ? 'explicit' : explicitParts === 0 ? 'derived' : 'mixed';
  const bmk = deriveBmk(node, location);
  const explicitTag = nonEmpty(node.tag);

  return {
    bmk,
    tag: explicitTag ?? formatBmkTag(bmk),
    tagSource: explicitTag ? 'explicit' : 'derived',
    bmkSource,
  };
}

export function resolveProjectBmks(
  nodes: readonly ProjectNode[],
  spaceById: ReadonlyMap<string, Space> | null = null,
): Record<string, ResolvedNodeBmk> {
  const resolved: Record<string, ResolvedNodeBmk> = {};
  for (const node of nodes) {
    if (!(node.id in resolved)) {
      resolved[node.id] = resolveNodeBmk(node, spaceById?.get(node.location_id));
    }
  }
  return resolved;
}
