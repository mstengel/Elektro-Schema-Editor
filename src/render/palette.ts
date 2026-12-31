import { normalizeHexColor } from '../domain/definitions';
import type { SystemDefinition } from '../domain/types';

export const FALLBACK_SYSTEM_COLOR = '#475569';

/** Farbvorschläge für die Gewerksverwaltung; eigene Hex-Werte bleiben möglich. */
export const SYSTEM_COLOR_PRESETS: readonly { color: string; label: string }[] = [
  { color: '#b45309', label: 'Orange' },
  { color: '#b91c1c', label: 'Rot' },
  { color: '#be123c', label: 'Beere' },
  { color: '#c026d3', label: 'Magenta' },
  { color: '#6d28d9', label: 'Violett' },
  { color: '#4338ca', label: 'Indigo' },
  { color: '#1d4ed8', label: 'Blau' },
  { color: '#0369a1', label: 'Himmelblau' },
  { color: '#0e7490', label: 'Türkis' },
  { color: '#0f766e', label: 'Petrol' },
  { color: '#15803d', label: 'Grün' },
  { color: '#4d7c0f', label: 'Oliv' },
  { color: '#a16207', label: 'Ocker' },
  { color: '#475569', label: 'Schiefer' },
];

function hexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeHexColor(hex) ?? FALLBACK_SYSTEM_COLOR;
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

function rgbToHex(rgb: [number, number, number]): string {
  return `#${rgb
    .map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** Mischt zwei Hex-Farben; `ratio = 0` liefert `a`, `ratio = 1` liefert `b`. */
export function mixHex(a: string, b: string, ratio: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const t = Math.max(0, Math.min(1, ratio));
  return rgbToHex([ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t]);
}

export interface SystemPalette {
  accent: string;
  bg: string;
  soft: string;
  border: string;
  ink: string;
}

/** Leitet alle Darstellungsstufen deterministisch aus der einen Gewerksfarbe ab. */
export function deriveSystemPalette(color: string): SystemPalette {
  const accent = normalizeHexColor(color) ?? FALLBACK_SYSTEM_COLOR;
  return {
    accent,
    bg: mixHex(accent, '#ffffff', 0.92),
    soft: mixHex(accent, '#ffffff', 0.78),
    border: mixHex(accent, '#ffffff', 0.35),
    ink: mixHex(accent, '#0f172a', 0.55),
  };
}

/** Inline-CSS-Variablen für ein Gewerk; die Farbe ist validiert bzw. fällt zurück. */
export function systemCssStyle(color: string): string {
  const palette = deriveSystemPalette(color);
  return `--sys:${palette.accent};--sys-bg:${palette.bg};--sys-soft:${palette.soft};--sys-border:${palette.border};--sys-ink:${palette.ink}`;
}

export function systemStyleFor(def: Pick<SystemDefinition, 'color'> | undefined): string {
  return systemCssStyle(def?.color ?? FALLBACK_SYSTEM_COLOR);
}

/** Farb-Pill für HTML (nicht SVG) mit derselben abgeleiteten Palette. */
export function systemPillStyle(color: string): string {
  const palette = deriveSystemPalette(color);
  return [
    `--sys:${palette.accent}`,
    `--sys-bg:${palette.bg}`,
    `--sys-soft:${palette.soft}`,
    `--sys-border:${palette.border}`,
    `--sys-ink:${palette.ink}`,
  ].join(';');
}
