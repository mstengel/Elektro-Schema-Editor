import {
  isAttributeType,
  isNodeTypeRole,
  isValidDefinitionId,
  isValidNodeTypeEnClass,
  normalizeHexColor,
  resolveProjectDefinitions,
  type ResolvedProjectDefinitions,
} from './definitions';
import type {
  Bmk,
  Edge,
  NodeAttributeDefinition,
  EdgeRole,
  NodeType,
  NodeTypeDefinition,
  Port,
  Project,
  ProjectMeta,
  ProjectNode,
  Space,
  SpaceKind,
  System,
  SystemDefinition,
} from './types';
import { EDGE_ROLES, SPACE_KINDS } from './types';

/** Fehler einer strukturellen Modelländerung (wird im Formular angezeigt). */
export class ModelCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelCommandError';
  }
}

function fail(message: string): never {
  throw new ModelCommandError(message);
}

function clone(project: Project): Project {
  return structuredClone(project);
}

/** Entfernt `undefined`-Eigenschaften, damit serialisierte Projekte stabil bleiben. */
function compact<T extends Record<string, unknown>>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) out[key] = entry;
  }
  return out as T;
}

function requireNode(project: Project, id: string, label = 'Knoten'): ProjectNode {
  const node = project.nodes.find((entry) => entry.id === id);
  if (!node) fail(`${label} "${id}" existiert nicht.`);
  return node;
}

function requireEdge(project: Project, id: string): Edge {
  const edge = project.edges.find((entry) => entry.id === id);
  if (!edge) fail(`Kante "${id}" existiert nicht.`);
  return edge;
}

function requireSpace(project: Project, id: string): Space {
  const space = project.spaces.find((entry) => entry.id === id);
  if (!space) fail(`Raum/Struktur "${id}" existiert nicht.`);
  return space;
}

function requireRoom(project: Project, id: string): Space {
  const space = requireSpace(project, id);
  if (space.kind !== 'room') fail(`"${id}" ist kein Raum (kind: ${space.kind}).`);
  return space;
}

function assertUnique(ids: readonly string[], id: string, label: string): void {
  if (ids.includes(id)) fail(`${label} "${id}" ist bereits vergeben.`);
}

function descendantIds(project: Project, rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of project.nodes) {
      if (node.parent_id && result.has(node.parent_id) && !result.has(node.id)) {
        result.add(node.id);
        changed = true;
      }
    }
  }
  return result;
}

function validateParentNode(
  project: Project,
  defs: ResolvedProjectDefinitions,
  nodeId: string,
  parentId: string | undefined,
  system: System,
): void {
  if (!parentId) return;
  if (parentId === nodeId) fail('Ein Knoten kann nicht sein eigener Elternteil sein.');
  const parent = requireNode(project, parentId, 'Elternteil');
  if (descendantIds(project, nodeId).has(parentId)) {
    fail(`"${parentId}" ist bereits Nachfahre von "${nodeId}" – das ergäbe einen Zyklus.`);
  }
  if (parent.system !== system) {
    fail(
      `Elternteil "${parentId}" gehört zu ${parent.system}, der Knoten zu ${system}. Die technische Hierarchie bleibt innerhalb eines Gewerks.`,
    );
  }
  const parentType = defs.nodeTypeById.get(parent.type);
  if (parentType && parentType.role !== 'distribution') {
    fail(
      `Elternteil "${parentId}" hat den Typ "${parent.type}" (Rolle field) und kann keine technischen Kinder tragen.`,
    );
  }
}

function definitionsOf(project: Project): ResolvedProjectDefinitions {
  return resolveProjectDefinitions(project);
}

/**
 * Übernimmt implizite Altdefinitionen ausdrücklich ins Projekt, bevor die
 * erste Definition bearbeitet wird. So bleiben vorhandene Knoten gültig.
 */
function withExplicitDefinitions(project: Project): Project {
  const defs = resolveProjectDefinitions(project);
  const next = clone(project);
  if (!defs.systemsExplicit) next.systems = structuredClone(defs.systems);
  if (!defs.nodeTypesExplicit) next.node_types = structuredClone(defs.nodeTypes);
  return next;
}

function validatePort(node: ProjectNode, portId: string | undefined, label: string): void {
  if (!portId) return;
  if (!(node.ports ?? []).some((port) => port.id === portId)) {
    fail(`${label} "${portId}" existiert nicht an Knoten "${node.id}".`);
  }
}

function checkEdgeFields(
  project: Project,
  fromId: string,
  toId: string,
  fromPort: string | undefined,
  toPort: string | undefined,
): { fromNode: ProjectNode; toNode: ProjectNode } {
  if (fromId === toId) fail('Ein Kabel kann nicht von einem Knoten zu sich selbst führen.');
  const fromNode = requireNode(project, fromId, 'Quellknoten');
  const toNode = requireNode(project, toId, 'Zielknoten');
  validatePort(fromNode, fromPort, 'Quellport');
  validatePort(toNode, toPort, 'Zielport');
  return { fromNode, toNode };
}

// ---------------------------------------------------------------------------
// Projekt-Metadaten & leeres Projekt

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function cleanMeta(meta: ProjectMeta): ProjectMeta {
  const project = typeof meta.project === 'string' ? meta.project.trim() : '';
  if (!project) fail('Projektname darf nicht leer sein.');
  const version = typeof meta.version === 'string' ? meta.version.trim() : '';
  if (!version) fail('Version darf nicht leer sein.');
  const updatedAt = typeof meta.updated_at === 'string' ? meta.updated_at.trim() : '';
  const match = ISO_DATE_PATTERN.exec(updatedAt);
  if (!match) fail('Stand muss ein Datum im Format JJJJ-MM-TT sein.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
  if (!valid) fail('Stand ist kein gültiges Kalenderdatum.');
  const result: ProjectMeta = { project, version, updated_at: updatedAt };
  const description = typeof meta.description === 'string' ? meta.description.trim() : '';
  if (description) result.description = description;
  return result;
}

/**
 * Legt ein schema-gültiges, leeres Projekt mit den übergebenen Metadaten an.
 * Gewerke und Knotentypen sind ausdrücklich leer und müssen zuerst definiert
 * werden; alte Dateien ohne diese Felder fallen weiterhin auf den Standardsatz
 * zurück.
 */
export interface EmptyProjectSchema {
  systems?: readonly SystemDefinition[];
  node_types?: readonly NodeTypeDefinition[];
}

export function createEmptyProject(meta: ProjectMeta, schema?: EmptyProjectSchema): Project {
  return {
    meta: cleanMeta(meta),
    systems: schema?.systems ? structuredClone([...schema.systems]) : [],
    node_types: schema?.node_types ? structuredClone([...schema.node_types]) : [],
    spaces: [],
    nodes: [],
    edges: [],
  };
}

/** Aktualisiert die Projekt-Metadaten; nicht übergebene Felder bleiben erhalten. */
export function updateProjectMeta(project: Project, patch: Partial<ProjectMeta>): Project {
  const current = project.meta;
  const merged: ProjectMeta = {
    project: patch.project ?? current.project,
    version: patch.version ?? current.version,
    updated_at: patch.updated_at ?? current.updated_at,
    ...(patch.description !== undefined
      ? { description: patch.description }
      : current.description !== undefined
        ? { description: current.description }
        : {}),
  };
  const next = clone(project);
  next.meta = cleanMeta(merged);
  return next;
}

// ---------------------------------------------------------------------------
// Gewerke und Knotentypen (projektbezogene Definitionen)

export interface SystemDraft {
  id: string;
  label: string;
  color: string;
}

function cleanSystemDef(draft: SystemDraft): SystemDefinition {
  const id = draft.id.trim();
  if (!id) fail('Gewerks-ID darf nicht leer sein.');
  if (!isValidDefinitionId(id)) {
    fail('Gewerks-ID muss mit einem Buchstaben beginnen und darf nur Buchstaben, Ziffern, _ und - enthalten.');
  }
  const label = draft.label.trim();
  if (!label) fail('Bezeichnung des Gewerks darf nicht leer sein.');
  const color = normalizeHexColor(draft.color);
  if (!color) fail('Farbe muss ein Hex-Wert im Format #RRGGBB sein.');
  return { id, label, color };
}

export function addSystem(project: Project, draft: SystemDraft): Project {
  const def = cleanSystemDef(draft);
  const defs = definitionsOf(project);
  assertUnique(defs.systems.map((entry) => entry.id), def.id, 'Gewerks-ID');
  const next = withExplicitDefinitions(project);
  next.systems = [...(next.systems ?? []), def];
  return next;
}

export type SystemPatch = Partial<Pick<SystemDefinition, 'label' | 'color'>>;

export function updateSystem(project: Project, id: string, patch: SystemPatch): Project {
  const defs = definitionsOf(project);
  const current = defs.systemById.get(id);
  if (!current) fail(`Gewerk "${id}" existiert nicht.`);
  const cleaned = cleanSystemDef({
    id,
    label: patch.label ?? current.label,
    color: patch.color ?? current.color,
  });
  const next = withExplicitDefinitions(project);
  next.systems = (next.systems ?? []).map((entry) => (entry.id === id ? cleaned : entry));
  return next;
}

export function systemUsage(project: Project, id: string): { nodes: number; edges: number } {
  return {
    nodes: project.nodes.filter((node) => node.system === id).length,
    edges: project.edges.filter((edge) => edge.system === id).length,
  };
}

export function removeSystem(project: Project, id: string): Project {
  const defs = definitionsOf(project);
  if (!defs.systemById.has(id)) fail(`Gewerk "${id}" existiert nicht.`);
  const usage = systemUsage(project, id);
  if (usage.nodes > 0 || usage.edges > 0) {
    fail(
      `Gewerk "${id}" wird noch verwendet (${usage.nodes} Betriebsmittel, ${usage.edges} Kabel) und kann nicht gelöscht werden.`,
    );
  }
  const next = withExplicitDefinitions(project);
  next.systems = (next.systems ?? []).filter((entry) => entry.id !== id);
  return next;
}

export interface NodeTypeDraft {
  id: string;
  label: string;
  role: string;
  id_prefix?: string;
  en81346_class?: string;
  default_symbol?: string;
  attribute_defs?: NodeAttributeDefinition[];
}

function cleanAttributeDefs(defs: readonly NodeAttributeDefinition[] | undefined): NodeAttributeDefinition[] | undefined {
  if (!defs || defs.length === 0) return undefined;
  const seen = new Set<string>();
  const cleaned: NodeAttributeDefinition[] = [];
  for (const raw of defs) {
    const key = (raw.key ?? '').trim();
    if (!key) fail('Attributschlüssel darf nicht leer sein.');
    if (!isValidDefinitionId(key)) {
      fail(`Attributschlüssel "${key}" muss mit einem Buchstaben beginnen und darf nur Buchstaben, Ziffern, _ und - enthalten.`);
    }
    if (seen.has(key)) fail(`Attributschlüssel "${key}" ist am Knotentyp mehrfach vergeben.`);
    seen.add(key);
    const label = (raw.label ?? '').trim();
    if (!label) fail(`Bezeichnung des Attributs "${key}" darf nicht leer sein.`);
    const type = raw.type;
    if (!isAttributeType(type)) {
      fail(`Unbekannter Attributtyp "${String(type)}" bei "${key}" (erlaubt: text, number, boolean, choice).`);
    }
    const unit = (raw.unit ?? '').trim();
    let choices: string[] | undefined;
    if (type === 'choice') {
      const cleanedChoices = (raw.choices ?? []).map((entry) => String(entry).trim()).filter(Boolean);
      if (cleanedChoices.length === 0) {
        fail(`Auswahlattribut "${key}" benötigt mindestens eine Auswahlmöglichkeit.`);
      }
      if (new Set(cleanedChoices).size !== cleanedChoices.length) {
        fail(`Auswahlattribut "${key}" enthält doppelte Auswahlmöglichkeiten.`);
      }
      choices = cleanedChoices;
    }
    cleaned.push(
      compact({
        key,
        label,
        type,
        unit: unit || undefined,
        choices,
      }) as unknown as NodeAttributeDefinition,
    );
  }
  return cleaned;
}

function cleanNodeTypeDef(draft: NodeTypeDraft): NodeTypeDefinition {
  const id = draft.id.trim();
  if (!id) fail('Knotentyp-ID darf nicht leer sein.');
  if (!isValidDefinitionId(id)) {
    fail('Knotentyp-ID muss mit einem Buchstaben beginnen und darf nur Buchstaben, Ziffern, _ und - enthalten.');
  }
  const label = draft.label.trim();
  if (!label) fail('Bezeichnung des Knotentyps darf nicht leer sein.');
  if (!isNodeTypeRole(draft.role)) fail(`Unbekannte Rolle "${draft.role}" (erlaubt: distribution, field).`);
  const prefix = draft.id_prefix?.trim() ?? '';
  const enClass = draft.en81346_class?.trim() ?? '';
  if (enClass && !isValidNodeTypeEnClass(enClass)) {
    fail(`Unbekannte EN-81346-Klasse "${enClass}".`);
  }
  const defaultSymbol = draft.default_symbol?.trim() ?? '';
  const attributeDefs = cleanAttributeDefs(draft.attribute_defs);
  return compact({
    id,
    label,
    role: draft.role,
    id_prefix: prefix || undefined,
    en81346_class: enClass || undefined,
    default_symbol: defaultSymbol || undefined,
    attribute_defs: attributeDefs,
  }) as unknown as NodeTypeDefinition;
}

export function addNodeType(project: Project, draft: NodeTypeDraft): Project {
  const def = cleanNodeTypeDef(draft);
  const defs = definitionsOf(project);
  assertUnique(defs.nodeTypes.map((entry) => entry.id), def.id, 'Knotentyp-ID');
  const next = withExplicitDefinitions(project);
  next.node_types = [...(next.node_types ?? []), def];
  return next;
}

export type NodeTypePatch = Partial<
  Pick<NodeTypeDefinition, 'label' | 'role' | 'id_prefix' | 'en81346_class' | 'default_symbol' | 'attribute_defs'>
>;

export function updateNodeType(project: Project, id: string, patch: NodeTypePatch): Project {
  const defs = definitionsOf(project);
  if (!defs.nodeTypeById.has(id)) fail(`Knotentyp "${id}" existiert nicht.`);
  const next = withExplicitDefinitions(project);
  const current = resolveProjectDefinitions(next).nodeTypeById.get(id);
  if (!current) fail(`Knotentyp "${id}" existiert nicht.`);
  const cleaned = cleanNodeTypeDef({
    id,
    label: patch.label ?? current.label,
    role: patch.role ?? current.role,
    id_prefix: patch.id_prefix !== undefined ? patch.id_prefix : current.id_prefix,
    en81346_class: patch.en81346_class !== undefined ? patch.en81346_class : current.en81346_class,
    default_symbol: patch.default_symbol !== undefined ? patch.default_symbol : current.default_symbol,
    attribute_defs: patch.attribute_defs !== undefined ? patch.attribute_defs : current.attribute_defs,
  });
  if (cleaned.role !== 'distribution') {
    const parent = project.nodes.find(
      (node) =>
        node.type === id &&
        project.nodes.some((child) => child.parent_id === node.id),
    );
    if (parent) {
      fail(
        `Rolle kann nicht auf "field" geändert werden: "${parent.id}" hat untergeordnete Betriebsmittel.`,
      );
    }
  }
  next.node_types = (next.node_types ?? []).map((entry) => (entry.id === id ? cleaned : entry));
  return next;
}

export function nodeTypeUsage(project: Project, id: string): number {
  return project.nodes.filter((node) => node.type === id).length;
}

export function removeNodeType(project: Project, id: string): Project {
  const defs = definitionsOf(project);
  if (!defs.nodeTypeById.has(id)) fail(`Knotentyp "${id}" existiert nicht.`);
  const count = nodeTypeUsage(project, id);
  if (count > 0) {
    fail(`Knotentyp "${id}" wird noch von ${count} Betriebsmitteln verwendet und kann nicht gelöscht werden.`);
  }
  const next = withExplicitDefinitions(project);
  next.node_types = (next.node_types ?? []).filter((entry) => entry.id !== id);
  return next;
}

function sameDefinition(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Ergänzt ein Projekt um fehlende Definitionen aus einer Schema-Datei.
 * Vorhandene IDs werden nie überschrieben: gleiche Definitionen bleiben
 * unverändert, abweichende Definitionen führen zur atomaren Ablehnung.
 */
export function mergeSchemaDefinitions(
  project: Project,
  systems: readonly SystemDefinition[],
  nodeTypes: readonly NodeTypeDefinition[],
): Project {
  const next = withExplicitDefinitions(project);
  const defs = resolveProjectDefinitions(next);
  const conflicts: string[] = [];
  const nextSystems = [...(next.systems ?? [])];
  const nextTypes = [...(next.node_types ?? [])];
  const seenSystems = new Set(nextSystems.map((entry) => entry.id));
  const seenTypes = new Set(nextTypes.map((entry) => entry.id));

  for (const raw of systems) {
    const incoming = cleanSystemDef({ id: raw.id, label: raw.label, color: raw.color });
    const existing = defs.systemById.get(incoming.id);
    if (existing) {
      const canonical = cleanSystemDef({ id: existing.id, label: existing.label, color: existing.color });
      if (!sameDefinition(incoming, canonical)) conflicts.push(`Gewerk "${incoming.id}"`);
      continue;
    }
    if (seenSystems.has(incoming.id)) fail(`Gewerk-ID "${incoming.id}" ist in der Schema-Datei mehrfach vergeben.`);
    seenSystems.add(incoming.id);
    nextSystems.push(incoming);
  }

  for (const raw of nodeTypes) {
    const incoming = cleanNodeTypeDef({ ...raw });
    const existing = defs.nodeTypeById.get(incoming.id);
    if (existing) {
      const canonical = cleanNodeTypeDef({ ...existing });
      if (!sameDefinition(incoming, canonical)) conflicts.push(`Knotentyp "${incoming.id}"`);
      continue;
    }
    if (seenTypes.has(incoming.id)) fail(`Knotentyp-ID "${incoming.id}" ist in der Schema-Datei mehrfach vergeben.`);
    seenTypes.add(incoming.id);
    nextTypes.push(incoming);
  }

  if (conflicts.length > 0) {
    fail(
      `Schema-Konflikt: ${conflicts.join(', ')} ${conflicts.length === 1 ? 'existiert' : 'existieren'} bereits mit abweichender Definition. Die vorhandenen Definitionen bleiben unverändert.`,
    );
  }
  next.systems = nextSystems;
  next.node_types = nextTypes;
  return next;
}

// ---------------------------------------------------------------------------
// ID-Vorschläge aus erkannten Mustern im Projekt (keine festen Präfix-Tabellen)

function nextIdFromSamples(ids: readonly string[], fallbackPrefix: string): string {
  const used = new Set(ids);
  let bestPrefix: string | null = null;
  let bestMax = -1;
  let bestWidth = 2;
  let bestCount = 0;
  const grouped = new Map<string, { max: number; width: number; count: number }>();
  for (const id of ids) {
    const match = /^(.*?)(\d+)$/.exec(id);
    if (!match) continue;
    const prefix = match[1]!;
    const digits = match[2]!;
    const value = Number(digits);
    const entry = grouped.get(prefix) ?? { max: -1, width: 2, count: 0 };
    entry.max = Math.max(entry.max, value);
    entry.width = Math.max(entry.width, digits.length);
    entry.count += 1;
    grouped.set(prefix, entry);
  }
  for (const [prefix, entry] of grouped) {
    if (entry.count > bestCount || (entry.count === bestCount && entry.max > bestMax)) {
      bestPrefix = prefix;
      bestMax = entry.max;
      bestWidth = entry.width;
      bestCount = entry.count;
    }
  }
  const prefix = bestPrefix ?? `${fallbackPrefix}-`;
  const start = bestPrefix === null ? 1 : bestMax + 1;
  let candidate = `${prefix}${String(start).padStart(bestWidth, '0')}`;
  let next = start;
  while (used.has(candidate)) {
    next += 1;
    candidate = `${prefix}${String(next).padStart(bestWidth, '0')}`;
  }
  return candidate;
}

export function suggestNodeId(project: Project, type: NodeType): string {
  const samples = project.nodes.filter((node) => node.type === type).map((node) => node.id);
  const all = project.nodes.map((node) => node.id);
  const prefix = definitionsOf(project).nodeTypeById.get(type)?.id_prefix || type;
  const candidate = nextIdFromSamples(samples, prefix);
  if (!all.includes(candidate)) return candidate;
  return nextIdFromSamples(all, prefix);
}

export function suggestEdgeId(project: Project): string {
  return nextIdFromSamples(
    project.edges.map((edge) => edge.id),
    'K',
  );
}

export function suggestSpaceId(project: Project, kind: SpaceKind): string {
  const samples = project.spaces.filter((space) => space.kind === kind).map((space) => space.id);
  const fallback: Record<SpaceKind, string> = { building: 'G', floor: 'F', room: 'R' };
  const candidate = nextIdFromSamples(samples, fallback[kind]);
  if (!project.spaces.some((space) => space.id === candidate)) return candidate;
  return nextIdFromSamples(
    project.spaces.map((space) => space.id),
    fallback[kind],
  );
}

export function suggestPortId(node: ProjectNode): string {
  const samples = (node.ports ?? []).map((port) => port.id);
  return nextIdFromSamples(samples, 'F');
}

// ---------------------------------------------------------------------------
// Knoten

export interface NodeDraft {
  id: string;
  type: NodeType;
  system: System;
  location_id: string;
  name?: string;
  symbol?: string | null;
  parent_id?: string;
  tag?: string;
  bmk?: Bmk;
  ports?: Port[];
  power_w?: number;
  attrs?: Record<string, unknown>;
  bim_ref?: Record<string, unknown>;
}

export function addNode(project: Project, draft: NodeDraft): Project {
  const id = draft.id.trim();
  if (!id) fail('Die Knoten-ID darf nicht leer sein.');
  assertUnique(
    project.nodes.map((node) => node.id),
    id,
    'Knoten-ID',
  );
  const defs = definitionsOf(project);
  if (!defs.nodeTypeById.has(draft.type)) fail(`Unbekannter Knotentyp "${draft.type}".`);
  if (!defs.systemById.has(draft.system)) fail(`Unbekanntes Gewerk "${draft.system}".`);
  requireRoom(project, draft.location_id);
  validateParentNode(project, defs, id, draft.parent_id, draft.system);
  const ports = (draft.ports ?? []).map((port) => ({ ...port }));
  const portIds = new Set<string>();
  for (const port of ports) {
    if (!port.id.trim()) fail('Port-ID darf nicht leer sein.');
    if (portIds.has(port.id)) fail(`Port "${port.id}" ist am Knoten mehrfach vergeben.`);
    portIds.add(port.id);
  }
  const node = compact({
    id,
    type: draft.type,
    system: draft.system,
    location_id: draft.location_id,
    name: draft.name?.trim() || undefined,
    symbol: draft.symbol === null ? null : draft.symbol?.trim() || undefined,
    parent_id: draft.parent_id || undefined,
    tag: draft.tag?.trim() || undefined,
    bmk: draft.bmk,
    ports: ports.length > 0 ? ports : undefined,
    power_w: draft.power_w,
    attrs: draft.attrs,
    bim_ref: draft.bim_ref,
  }) as unknown as ProjectNode;
  const next = clone(project);
  next.nodes.push(node);
  return next;
}

export type NodePatch = Partial<Omit<ProjectNode, 'id'>> & { id?: string };

export function updateNode(project: Project, id: string, patch: NodePatch): Project {
  const current = requireNode(project, id);
  const next = clone(project);
  const index = next.nodes.findIndex((node) => node.id === id);
  const merged = compact({ ...current, ...patch }) as unknown as ProjectNode;
  if (!merged.id || !merged.id.trim()) fail('Die Knoten-ID darf nicht leer sein.');
  merged.id = merged.id.trim();
  if (merged.id !== id) {
    assertUnique(
      next.nodes.map((node) => node.id),
      merged.id,
      'Knoten-ID',
    );
  }
  if (patch.location_id !== undefined) requireRoom(next, merged.location_id);
  const defs = definitionsOf(next);
  if (patch.type !== undefined && !defs.nodeTypeById.has(merged.type)) {
    fail(`Unbekannter Knotentyp "${merged.type}".`);
  }
  if (patch.system !== undefined && !defs.systemById.has(merged.system)) {
    fail(`Unbekanntes Gewerk "${merged.system}".`);
  }
  if (patch.parent_id !== undefined || patch.system !== undefined || patch.id !== undefined || patch.type !== undefined) {
    validateParentNode(next, defs, merged.id, merged.parent_id, merged.system);
  }
  const typeChanged = patch.type !== undefined && merged.type !== current.type;
  if (typeChanged) {
    const nextType = defs.nodeTypeById.get(merged.type);
    const hasChildren = next.nodes.some((node) => node.parent_id === merged.id);
    if (hasChildren && nextType && nextType.role !== 'distribution') {
      fail(
        `Typ kann nicht auf "${merged.type}" (Rolle field) geändert werden: "${merged.id}" hat untergeordnete Betriebsmittel.`,
      );
    }
  }
  const systemChanged = patch.system !== undefined && merged.system !== current.system;
  if (systemChanged) {
    const foreignChild = next.nodes.find(
      (node) => node.id !== merged.id && node.parent_id === merged.id && node.system !== merged.system,
    );
    if (foreignChild) {
      fail(
        `Gewerk kann nicht geändert werden: Untergeordnetes Betriebsmittel "${foreignChild.id}" gehört zu ${foreignChild.system}.`,
      );
    }
  }
  if (merged.parent_id === undefined) delete merged.parent_id;
  next.nodes[index] = merged;
  if (merged.id !== id) {
    for (const node of next.nodes) {
      if (node.parent_id === id) node.parent_id = merged.id;
    }
    for (const edge of next.edges) {
      if (edge.from === id) edge.from = merged.id;
      if (edge.to === id) edge.to = merged.id;
    }
  }
  if (systemChanged) {
    // Gewerkwechsel zieht die Systemzuordnung abgehender Kanten und die
    // Schnittstellenrolle der angrenzenden Kanten nach.
    const byId = new Map(next.nodes.map((node) => [node.id, node]));
    for (const edge of next.edges) {
      if (edge.from !== merged.id && edge.to !== merged.id) continue;
      const fromNode = byId.get(edge.from);
      const toNode = byId.get(edge.to);
      if (!fromNode || !toNode) continue;
      if (edge.from === merged.id) edge.system = fromNode.system;
      const isInterface = fromNode.system !== toNode.system;
      if (isInterface && (edge.role === undefined || edge.role === 'power')) edge.role = 'supply';
      else if (!isInterface && edge.role === 'supply') edge.role = 'power';
    }
  }
  return next;
}

export interface NodeDeletionImpact {
  nodeIds: string[];
  edgeIds: string[];
}

export function nodeDeletionImpact(project: Project, id: string): NodeDeletionImpact {
  requireNode(project, id);
  const nodeIds = descendantIds(project, id);
  const edgeIds = project.edges.filter((edge) => nodeIds.has(edge.from) || nodeIds.has(edge.to)).map((edge) => edge.id);
  return { nodeIds: [...nodeIds], edgeIds };
}

export function removeNode(project: Project, id: string): Project {
  const impact = nodeDeletionImpact(project, id);
  const nodes = new Set(impact.nodeIds);
  const edges = new Set(impact.edgeIds);
  const next = clone(project);
  next.nodes = next.nodes.filter((node) => !nodes.has(node.id));
  next.edges = next.edges.filter((edge) => !edges.has(edge.id));
  return next;
}

// ---------------------------------------------------------------------------
// Kanten

export interface EdgeDraft {
  id?: string;
  from: string;
  to: string;
  from_port?: string;
  to_port?: string;
  cable_type: string;
  length_m: number;
  role?: EdgeRole;
  ring_id?: string;
  tag?: string;
  attrs?: Record<string, unknown>;
}

function cleanCableType(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) fail('Kabeltyp darf nicht leer sein.');
  return trimmed;
}

function cleanLength(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('Länge muss eine Zahl ≥ 0 (Meter) sein.');
  }
  return value;
}

export function addEdge(project: Project, draft: EdgeDraft): Project {
  const { fromNode, toNode } = checkEdgeFields(project, draft.from, draft.to, draft.from_port, draft.to_port);
  const id = (draft.id ?? '').trim() || suggestEdgeId(project);
  assertUnique(
    project.edges.map((edge) => edge.id),
    id,
    'Kanten-ID',
  );
  const role: EdgeRole =
    draft.role ?? (fromNode.system !== toNode.system ? 'supply' : 'power');
  if (!(EDGE_ROLES as readonly string[]).includes(role)) fail(`Unbekannte Rolle "${role}".`);
  const edge: Edge = {
    id,
    from: fromNode.id,
    to: toNode.id,
    system: fromNode.system,
    cable_type: cleanCableType(draft.cable_type),
    length_m: cleanLength(draft.length_m),
    role,
    ...compact({
      from_port: draft.from_port || undefined,
      to_port: draft.to_port || undefined,
      ring_id: draft.ring_id?.trim() || undefined,
      tag: draft.tag?.trim() || undefined,
      attrs: draft.attrs,
    }),
  };
  const next = clone(project);
  next.edges.push(edge);
  return next;
}

export type EdgePatch = Partial<Omit<Edge, 'id' | 'system'>> & { id?: string };

export function updateEdge(project: Project, id: string, patch: EdgePatch): Project {
  const current = requireEdge(project, id);
  const next = clone(project);
  const index = next.edges.findIndex((edge) => edge.id === id);
  const merged = compact({ ...current, ...patch }) as unknown as Edge;
  if (!merged.id || !merged.id.trim()) fail('Die Kanten-ID darf nicht leer sein.');
  merged.id = merged.id.trim();
  if (merged.id !== id) {
    assertUnique(
      next.edges.map((edge) => edge.id),
      merged.id,
      'Kanten-ID',
    );
  }
  const { fromNode, toNode } = checkEdgeFields(
    next,
    merged.from,
    merged.to,
    merged.from_port,
    merged.to_port,
  );
  merged.system = fromNode.system;
  merged.cable_type = cleanCableType(merged.cable_type);
  merged.length_m = cleanLength(merged.length_m);
  if (merged.role !== undefined && !(EDGE_ROLES as readonly string[]).includes(merged.role)) {
    fail(`Unbekannte Rolle "${merged.role}".`);
  }
  if (patch.role === undefined && patch.from !== undefined && current.from !== merged.from) {
    merged.role = fromNode.system !== toNode.system ? 'supply' : current.role ?? 'power';
  }
  if (merged.from_port === undefined) delete merged.from_port;
  if (merged.to_port === undefined) delete merged.to_port;
  if (merged.ring_id === undefined) delete merged.ring_id;
  if (merged.tag === undefined) delete merged.tag;
  if (merged.attrs === undefined) delete merged.attrs;
  if (merged.role === undefined) delete merged.role;
  next.edges[index] = merged;
  return next;
}

export function removeEdge(project: Project, id: string): Project {
  requireEdge(project, id);
  const next = clone(project);
  next.edges = next.edges.filter((edge) => edge.id !== id);
  return next;
}

// ---------------------------------------------------------------------------
// Ports

export interface PortDraft {
  id: string;
  direction: Port['direction'];
  device_type: string;
  label: string;
  bmk_product?: string;
  symbol?: string;
  attrs?: Record<string, unknown>;
}

function assertPortFields(node: ProjectNode, portId: string, excludePortId?: string): void {
  if (!portId.trim()) fail('Port-ID darf nicht leer sein.');
  const duplicate = (node.ports ?? []).some((port) => port.id === portId && port.id !== excludePortId);
  if (duplicate) fail(`Port "${portId}" ist an "${node.id}" bereits vergeben.`);
}

export function addPort(project: Project, nodeId: string, draft: PortDraft): Project {
  const node = requireNode(project, nodeId);
  const portId = draft.id.trim();
  assertPortFields(node, portId);
  if (!['in', 'out', 'inout'].includes(draft.direction)) fail(`Unbekannte Port-Richtung "${draft.direction}".`);
  const port: Port = {
    id: portId,
    direction: draft.direction,
    device_type: draft.device_type.trim() || 'TERMINAL',
    label: draft.label.trim() || portId,
    ...compact({
      bmk_product: draft.bmk_product?.trim() || undefined,
      symbol: draft.symbol?.trim() || undefined,
      attrs: draft.attrs,
    }),
  };
  return updateNode(project, nodeId, { ports: [...(node.ports ?? []), port] });
}

export type PortPatch = Partial<Omit<Port, 'id'>> & { id?: string };

export function updatePort(project: Project, nodeId: string, portId: string, patch: PortPatch): Project {
  const node = requireNode(project, nodeId);
  const index = (node.ports ?? []).findIndex((port) => port.id === portId);
  if (index < 0) fail(`Port "${portId}" existiert nicht an Knoten "${nodeId}".`);
  const current = node.ports![index]!;
  const merged = compact({ ...current, ...patch }) as unknown as Port;
  merged.id = (merged.id ?? '').trim() || portId;
  assertPortFields(node, merged.id, portId);
  merged.direction = merged.direction ?? current.direction;
  merged.device_type = (merged.device_type ?? '').trim() || current.device_type;
  merged.label = (merged.label ?? '').trim() || merged.id;
  const ports = [...node.ports!];
  ports[index] = merged;
  let next = updateNode(project, nodeId, { ports });
  if (merged.id !== portId) {
    next = clone(next);
    for (const edge of next.edges) {
      if (edge.from === nodeId && edge.from_port === portId) edge.from_port = merged.id;
      if (edge.to === nodeId && edge.to_port === portId) edge.to_port = merged.id;
    }
  }
  return next;
}

export function removePort(project: Project, nodeId: string, portId: string): Project {
  const node = requireNode(project, nodeId);
  if (!(node.ports ?? []).some((port) => port.id === portId)) {
    fail(`Port "${portId}" existiert nicht an Knoten "${nodeId}".`);
  }
  const remaining = (node.ports ?? []).filter((port) => port.id !== portId);
  let next = updateNode(project, nodeId, { ports: remaining.length > 0 ? remaining : undefined });
  next = clone(next);
  for (const edge of next.edges) {
    if (edge.from === nodeId && edge.from_port === portId) delete edge.from_port;
    if (edge.to === nodeId && edge.to_port === portId) delete edge.to_port;
  }
  return next;
}

// ---------------------------------------------------------------------------
// Spaces

export interface SpaceDraft {
  id: string;
  kind: SpaceKind;
  name: string;
  parent_id?: string;
  code?: string;
  attrs?: Record<string, unknown>;
}

function validateSpaceParent(
  project: Project,
  spaceId: string,
  kind: SpaceKind,
  parentId: string | undefined,
): void {
  if (!parentId) {
    if (kind !== 'building') fail('Geschosse und Räume benötigen ein übergeordnetes Element.');
    return;
  }
  if (parentId === spaceId) fail('Ein Raum kann nicht sein eigener Elternteil sein.');
  const parent = requireSpace(project, parentId);
  const expectedParentKind: SpaceKind | null =
    kind === 'floor' ? 'building' : kind === 'room' ? 'floor' : null;
  if (expectedParentKind === null) fail('Ein Gebäude kann kein übergeordnetes Element haben.');
  if (parent.kind !== expectedParentKind) {
    fail(
      `Ein ${kind === 'floor' ? 'Geschoss' : 'Raum'} kann nur unter einem ${expectedParentKind === 'building' ? 'Gebäude' : 'Geschoss'} hängen (nicht unter "${parent.id}" / ${parent.kind}).`,
    );
  }
}

export function addSpace(project: Project, draft: SpaceDraft): Project {
  const id = draft.id.trim();
  if (!id) fail('Die Raum-ID darf nicht leer sein.');
  assertUnique(
    project.spaces.map((space) => space.id),
    id,
    'Raum-ID',
  );
  if (!(SPACE_KINDS as readonly string[]).includes(draft.kind)) fail(`Unbekannte Raumart "${draft.kind}".`);
  if (!draft.name.trim()) fail('Name darf nicht leer sein.');
  validateSpaceParent(project, id, draft.kind, draft.parent_id);
  const space = compact({
    id,
    kind: draft.kind,
    name: draft.name.trim(),
    parent_id: draft.parent_id || undefined,
    code: draft.code?.trim() || undefined,
    attrs: draft.attrs,
  }) as unknown as Space;
  const next = clone(project);
  next.spaces.push(space);
  return next;
}

export type SpacePatch = Partial<Omit<Space, 'id'>> & { id?: string };

export function updateSpace(project: Project, id: string, patch: SpacePatch): Project {
  const current = requireSpace(project, id);
  const next = clone(project);
  const index = next.spaces.findIndex((space) => space.id === id);
  const merged = compact({ ...current, ...patch }) as unknown as Space;
  if (!merged.id || !merged.id.trim()) fail('Die Raum-ID darf nicht leer sein.');
  merged.id = merged.id.trim();
  if (!merged.name.trim()) fail('Name darf nicht leer sein.');
  if (merged.id !== id) {
    assertUnique(
      next.spaces.map((space) => space.id),
      merged.id,
      'Raum-ID',
    );
  }
  if (patch.parent_id !== undefined || patch.kind !== undefined || patch.id !== undefined) {
    validateSpaceParent(next, merged.id, merged.kind, merged.parent_id);
  }
  if (merged.parent_id === undefined) delete merged.parent_id;
  if (merged.code === undefined) delete merged.code;
  if (merged.attrs === undefined) delete merged.attrs;
  next.spaces[index] = merged;
  if (merged.id !== id) {
    for (const space of next.spaces) {
      if (space.parent_id === id) space.parent_id = merged.id;
    }
    for (const node of next.nodes) {
      if (node.location_id === id) node.location_id = merged.id;
    }
  }
  return next;
}

export function removeSpace(project: Project, id: string): Project {
  requireSpace(project, id);
  const children = project.spaces.filter((space) => space.parent_id === id);
  if (children.length > 0) {
    fail(`"${id}" enthält noch ${children.length} untergeordnete Struktur(en). Bitte zuerst leeren.`);
  }
  const devices = project.nodes.filter((node) => node.location_id === id);
  if (devices.length > 0) {
    fail(`"${id}" enthält noch ${devices.length} Gerät(e). Bitte zuerst verschieben oder löschen.`);
  }
  const next = clone(project);
  next.spaces = next.spaces.filter((space) => space.id !== id);
  return next;
}

export interface SpaceDeletionImpact {
  /** Der Ort selbst und alle untergeordneten Orte. */
  spaceIds: string[];
  /** Geräte in den betroffenen Räumen inklusive ihrer technischen Nachfahren. */
  nodeIds: string[];
  /** Kanten mit mindestens einem betroffenen Gerät. */
  edgeIds: string[];
}

function spaceDescendantIds(project: Project, rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const space of project.spaces) {
      if (space.parent_id && result.has(space.parent_id) && !result.has(space.id)) {
        result.add(space.id);
        changed = true;
      }
    }
  }
  return result;
}

/** Ermittelt den vollständigen Löschumfang eines Ortes inklusive Inhalt. */
export function spaceDeletionImpact(project: Project, id: string): SpaceDeletionImpact {
  requireSpace(project, id);
  const spaceIds = spaceDescendantIds(project, id);
  const nodeIds = new Set<string>();
  for (const node of project.nodes) {
    if (spaceIds.has(node.location_id)) nodeIds.add(node.id);
  }
  // Geräte können technisch unter einem Gerät in einem anderen Raum hängen.
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of project.nodes) {
      if (node.parent_id && nodeIds.has(node.parent_id) && !nodeIds.has(node.id)) {
        nodeIds.add(node.id);
        changed = true;
      }
    }
  }
  const edgeIds = project.edges
    .filter((edge) => nodeIds.has(edge.from) || nodeIds.has(edge.to))
    .map((edge) => edge.id);
  return { spaceIds: [...spaceIds], nodeIds: [...nodeIds], edgeIds };
}

/** Löscht einen Ort samt Unterorten, enthaltenen Geräten und angrenzenden Kanten. */
export function removeSpaceCascade(project: Project, id: string): Project {
  const impact = spaceDeletionImpact(project, id);
  const spaces = new Set(impact.spaceIds);
  const nodes = new Set(impact.nodeIds);
  const edges = new Set(impact.edgeIds);
  const next = clone(project);
  next.spaces = next.spaces.filter((space) => !spaces.has(space.id));
  next.nodes = next.nodes.filter((node) => !nodes.has(node.id));
  next.edges = next.edges.filter((edge) => !edges.has(edge.id));
  return next;
}
