import { describe, expect, it } from 'vitest';
import projectJson from '../src/data/examples/project.json';
import {
  buildProjectTables,
  filterTableRows,
  queryTable,
  sortTableRows,
  TABLE_ORDER,
} from '../src/ui/table-model';
import type { Project } from '../src/domain/types';

const project = projectJson as unknown as Project;

function cellsOf(row: { cells: string[] }): string[] {
  return row.cells;
}

describe('Tabellenmodell (Editor-Tabellen)', () => {
  it('baut Knoten-, Kanten-, Port- und Space-Tabellen aus dem Projekt', () => {
    const tables = buildProjectTables(project);
    expect(TABLE_ORDER).toEqual(['nodes', 'edges', 'ports', 'spaces']);
    expect(tables.nodes.rows).toHaveLength(215);
    expect(tables.edges.rows).toHaveLength(214);
    expect(tables.ports.rows).toHaveLength(26);
    expect(tables.spaces.rows).toHaveLength(43);
    expect(tables.nodes.columns.map((column) => column.key)).toContain('bmk');
    expect(tables.edges.columns.map((column) => column.key)).toContain('cable_type');
  });

  it('füllt die Knotenzeile mit BMK, Raum, Leistung und Symbol', () => {
    const tables = buildProjectTables(project);
    const row = tables.nodes.rows.find((candidate) => candidate.cells[0] === 'UV-EG-01')!;
    const index = (key: string): number => tables.nodes.columns.findIndex((column) => column.key === key);
    expect(row).toBeDefined();
    expect(row.cells[index('system')]).toBe('ELT');
    expect(row.cells[index('type')]).toBe('UV');
    expect(row.cells[index('tag')]).toBe('=ELT+EG.02-UV01');
    expect(row.cells[index('bmk')]).toBe('=ELT+EG.02-UV01');
    expect(row.cells[index('room')]).toContain('Flur EG Nord');
    expect(row.cells[index('room')]).toContain('Bürogebäude');
    expect(row.cells[index('power_w')]).toBe('9.000');
    expect(row.sort[index('power_w')]).toBe(9000);
    expect(row.cells[index('ports')]).toBe('5');
    expect(row.sort[index('ports')]).toBe(5);
  });

  it('kennzeichnet Ring- und Schnittstellenkanten in der Kantentabelle', () => {
    const tables = buildProjectTables(project);
    const col = (key: string): number => tables.edges.columns.findIndex((column) => column.key === key);
    const interfaceRow = tables.edges.rows.find((row) => row.cells[0] === 'K-401')!;
    expect(interfaceRow.cells[col('interface')]).toBe('ja');
    expect(interfaceRow.cells[col('role')]).toBe('supply');
    expect(interfaceRow.cells[col('length_m')]).toBe('6,5');
    expect(interfaceRow.sort[col('length_m')]).toBe(6.5);
    const ringRow = tables.edges.rows.find((row) => row.cells[col('ring_id')] === 'L1')!;
    expect(ringRow).toBeDefined();
    expect(tables.edges.rows.filter((row) => row.cells[col('ring_id')] === 'L1')).toHaveLength(41);
    expect(tables.edges.rows.find((row) => row.cells[0] === 'K-001')!.cells[col('interface')]).toBe('nein');
  });

  it('listet Ports mit Gerätetyp, Klemme und Symbol', () => {
    const tables = buildProjectTables(project);
    const col = (key: string): number => tables.ports.columns.findIndex((column) => column.key === key);
    const portRow = tables.ports.rows.find(
      (row) => row.cells[col('node')] === 'UV-EG-01' && row.cells[col('port')] === 'F5',
    )!;
    expect(portRow).toBeDefined();
    expect(portRow.cells[col('device_type')]).toBe('MCB');
    expect(portRow.cells[col('symbol')]).toBe('elt.mcb');
    expect(portRow.cells[col('terminal')]).toBe('X1:13-15');
    const rcdRow = tables.ports.rows.find((row) => row.cells[col('device_type')] === 'RCD')!;
    expect(rcdRow.cells[col('node')]).toBe('HVP-01');
    expect(rcdRow.cells[col('port')]).toBe('F5');
    expect(tables.ports.rows.filter((row) => row.cells[col('device_type')] === 'RCD')).toHaveLength(1);
  });

  it('baut Raumhierarchie mit Pfad und Kinderzahl in der Spaces-Tabelle ab', () => {
    const tables = buildProjectTables(project);
    const col = (key: string): number => tables.spaces.columns.findIndex((column) => column.key === key);
    const building = tables.spaces.rows.find((row) => row.cells[0] === 'BLDG-01')!;
    expect(building.cells[col('kind')]).toBe('building');
    expect(building.cells[col('children')]).toBe('2');
    expect(building.sort[col('children')]).toBe(2);
    const room = tables.spaces.rows.find((row) => row.cells[0] === 'EG-01')!;
    expect(room.cells[col('path')]).toContain('Bürogebäude');
    expect(room.cells[col('code')]).toBe('EG.01');
  });

  it('filtert über alle Zellen mit UND-Verknüpfung mehrerer Suchbegriffe', () => {
    const tables = buildProjectTables(project);
    expect(filterTableRows(tables.nodes, 'gma')).toHaveLength(41);
    expect(filterTableRows(tables.nodes, 'elt')).toHaveLength(148);
    expect(filterTableRows(tables.nodes, 'GMA Rauchmelder')).toHaveLength(36);
    expect(filterTableRows(tables.nodes, 'ELT Steckdose')).toHaveLength(42);
    expect(filterTableRows(tables.nodes, '  ')).toHaveLength(215);
    expect(filterTableRows(tables.nodes, 'gibt-es-nicht')).toHaveLength(0);
    expect(filterTableRows(tables.edges, 'K-401')).toHaveLength(1);
    expect(filterTableRows(tables.spaces, 'Technikraum EG')).toHaveLength(1);
  });

  it('sortiert numerisch, stabil und stellt null-Werte ans Ende', () => {
    const tables = buildProjectTables(project);
    const powerIndex = tables.nodes.columns.findIndex((column) => column.key === 'power_w');
    const desc = sortTableRows(tables.nodes, tables.nodes.rows, { key: 'power_w', dir: 'desc' });
    expect(desc.slice(0, 4).map((row) => row.sort[powerIndex])).toEqual([9000, 9000, 9000, 9000]);
    expect(desc[desc.length - 1]!.sort[powerIndex]).toBeNull();
    const asc = sortTableRows(tables.nodes, tables.nodes.rows, { key: 'power_w', dir: 'asc' });
    expect(asc[0]!.sort[powerIndex]).toBe(9000);
    expect(asc[asc.length - 1]!.sort[powerIndex]).toBeNull();
    // Stabile Reihenfolge unter den vier 9000-Werten (Projektreihenfolge)
    const originalOrder = tables.nodes.rows.filter((row) => row.sort[powerIndex] === 9000).map((row) => row.id);
    expect(asc.slice(0, 4).map((row) => row.id)).toEqual(originalOrder);
    // Textsuche + numerische Sortierung kombiniert
    const result = queryTable(tables.edges, 'gma l1', { key: 'length_m', dir: 'asc' });
    expect(result.total).toBe(214);
    expect(result.rows).toHaveLength(41);
    const lengths = result.rows.map((row) => row.sort[tables.edges.columns.findIndex((c) => c.key === 'length_m')]);
    expect(lengths).toEqual([...lengths].sort((a, b) => Number(a) - Number(b)));
  });

  it('behandelt Zeilen mit fehlenden Werten und unbekannte Sortierschlüssel robust', () => {
    const tables = buildProjectTables(project);
    const row = tables.nodes.rows.find((candidate) => candidate.cells[0] === 'UV-EG-01')!;
    expect(cellsOf(row)).toContain('ELT');
    const unchanged = sortTableRows(tables.nodes, tables.nodes.rows, { key: 'unbekannt', dir: 'asc' });
    expect(unchanged.map((entry) => entry.id)).toEqual(tables.nodes.rows.map((entry) => entry.id));
    const noSort = sortTableRows(tables.nodes, tables.nodes.rows, null);
    expect(noSort.map((entry) => entry.id)).toEqual(tables.nodes.rows.map((entry) => entry.id));
  });
});
