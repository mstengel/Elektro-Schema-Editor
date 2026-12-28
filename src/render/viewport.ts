import type { DiagramLayout, LayoutNode } from './layout-types';

export const MIN_ZOOM = 0.06;
/** Automatische Ansicht nach dem Laden/Layoutwechsel: lieber lesbar als winzig eingepasst. */
export const READABLE_MIN_ZOOM = 0.6;
const FIT_PADDING = 34;

export interface ViewportTransform {
  x: number;
  y: number;
  scale: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Wählt das sichtbare Wurzelgerät (z. B. HVP, BMZ, DDC) für die lesbare Anfangsansicht. */
function rootAnchor(layout: DiagramLayout): LayoutNode | null {
  const visible = layout.nodes.filter((node) => !node.ghost);
  if (visible.length === 0) return null;
  const explicit = visible.find((node) => node.parentId === null && node.depth === 0);
  if (explicit) return explicit;
  const parentless = visible.find((node) => node.parentId === null);
  if (parentless) return parentless;
  return visible.reduce((best, node) => (node.depth < best.depth ? node : best));
}

/**
 * Berechnet die Einpass- oder lesbare Anfangsansicht einer Zeichenfläche.
 *
 * Reicht der Platz bei lesbarem Zoom (60 %) nicht für das ganze Diagramm,
 * beginnt die Technikansicht beim Wurzelgerät (z. B. HVP-01) statt in einem
 * beliebigen mittleren Zweig. Die Ortsansicht beginnt weiterhin oben links
 * beim Gebäude. „Einpassen“ (`full`) zeigt immer das gesamte Diagramm.
 */
export function fitLayoutToCanvas(
  layout: DiagramLayout,
  width: number,
  height: number,
  full: boolean,
): ViewportTransform {
  const bounds = layout.bounds;
  const paddedWidth = Math.max(width - FIT_PADDING * 2, 1);
  const paddedHeight = Math.max(height - FIT_PADDING * 2, 1);
  const fitScale = clamp(
    Math.min(paddedWidth / Math.max(bounds.width, 1), paddedHeight / Math.max(bounds.height, 1)),
    MIN_ZOOM,
    1,
  );

  if (full || fitScale >= READABLE_MIN_ZOOM) {
    return {
      scale: fitScale,
      x: (width - bounds.width * fitScale) / 2 - bounds.minX * fitScale,
      y: (height - bounds.height * fitScale) / 2 - bounds.minY * fitScale,
    };
  }

  const scale = READABLE_MIN_ZOOM;
  if (layout.viewMode !== 'technik') {
    const scaledHeight = bounds.height * scale;
    const fitsVertically = scaledHeight <= height - FIT_PADDING * 2;
    return {
      scale,
      x: FIT_PADDING - bounds.minX * scale,
      y: fitsVertically
        ? (height - scaledHeight) / 2 - bounds.minY * scale
        : FIT_PADDING - bounds.minY * scale,
    };
  }

  const root = rootAnchor(layout);
  const contentWidth = bounds.width * scale;
  const contentHeight = bounds.height * scale;
  // Im Flächenlayout steht die Wurzelkarte oben links in ihrem gedachten
  // Bereich; ihr Kartenanfang ist der sinnvolle Anker, nicht ihre Mitte.
  const anchorTopLeft = layout.layoutMode === 'aspect2d';

  let x: number;
  if (contentWidth <= width - FIT_PADDING * 2) {
    // Horizontal passt das Diagramm: zentrieren.
    x = (width - contentWidth) / 2 - bounds.minX * scale;
  } else {
    // Sonst horizontal beim Wurzelgerät beginnen, ohne leeren Rand zu zeigen.
    const desiredX = FIT_PADDING - (root?.x ?? bounds.minX) * scale;
    const minX = width - FIT_PADDING - bounds.maxX * scale;
    const maxX = FIT_PADDING - bounds.minX * scale;
    x = clamp(desiredX, minX, maxX);
  }

  let y: number;
  if (contentHeight <= height - FIT_PADDING * 2) {
    // Vertikal passt das Diagramm: zentrieren.
    y = (height - contentHeight) / 2 - bounds.minY * scale;
  } else if (root) {
    // Wurzelgerät anpeilen, aber nicht über die Diagrammgrenzen hinaus.
    const desiredY = anchorTopLeft
      ? FIT_PADDING - root.y * scale
      : height / 2 - (root.y + root.height / 2) * scale;
    const minY = height - FIT_PADDING - bounds.maxY * scale;
    const maxY = FIT_PADDING - bounds.minY * scale;
    y = clamp(desiredY, minY, maxY);
  } else {
    y = FIT_PADDING - bounds.minY * scale;
  }

  return { scale, x, y };
}
