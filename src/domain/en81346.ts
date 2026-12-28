import rawTable from '../data/en81346_classes.json';

export interface En81346Class {
  letter: string;
  label: string;
  description: string;
}

export interface En81346Table {
  version: string;
  note?: string;
  classes: En81346Class[];
  mappings: {
    nodeTypes: Record<string, string | null>;
    portDeviceTypes: Record<string, string | null>;
  };
}

export const en81346Table = rawTable as En81346Table;

export function isKnownEn81346Class(letter: string, table: En81346Table = en81346Table): boolean {
  return table.classes.some((entry) => entry.letter === letter);
}

export function getClassLabel(letter: string, table: En81346Table = en81346Table): string | null {
  return table.classes.find((entry) => entry.letter === letter)?.label ?? null;
}

export function getExpectedNodeClass(
  type: string,
  table: En81346Table = en81346Table,
): string | null {
  return table.mappings.nodeTypes[type] ?? null;
}

export function getExpectedPortClass(
  deviceType: string,
  table: En81346Table = en81346Table,
): string | null {
  return table.mappings.portDeviceTypes[deviceType] ?? null;
}
