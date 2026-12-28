export interface NormalizeResult {
  /** Flaches Projekt-Dokument; bei ungültiger Struktur bestmöglich normalisiert. */
  project: unknown;
  issues: NormalizationIssue[];
}

export interface NormalizationIssue {
  severity: 'error';
  code: string;
  message: string;
  path?: string;
  nodeId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

interface FlattenOptions {
  collection: 'nodes' | 'spaces';
  itemLabel: string;
}

function flattenCollection(
  rawItems: unknown[],
  issues: NormalizationIssue[],
  options: FlattenOptions,
): unknown[] {
  const flatItems: unknown[] = [];
  const activeObjects = new Set<object>();

  const visit = (
    rawItem: unknown,
    inheritedParentId: string | undefined,
    sourcePath: string,
  ): void => {
    if (!isRecord(rawItem)) {
      flatItems.push(rawItem);
      return;
    }

    if (activeObjects.has(rawItem)) {
      issues.push({
        severity: 'error',
        code: 'E_NESTING_CYCLE',
        message: `Zyklische Objektverschachtelung in children (${options.itemLabel}) erkannt.`,
        path: sourcePath,
      });
      return;
    }

    activeObjects.add(rawItem);
    const item: Record<string, unknown> = { ...rawItem };
    const hasChildren = Object.prototype.hasOwnProperty.call(item, 'children');
    const children = item.children;
    delete item.children;

    if (hasChildren && children !== undefined && !Array.isArray(children)) {
      issues.push({
        severity: 'error',
        code: 'E_INVALID_CHILDREN',
        message: 'children muss eine Liste sein.',
        path: `${sourcePath}.children`,
        nodeId: options.collection === 'nodes' ? validId(item.id) : undefined,
      });
    }

    const ownId = validId(item.id);

    if (inheritedParentId !== undefined) {
      if (Object.prototype.hasOwnProperty.call(item, 'parent_id')) {
        issues.push({
          severity: 'error',
          code: 'E_PARENT_CONFLICT',
          message:
            options.collection === 'nodes'
              ? 'Ein verschachtelter Knoten darf kein zusätzliches parent_id tragen; die Hierarchie kommt aus children.'
              : 'Ein verschachtelter Raum darf kein zusätzliches parent_id tragen; die Hierarchie kommt aus children.',
          path: sourcePath,
          nodeId: options.collection === 'nodes' ? ownId : undefined,
        });
      }
      item.parent_id = inheritedParentId;
    }

    flatItems.push(item);

    if (Array.isArray(children)) {
      children.forEach((child, childIndex) => {
        visit(child, ownId, `${sourcePath}.children[${childIndex}]`);
      });
    }

    activeObjects.delete(rawItem);
  };

  rawItems.forEach((item, index) => {
    visit(item, undefined, `${options.collection}[${index}]`);
  });

  return flatItems;
}

/**
 * Wandelt das Editor-Format mit verschachtelten `children` in das kanonische
 * flache Projektmodell mit `parent_id` um – getrennt für die räumliche Struktur
 * (`spaces`) und die technischen Betriebsmittel (`nodes`). Die Funktion ist
 * absichtlich fehlertolerant: Strukturfehler werden als Issues gemeldet und das
 * Ergebnis anschließend zusätzlich gegen das JSON Schema validiert.
 */
export function normalizeProjectDocument(input: unknown): NormalizeResult {
  const issues: NormalizationIssue[] = [];

  if (!isRecord(input)) {
    return { project: input, issues };
  }

  const root: Record<string, unknown> = { ...input };

  if (Array.isArray(root.nodes)) {
    root.nodes = flattenCollection(root.nodes, issues, {
      collection: 'nodes',
      itemLabel: 'Knoten',
    });
  }
  if (Array.isArray(root.spaces)) {
    root.spaces = flattenCollection(root.spaces, issues, {
      collection: 'spaces',
      itemLabel: 'Raum',
    });
  }

  return { project: root, issues };
}
