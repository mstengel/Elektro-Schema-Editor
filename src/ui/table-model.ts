import { formatBmkTag, resolveProjectBmks } from '../domain/bmk';
import { resolveNodeSymbol, resolveProjectDefinitions } from '../domain/definitions';
import { buildSpaceIndex, spaceDisplayName, spacePathLabel } from '../domain/spaces';
import { buildNodeIndex, isInterfaceEdge } from '../domain/topology';
import type { Project } from '../domain/types';

export type TableId = 'nodes' | 'edges' | 'ports' | 'spaces';

export type TableCellValue = string | number | null;

export interface TableColumn {
  key: string;
  label: string;
  numeric: boolean;
}

export interface TableRow {
  id: string;
  /** Anzeigewerte je Spalte (bereits formatiert). */
  cells: string[];
  /** Sortierwerte je Spalte (Zahl, Text oder null). */
  sort: TableCellValue[];
  /** Durchsuchbarer Text über alle Zellen. */
  search: string;
}

export interface TableModel {
  id: TableId;
  label: string;
  columns: TableColumn[];
  rows: TableRow[];
}

export type TableSortDirection = 'asc' | 'desc';

export interface TableSortState {
  key: string;
  dir: TableSortDirection;
}

export const TABLE_ORDER: readonly TableId[] = ['nodes', 'edges', 'ports', 'spaces'];

export const TABLE_LABELS: Record<TableId, string> = {
  nodes: 'Knoten',
  edges: 'Kanten',
  ports: 'Ports',
  spaces: 'Spaces',
};

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString('de-DE', { maximumFractionDigits: 2 });
}

function displayText(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') return formatNumber(value);
  const text = String(value).trim();
  return text.length > 0 ? text : '—';
}

function rawSort(value: string | number | null | undefined): TableCellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

interface RowSeed {
  id: string;
  values: Array<string | number | null | undefined>;
}

function buildTable(
  id: TableId,
  columns: Array<{ key: string; label: string; numeric?: boolean }>,
  seeds: RowSeed[],
): TableModel {
  const fullColumns: TableColumn[] = columns.map((column) => ({
    key: column.key,
    label: column.label,
    numeric: Boolean(column.numeric),
  }));
  const rows: TableRow[] = seeds.map((seed) => {
    const cells = seed.values.map((value) => displayText(value));
    const sort = seed.values.map((value, index) => {
      if (fullColumns[index]?.numeric) {
        if (typeof value === 'number' && Number.isFinite(value)) return value;
        return null;
      }
      return rawSort(value);
    });
    return {
      id: seed.id,
      cells,
      sort,
      search: cells.join(' ').toLowerCase(),
    };
  });
  return { id, label: TABLE_LABELS[id], columns: fullColumns, rows };
}

/**
 * Erstellt die vier Tabellenansichten (Knoten, Kanten, Ports, Spaces) als
 * reine, deterministische Datenmodelle. Die Reihenfolge entspricht der
 * Projektreihenfolge (keine Sortierung).
 */
export function buildProjectTables(project: Project): Record<TableId, TableModel> {
  const spaceIndex = buildSpaceIndex(project.spaces);
  const bmks = resolveProjectBmks(project.nodes, spaceIndex.byId);
  const nodeIndex = buildNodeIndex(project.nodes);
  const defs = resolveProjectDefinitions(project);

  const spaceLabel = (spaceId: string): string => {
    const space = spaceIndex.byId.get(spaceId);
    if (!space) return spaceId;
    const path = spacePathLabel(space, spaceIndex.byId);
    return path || spaceDisplayName(space) || spaceId;
  };

  const nodeSeeds: RowSeed[] = [];
  const portSeeds: RowSeed[] = [];
  for (const node of project.nodes) {
    const resolved = bmks[node.id];
    const space = spaceIndex.byId.get(node.location_id);
    const room = space ? spaceLabel(node.location_id) : node.location_id;
    const ports = node.ports ?? [];
    nodeSeeds.push({
      id: node.id,
      values: [
        node.id,
        node.system,
        node.type,
        node.name,
        room,
        resolved?.tag,
        resolved ? formatBmkTag(resolved.bmk) : null,
        node.parent_id,
        node.power_w,
        resolveNodeSymbol(node, defs).symbol,
        ports.length,
      ],
    });
    ports.forEach((port, index) => {
      const terminal = port.attrs?.terminal;
      const terminalText =
        typeof terminal === 'string' || typeof terminal === 'number'
          ? String(terminal)
          : terminal === undefined || terminal === null
            ? null
            : JSON.stringify(terminal);
      portSeeds.push({
        id: `${node.id}:${port.id}:${index}`,
        values: [
          node.id,
          node.system,
          port.id,
          port.direction,
          port.device_type,
          port.label,
          port.symbol,
          terminalText,
        ],
      });
    });
  }

  const edgeSeeds: RowSeed[] = project.edges.map((edge) => {
    const from = nodeIndex.get(edge.from);
    const to = nodeIndex.get(edge.to);
    const reserve = edge.attrs?.reserve_pct;
    return {
      id: edge.id,
      values: [
        edge.id,
        edge.system,
        edge.role,
        edge.from,
        edge.to,
        edge.from_port,
        edge.to_port,
        edge.ring_id,
        edge.cable_type,
        edge.length_m,
        typeof reserve === 'number' && Number.isFinite(reserve) ? reserve : null,
        isInterfaceEdge(from, to) ? 'ja' : 'nein',
        edge.tag,
      ],
    };
  });

  const spaceSeeds: RowSeed[] = [...spaceIndex.byId.values()].map((space) => {
    const children = project.spaces.filter(
      (candidate) => candidate.parent_id === space.id && candidate.id !== space.id,
    ).length;
    return {
      id: space.id,
      values: [
        space.id,
        space.kind,
        space.name,
        space.code,
        space.parent_id,
        spacePathLabel(space, spaceIndex.byId),
        children,
      ],
    };
  });

  return {
    nodes: buildTable(
      'nodes',
      [
        { key: 'id', label: 'ID' },
        { key: 'system', label: 'Gewerk' },
        { key: 'type', label: 'Typ' },
        { key: 'name', label: 'Name' },
        { key: 'room', label: 'Raum' },
        { key: 'tag', label: 'Tag' },
        { key: 'bmk', label: 'BMK' },
        { key: 'parent_id', label: 'Übergeordnet' },
        { key: 'power_w', label: 'Leistung (W)', numeric: true },
        { key: 'symbol', label: 'Symbol' },
        { key: 'ports', label: 'Ports', numeric: true },
      ],
      nodeSeeds,
    ),
    edges: buildTable(
      'edges',
      [
        { key: 'id', label: 'ID' },
        { key: 'system', label: 'Gewerk' },
        { key: 'role', label: 'Rolle' },
        { key: 'from', label: 'Von' },
        { key: 'to', label: 'Nach' },
        { key: 'from_port', label: 'Port von' },
        { key: 'to_port', label: 'Port nach' },
        { key: 'ring_id', label: 'Ring' },
        { key: 'cable_type', label: 'Kabeltyp' },
        { key: 'length_m', label: 'Länge (m)', numeric: true },
        { key: 'reserve_pct', label: 'Reserve (%)', numeric: true },
        { key: 'interface', label: 'Schnittstelle' },
        { key: 'tag', label: 'Tag' },
      ],
      edgeSeeds,
    ),
    ports: buildTable(
      'ports',
      [
        { key: 'node', label: 'Knoten' },
        { key: 'system', label: 'Gewerk' },
        { key: 'port', label: 'Port' },
        { key: 'direction', label: 'Richtung' },
        { key: 'device_type', label: 'Gerätetyp' },
        { key: 'label', label: 'Label' },
        { key: 'symbol', label: 'Symbol' },
        { key: 'terminal', label: 'Klemme' },
      ],
      portSeeds,
    ),
    spaces: buildTable(
      'spaces',
      [
        { key: 'id', label: 'ID' },
        { key: 'kind', label: 'Art' },
        { key: 'name', label: 'Name' },
        { key: 'code', label: 'Code' },
        { key: 'parent_id', label: 'Übergeordnet' },
        { key: 'path', label: 'Pfad' },
        { key: 'children', label: 'Kinder', numeric: true },
      ],
      spaceSeeds,
    ),
  };
}

/** Filtert Zeilen über alle Zellen (UND-Verknüpfung der Suchbegriffe). */
export function filterTableRows(model: TableModel, query: string): TableRow[] {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return [...model.rows];
  return model.rows.filter((row) => tokens.every((token) => row.search.includes(token)));
}

function compareValues(a: TableCellValue, b: TableCellValue): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'de', { numeric: true, sensitivity: 'base' });
}

/**
 * Sortiert Zeilen stabil nach Spaltenschlüssel. `null`-Werte stehen am Ende;
 * bei Gleichstand bleibt die ursprüngliche Reihenfolge erhalten.
 */
export function sortTableRows(
  model: TableModel,
  rows: readonly TableRow[],
  sort: TableSortState | null,
): TableRow[] {
  if (!sort) return [...rows];
  const columnIndex = model.columns.findIndex((column) => column.key === sort.key);
  if (columnIndex < 0) return [...rows];
  const direction = sort.dir === 'desc' ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const a = left.row.sort[columnIndex] ?? null;
      const b = right.row.sort[columnIndex] ?? null;
      // null-Werte unabhängig von der Richtung ans Ende stellen.
      if (a === null && b === null) return left.index - right.index;
      if (a === null) return 1;
      if (b === null) return -1;
      return compareValues(a, b) * direction || left.index - right.index;
    })
    .map((entry) => entry.row);
}

export interface TableQueryResult {
  rows: TableRow[];
  total: number;
}

/** Wendet Filter und Sortierung in einem Schritt an. */
export function queryTable(
  model: TableModel,
  query: string,
  sort: TableSortState | null,
): TableQueryResult {
  const filtered = filterTableRows(model, query);
  return { rows: sortTableRows(model, filtered, sort), total: model.rows.length };
}
