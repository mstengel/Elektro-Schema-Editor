import catalogData from '../data/node-type-catalog.json';
import { isKnownEn81346Class } from './en81346';
import {
  NODE_TYPE_ROLES,
  type NodeTypeDefinition,
  type NodeTypeRole,
  type Project,
  type SystemDefinition,
} from './types';

export const DEFINITION_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
export const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

export interface NodeTypeCatalogEntry extends NodeTypeDefinition {
  id: string;
  label: string;
  role: NodeTypeRole;
  id_prefix?: string;
  en81346_class?: string;
}

interface CatalogFile {
  version: string;
  note?: string;
  types: NodeTypeCatalogEntry[];
}

const catalogFile = catalogData as CatalogFile;

/** Startkatalog für die Auswahl beim Anlegen eigener Knotentypen. */
export const NODE_TYPE_CATALOG: readonly NodeTypeCatalogEntry[] = catalogFile.types;

/** Bisherige Gewerke für Altprojekte ohne `systems`. */
export const LEGACY_SYSTEMS: readonly SystemDefinition[] = [
  { id: 'ELT', label: 'Elektrotechnik', color: '#b45309' },
  { id: 'GMA', label: 'Gefahrenmeldeanlage', color: '#b91c1c' },
  { id: 'GA', label: 'Gebäudeautomation', color: '#0f766e' },
  { id: 'BRAND', label: 'Brandschutz', color: '#6d28d9' },
  { id: 'COMMON', label: 'Allgemein', color: '#475569' },
];

const LEGACY_NODE_TYPE_IDS = [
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

/** Bisherige 12 Knotentypen für Altprojekte ohne `node_types`. */
export const LEGACY_NODE_TYPES: readonly NodeTypeDefinition[] = LEGACY_NODE_TYPE_IDS.map((id) => {
  const entry = NODE_TYPE_CATALOG.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`Knotentyp-Vorlage "${id}" fehlt im Startkatalog.`);
  return {
    id: entry.id,
    label: entry.label,
    role: entry.role,
    ...(entry.id_prefix ? { id_prefix: entry.id_prefix } : {}),
    ...(entry.en81346_class ? { en81346_class: entry.en81346_class } : {}),
  };
});

export interface ResolvedProjectDefinitions {
  systems: SystemDefinition[];
  nodeTypes: NodeTypeDefinition[];
  systemById: Map<string, SystemDefinition>;
  nodeTypeById: Map<string, NodeTypeDefinition>;
  /** true, wenn die Definitionen ausdrücklich im Projekt stehen (auch leer). */
  systemsExplicit: boolean;
  nodeTypesExplicit: boolean;
}

export function normalizeHexColor(value: string): string | null {
  const trimmed = value.trim();
  if (!HEX_COLOR_PATTERN.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

export function isValidDefinitionId(value: string): boolean {
  return DEFINITION_ID_PATTERN.test(value);
}

export function isNodeTypeRole(value: string): value is NodeTypeRole {
  return (NODE_TYPE_ROLES as readonly string[]).includes(value);
}

function cloneSystems(systems: readonly SystemDefinition[]): SystemDefinition[] {
  return systems.map((entry) => ({ ...entry }));
}

function cloneNodeTypes(types: readonly NodeTypeDefinition[]): NodeTypeDefinition[] {
  return types.map((entry) => ({ ...entry }));
}

/**
 * Liefert die wirksamen Definitionen eines Projekts. Fehlende Felder stehen
 * für Altprojekte und fallen auf den bisherigen Standardsatz zurück; explizit
 * leere Arrays bleiben leer.
 */
export function resolveProjectDefinitions(
  project: Pick<Project, 'systems' | 'node_types'> & { nodes?: Project['nodes'] },
): ResolvedProjectDefinitions {
  const systemsExplicit = project.systems !== undefined;
  const nodeTypesExplicit = project.node_types !== undefined;
  const systems = cloneSystems(systemsExplicit ? project.systems! : LEGACY_SYSTEMS);
  let nodeTypes = cloneNodeTypes(nodeTypesExplicit ? project.node_types! : LEGACY_NODE_TYPES);
  if (!nodeTypesExplicit) {
    // Altprojekte kannten keine Strukturrollen. Typen, die im Bestand bereits
    // als Elternteil auftreten, bleiben deshalb als verteilend nutzbar.
    const nodes = project.nodes ?? [];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const parentTypes = new Set<string>();
    for (const node of nodes) {
      if (node.parent_id) {
        const parent = nodeById.get(node.parent_id);
        if (parent) parentTypes.add(parent.type);
      }
    }
    nodeTypes = nodeTypes.map((entry) =>
      parentTypes.has(entry.id) && entry.role !== 'distribution'
        ? { ...entry, role: 'distribution' }
        : entry,
    );
  }
  const systemById = new Map<string, SystemDefinition>();
  for (const entry of systems) {
    if (!systemById.has(entry.id)) systemById.set(entry.id, entry);
  }
  const nodeTypeById = new Map<string, NodeTypeDefinition>();
  for (const entry of nodeTypes) {
    if (!nodeTypeById.has(entry.id)) nodeTypeById.set(entry.id, entry);
  }
  return {
    systems,
    nodeTypes,
    systemById,
    nodeTypeById,
    systemsExplicit,
    nodeTypesExplicit,
  };
}

/** Prüft eine optionale EN-81346-Klasse gegen die Nachschlagetabelle. */
export function isValidNodeTypeEnClass(value: string): boolean {
  return isKnownEn81346Class(value);
}

export function defaultSystemFallback(): SystemDefinition {
  return { id: '—', label: 'Unbekannt', color: '#475569' };
}

export function systemLabel(defs: ResolvedProjectDefinitions, system: string): string {
  return defs.systemById.get(system)?.label ?? system;
}

export function nodeTypeLabel(defs: ResolvedProjectDefinitions, type: string): string {
  return defs.nodeTypeById.get(type)?.label ?? type;
}

export function expectedNodeClass(
  defs: ResolvedProjectDefinitions,
  type: string,
): string | null {
  return defs.nodeTypeById.get(type)?.en81346_class ?? null;
}

export function isDistributionType(
  defs: ResolvedProjectDefinitions,
  type: string,
): boolean {
  const def = defs.nodeTypeById.get(type);
  return def ? def.role === 'distribution' : false;
}
