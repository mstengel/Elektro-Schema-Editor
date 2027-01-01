/**
 * Gewerke und Knotentypen sind freie, projektbezogene Bezeichner. Die App
 * kennt nur die Struktur ihrer Definitionen, keine geschlossenen Listen.
 */
export type System = string;
export type NodeType = string;

export const NODE_TYPE_ROLES = ['distribution', 'field'] as const;
export type NodeTypeRole = (typeof NODE_TYPE_ROLES)[number];

export const ATTRIBUTE_TYPES = ['text', 'number', 'boolean', 'choice'] as const;
export type AttributeType = (typeof ATTRIBUTE_TYPES)[number];

/** Typbezogener Umfang eines Zusatzattributes; Werte stehen am Knoten in `attrs`. */
export interface NodeAttributeDefinition {
  key: string;
  label: string;
  type: AttributeType;
  unit?: string;
  choices?: string[];
}

export const SPACE_KINDS = ['building', 'floor', 'room'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

export const EDGE_ROLES = ['power', 'data', 'supply', 'other'] as const;
export type EdgeRole = (typeof EDGE_ROLES)[number];

export const PORT_DIRECTIONS = ['in', 'out', 'inout'] as const;
export type PortDirection = (typeof PORT_DIRECTIONS)[number];

/** Projektbezogenes Gewerk mit frei wählbarer Bezeichnung und Farbe. */
export interface SystemDefinition {
  id: System;
  label: string;
  /** Hex-Farbe `#RRGGBB`; daraus werden alle Darstellungsabstufungen abgeleitet. */
  color: string;
}

/** Projektbezogener Knotentyp; `role` steuert die Strukturlogik. */
export interface NodeTypeDefinition {
  id: NodeType;
  label: string;
  role: NodeTypeRole;
  /** Optionaler Vorschlag für neue IDs; wird nie erzwungen. */
  id_prefix?: string;
  /** Optionale EN-81346-Kennklasse für Qualitätshinweise. */
  en81346_class?: string;
  /** Optionales Standardsymbol; Knoten ohne eigenen Wert erben es. */
  default_symbol?: string;
  /** Optionaler Umfang an Zusatzattributen (Schlüssel, Beschriftung, Typ). */
  attribute_defs?: NodeAttributeDefinition[];
}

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
  /**
   * Symbol-Override: nicht gesetzt = Typ-Standard, `null` = ausdrücklich keins,
   * Zeichenkette = eigenes Symbol.
   */
  symbol?: string | null;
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
  /**
   * Fehlt `systems`, gilt der bisherige Standardsatz (Altprojekte).
   * Ein ausdrücklich leeres Array bedeutet: das Projekt definiert keine Gewerke.
   */
  systems?: SystemDefinition[];
  /** Fehlt `node_types`, gelten die bisherigen 12 Typen (Altprojekte). */
  node_types?: NodeTypeDefinition[];
  spaces: Space[];
  nodes: ProjectNode[];
  edges: Edge[];
}
