export const SYSTEMS = ['ELT', 'GMA', 'GA', 'BRAND', 'COMMON'] as const;
export type System = (typeof SYSTEMS)[number];

export const DISPLAY_SYSTEMS = ['ELT', 'GMA', 'GA', 'BRAND'] as const;
export type DisplaySystem = (typeof DISPLAY_SYSTEMS)[number];

export const NODE_TYPES = [
  'HVP',
  'UV',
  'METER',
  'SMGW',
  'AD',
  'SOCKET',
  'SWITCH',
  'LIGHT',
  'SENSOR',
  'CONTROLLER',
  'DETECTOR',
  'BMZ',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const SPACE_KINDS = ['building', 'floor', 'room'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

export const EDGE_ROLES = ['power', 'data', 'supply', 'other'] as const;
export type EdgeRole = (typeof EDGE_ROLES)[number];

export const PORT_DIRECTIONS = ['in', 'out', 'inout'] as const;
export type PortDirection = (typeof PORT_DIRECTIONS)[number];

export interface Bmk {
  function?: string;
  location?: string;
  product?: string;
}

/**
 * Räumliche Struktur (Gebäude → Geschoss → Raum), getrennt von der
 * technischen Hierarchie der Betriebsmittel.
 */
export interface Space {
  id: string;
  kind: SpaceKind;
  parent_id?: string;
  name: string;
  code?: string;
  attrs?: Record<string, unknown>;
}

export interface Port {
  id: string;
  direction: PortDirection;
  device_type: string;
  label: string;
  bmk_product?: string;
  symbol?: string;
  attrs?: Record<string, unknown>;
}

export interface ProjectNode {
  id: string;
  /** Technische Baugruppe innerhalb desselben Systems (`system`). */
  parent_id?: string;
  type: NodeType;
  system: System;
  /** Verweist auf einen Raum (`spaces` mit `kind: room`). */
  location_id: string;
  tag?: string;
  bmk?: Bmk;
  name?: string;
  symbol?: string;
  ports?: Port[];
  power_w?: number;
  attrs?: Record<string, unknown>;
  bim_ref?: Record<string, unknown>;
}

export interface Edge {
  id: string;
  from: string;
  from_port?: string;
  to: string;
  to_port?: string;
  /** Kabel-/Gewerkesystem; bei Schnittstellen das System des abgehenden Knotens. */
  system: System;
  /** Rolle der Verbindung, z. B. Versorgung, Daten oder Steuerung. */
  role?: EdgeRole;
  /** Kennzeichnet alle Kanten eines geschlossenen Rings. */
  ring_id?: string;
  tag?: string;
  cable_type: string;
  length_m: number;
  attrs?: Record<string, unknown>;
}

export interface ProjectMeta {
  project: string;
  version: string;
  updated_at: string;
  description?: string;
}

export interface Project {
  meta: ProjectMeta;
  spaces: Space[];
  nodes: ProjectNode[];
  edges: Edge[];
}
