import { DEFINITION_ID_PATTERN, resolveProjectDefinitions } from '../domain/definitions';
import type { Project } from '../domain/types';
import { escapeAttribute, escapeHtml } from '../render/escape';
import { systemStyleFor } from '../render/palette';

/** Technische CSS-Klasse für ein Gewerk; bleibt als Marker erhalten. */
export function systemCssClass(system: string): string {
  return DEFINITION_ID_PATTERN.test(system) ? `sys-${system}` : 'sys-unknown';
}

/**
 * Farbiger Gewerks-Pill. Die Farbe kommt ausschließlich aus der
 * Projektdefinition (Inline-CSS-Variablen), nicht aus festen CSS-Klassen.
 */
export function systemPillHtml(
  project: Pick<Project, 'systems'> | null | undefined,
  system: string | null | undefined,
): string {
  if (!system) return '<span class="pill pill-neutral">—</span>';
  const def = project ? resolveProjectDefinitions(project).systemById.get(system) : undefined;
  const label = def?.label?.trim() || system;
  const title = def && def.label && def.label !== system ? `${system} · ${def.label}` : system;
  return `<span class="pill system-pill ${systemCssClass(system)}" style="${systemStyleFor(def)}" title="${escapeAttribute(title)}" data-system="${escapeAttribute(system)}">${escapeHtml(label)}</span>`;
}
