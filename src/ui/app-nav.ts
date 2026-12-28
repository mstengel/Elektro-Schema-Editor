import type { System } from '../domain/types';
import type { ProjectAnalysis } from '../domain/validation';
import { escapeAttribute, escapeHtml } from '../render/escape';

export type NavKey = 'technik' | 'ort' | 'editor' | 'symbole' | 'berichte' | 'diagnose';

export interface TopbarProjectInfo {
  name: string;
  version: string;
  updatedAt: string;
}

export function validationBadgeState(analysis: ProjectAnalysis): {
  valid: boolean;
  html: string;
  title: string;
} {
  const issues = analysis.issues;
  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const warningCount = issues.filter((issue) => issue.severity === 'warning').length;
  const infoCount = issues.filter((issue) => issue.severity === 'info').length;
  const valid = analysis.valid && errorCount === 0;
  return {
    valid,
    html: valid
      ? `✓ Daten gültig${warningCount + infoCount > 0 ? ` · ${warningCount + infoCount} Hinweise` : ''}`
      : `✕ ${errorCount} Fehler`,
    title: valid
      ? 'Schema- und semantische Prüfung ohne Fehler. Details unter „Daten & Prüfung“.'
      : 'Es liegen Validierungsfehler vor.',
  };
}

export function updateValidationBadge(element: HTMLElement | null, analysis: ProjectAnalysis): void {
  if (!element) return;
  const state = validationBadgeState(analysis);
  element.className = `validation-badge ${state.valid ? 'is-valid' : 'is-invalid'}`;
  element.innerHTML = state.html;
  element.title = state.title;
}

function navLink(key: NavKey, href: string, label: string, active: NavKey): string {
  const isActive = key === active;
  return `<a class="view-btn${isActive ? ' is-active' : ''}" href="${escapeAttribute(href)}"${isActive ? ' aria-current="page"' : ''}>${escapeHtml(label)}</a>`;
}

/** Navigation zwischen Diagramm-, Editor-, Symbol-, Berichts- und Prüfansicht. */
export function navLinksHtml(active: NavKey, system: System = 'ELT'): string {
  return [
    navLink('technik', `#technik/${system}`, 'Technik', active),
    navLink('ort', '#ort', 'Ort', active),
    navLink('editor', '#editor', 'Editor', active),
    navLink('symbole', '#symbole', 'Symbole', active),
    navLink('berichte', '#berichte', 'Berichte', active),
  ].join('');
}

/**
 * Gemeinsame Kopfzeile für die M3-Seiten (Editor, Symbole, Berichte). Das
 * Diagramm nutzt dieselbe Optik mit eigenen Ansichtsschaltern.
 */
export function renderTopbar(options: {
  active: NavKey;
  project: TopbarProjectInfo | null;
  analysis: ProjectAnalysis | null;
  subtitle?: string;
  system?: System;
}): string {
  const badge = options.analysis ? validationBadgeState(options.analysis) : null;
  const project = options.project;
  return `<header class="diagram-topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">TGA</span>
      <div class="brand-text">
        <strong>TGA-Schema-Explorer</strong>
        <span>${escapeHtml(options.subtitle ?? 'Meilenstein 3 · Editor, Symbole & Berichte')}</span>
      </div>
    </div>
    <div class="topbar-project">
      <span class="topbar-project-name">${escapeHtml(project?.name ?? 'Kein Projekt')}</span>
      <span class="topbar-project-meta">${project ? `Version ${escapeHtml(project.version)} · Stand ${escapeHtml(project.updatedAt)}` : ''}</span>
    </div>
    <div class="topbar-actions">
      <nav class="view-switch" aria-label="Hauptnavigation">${navLinksHtml(options.active, options.system ?? 'ELT')}</nav>
      <span class="validation-badge ${badge ? (badge.valid ? 'is-valid' : 'is-invalid') : ''}" id="topbar-validation"${badge ? ` title="${escapeAttribute(badge.title)}"` : ''}>${badge ? badge.html : ''}</span>
      <a class="btn btn-ghost" href="#diagnose">Daten &amp; Prüfung</a>
    </div>
  </header>`;
}

export function projectInfoOf(analysis: ProjectAnalysis): TopbarProjectInfo | null {
  const project = analysis.project;
  if (!project) return null;
  return {
    name: project.meta.project,
    version: project.meta.version,
    updatedAt: project.meta.updated_at,
  };
}
