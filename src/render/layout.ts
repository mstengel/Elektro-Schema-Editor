import { resolveProjectDefinitions } from '../domain/definitions';
import type { Project } from '../domain/types';
import { computeAspect2dLayout } from './layout-aspect2d';
import { computeOrtLayout } from './layout-ort';
import { computeTechnikLayout } from './layout-technik';
import type { DiagramFilters, DiagramLayout, DiagramLayoutOptions } from './layout-types';

export * from './layout-types';
export {
  EMBEDDED_PAD_TOP,
  EMBEDDED_ROW_GAP,
  EMBEDDED_ROW_HEIGHT,
  GROUP_BAR_HEIGHT,
  PORT_BAR_HEIGHT,
  cardBadgeWidth,
  edgeLabelLines,
  embeddedPanelHeight,
  embeddedRowText,
  interfaceFooterHeight,
  measureEdgeLabel,
  measureEdgeTagPill,
  measureNodeCard,
  portDisplayText,
  portSide,
  portSize,
} from './layout-measure';
export { chooseAutoLayout, layoutFitScore, resolveDirection, roleLabel } from './layout-technik';
export { resolveTargetAspect } from './layout-aspect2d';

/** Standardfilter: alle definierten Gewerke, Elementtypen und Geschosse sichtbar. */
export function createDefaultFilters(project: Project): DiagramFilters {
  const defs = resolveProjectDefinitions(project);
  const systems = Object.fromEntries(defs.systems.map((system) => [system.id, true])) as DiagramFilters['systems'];
  const types = Object.fromEntries(defs.nodeTypes.map((type) => [type.id, true])) as DiagramFilters['types'];
  const floors: Record<string, boolean> = {};
  for (const space of project.spaces) {
    if (space.kind === 'floor') floors[space.id] = true;
  }
  return { systems, types, floors };
}

/**
 * Verteilt auf Ortsansicht (Raster), deterministisches Flächenlayout
 * (`aspect2d`, Standard) und klassisches ELK-Layered (`elk`, Fallback).
 */
export function computeDiagramLayout(
  project: Project,
  options: DiagramLayoutOptions,
): Promise<DiagramLayout> {
  if (options.viewMode === 'ort') return Promise.resolve(computeOrtLayout(project, options));
  if (options.layoutMode === 'elk') return computeTechnikLayout(project, options);
  return computeAspect2dLayout(project, options);
}
