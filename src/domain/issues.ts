export type IssueSeverity = 'error' | 'warning' | 'info';

export interface ValidationIssue {
  severity: IssueSeverity;
  code: string;
  message: string;
  /** Pfad im normalisierten Projekt, z. B. `nodes[2].ports[0].id`. */
  path?: string;
  /** 1-basierte Zeile/Spalte, falls aus Text-Parsing bekannt. */
  line?: number;
  column?: number;
  nodeId?: string;
  portId?: string;
  edgeId?: string;
  ringId?: string;
  symbolId?: string;
}

export function hasErrors(issues: readonly ValidationIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error');
}

export function countBySeverity(issues: readonly ValidationIssue[]): Record<IssueSeverity, number> {
  const counts: Record<IssueSeverity, number> = { error: 0, warning: 0, info: 0 };
  for (const issue of issues) {
    counts[issue.severity] += 1;
  }
  return counts;
}
