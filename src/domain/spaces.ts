import type { Space } from './types';

export interface SpaceIndex {
  byId: Map<string, Space>;
  childrenByParent: Map<string, Space[]>;
  roots: Space[];
  rooms: Space[];
}

export function buildSpaceIndex(spaces: readonly Space[]): SpaceIndex {
  const byId = new Map<string, Space>();
  for (const space of spaces) {
    if (!byId.has(space.id)) byId.set(space.id, space);
  }
  const childrenByParent = new Map<string, Space[]>();
  const roots: Space[] = [];
  const rooms: Space[] = [];
  for (const space of byId.values()) {
    if (space.kind === 'room') rooms.push(space);
    if (space.parent_id && space.parent_id !== space.id && byId.has(space.parent_id)) {
      const siblings = childrenByParent.get(space.parent_id) ?? [];
      siblings.push(space);
      childrenByParent.set(space.parent_id, siblings);
    } else {
      roots.push(space);
    }
  }
  return { byId, childrenByParent, roots, rooms };
}

/** Anzeigename eines Raums/einer Struktur (Name, sonst Code, sonst ID). */
export function spaceDisplayName(space: Space | undefined): string {
  if (!space) return '';
  const name = space.name.trim();
  if (name.length > 0) return name;
  const code = space.code?.trim();
  return code && code.length > 0 ? code : space.id;
}

/**
 * Ortskennung für die BMK-Ableitung: bevorzugt der Raumcode (z. B. `EG.04`),
 * ersatzweise die Raum-ID. Die ID bleibt der stabile Referenzschlüssel.
 */
export function spaceLocationLabel(space: Space | undefined): string {
  if (!space) return '';
  const code = space.code?.trim();
  return code && code.length > 0 ? code : space.id;
}

/** Pfad von der Wurzel bis zum Raum, z. B. `Beispielgebäude › EG › EG-0.04`. */
export function spacePathLabel(space: Space | undefined, byId: ReadonlyMap<string, Space>): string {
  if (!space) return '';
  const parts: string[] = [];
  const seen = new Set<string>();
  let current: Space | undefined = space;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    parts.push(spaceDisplayName(current));
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return parts.reverse().join(' › ');
}
