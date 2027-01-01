import { ajv, mapAjvErrors } from './ajv';
import { isKnownEn81346Class } from './en81346';
import { resolveProjectDefinitions } from './definitions';
import type { ValidationIssue } from './issues';
import type { NodeTypeDefinition, Project, SystemDefinition } from './types';
import templateSchema from './schemas/schema-template.schema.json';

export const SCHEMA_TEMPLATE_KIND = 'tga-schema-template';
export const SCHEMA_TEMPLATE_VERSION = 1;

/**
 * Tragbare Schema-Vorlage: nur Gewerke und Knotentypen einschließlich
 * Standardsymbolen und Attributdefinitionen, niemals Orte/Geräte/Kabel.
 */
export interface SchemaTemplate {
  kind: typeof SCHEMA_TEMPLATE_KIND;
  version: typeof SCHEMA_TEMPLATE_VERSION;
  systems: SystemDefinition[];
  node_types: NodeTypeDefinition[];
}

export interface SchemaTemplateAnalysis {
  valid: boolean;
  template: SchemaTemplate | null;
  issues: ValidationIssue[];
}

const validateTemplateSchema = ajv.compile<SchemaTemplate>(templateSchema);

/** Wirksame Definitionen eines Projekts als portable Vorlage. */
export function buildSchemaTemplate(project: Pick<Project, 'systems' | 'node_types'> & { nodes?: Project['nodes'] }): SchemaTemplate {
  const defs = resolveProjectDefinitions(project);
  return structuredClone({
    kind: SCHEMA_TEMPLATE_KIND,
    version: SCHEMA_TEMPLATE_VERSION,
    systems: defs.systems,
    node_types: defs.nodeTypes,
  });
}

export function validateSchemaTemplate(input: unknown): SchemaTemplateAnalysis {
  const issues: ValidationIssue[] = [];
  if (!validateTemplateSchema(input)) {
    issues.push(...mapAjvErrors(validateTemplateSchema.errors));
    return { valid: false, template: null, issues };
  }
  const template = input as SchemaTemplate;

  const systemIds = new Set<string>();
  template.systems.forEach((entry, index) => {
    if (systemIds.has(entry.id)) {
      issues.push({
        severity: 'error',
        code: 'E_DUPLICATE_SYSTEM_ID',
        message: `Gewerks-ID "${entry.id}" ist in der Schema-Datei mehrfach vergeben.`,
        path: `systems[${index}].id`,
      });
    }
    systemIds.add(entry.id);
  });

  const typeIds = new Set<string>();
  template.node_types.forEach((entry, index) => {
    if (typeIds.has(entry.id)) {
      issues.push({
        severity: 'error',
        code: 'E_DUPLICATE_NODE_TYPE_ID',
        message: `Knotentyp-ID "${entry.id}" ist in der Schema-Datei mehrfach vergeben.`,
        path: `node_types[${index}].id`,
      });
    }
    typeIds.add(entry.id);
    if (entry.en81346_class && !isKnownEn81346Class(entry.en81346_class)) {
      issues.push({
        severity: 'error',
        code: 'E_UNKNOWN_EN_CLASS',
        message: `Knotentyp "${entry.id}" verweist auf die unbekannte EN-81346-Klasse "${entry.en81346_class}".`,
        path: `node_types[${index}].en81346_class`,
      });
    }
    const attributeKeys = new Set<string>();
    (entry.attribute_defs ?? []).forEach((attribute, attrIndex) => {
      if (attributeKeys.has(attribute.key)) {
        issues.push({
          severity: 'error',
          code: 'E_DUPLICATE_ATTRIBUTE_KEY',
          message: `Attributschlüssel "${attribute.key}" ist am Knotentyp "${entry.id}" mehrfach vergeben.`,
          path: `node_types[${index}].attribute_defs[${attrIndex}].key`,
        });
      }
      attributeKeys.add(attribute.key);
    });
  });

  const valid = !issues.some((issue) => issue.severity === 'error');
  return { valid, template: valid ? template : null, issues };
}

export function parseSchemaTemplate(text: string): SchemaTemplateAnalysis {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      valid: false,
      template: null,
      issues: [
        {
          severity: 'error',
          code: 'SCHEMA_TEMPLATE_JSON',
          message: `Schema-Datei ist kein gültiges JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  return validateSchemaTemplate(parsed);
}

export function serializeSchemaTemplate(project: Pick<Project, 'systems' | 'node_types'> & { nodes?: Project['nodes'] }): string {
  const analysis = validateSchemaTemplate(buildSchemaTemplate(project));
  if (!analysis.valid || !analysis.template) {
    const first = analysis.issues[0];
    throw new Error(first ? `${first.message}` : 'Die Schema-Definitionen sind ungültig.');
  }
  return `${JSON.stringify(analysis.template, null, 2)}\n`;
}
