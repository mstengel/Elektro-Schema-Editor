export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeAttribute(value: unknown): string {
  return escapeHtml(value).replace(/\r/g, '&#13;').replace(/\n/g, '&#10;');
}

/** Kürzt Formatierzahlen auf eine kompakte, deterministische Darstellung. */
export function formatCoord(value: number): string {
  return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '0';
}

export function formatDecimal(value: number, maximumFractionDigits = 1): string {
  return value.toLocaleString('de-DE', { maximumFractionDigits });
}
