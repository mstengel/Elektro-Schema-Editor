import addFormats from 'ajv-formats';
import Ajv2020, { type ErrorObject } from 'ajv/dist/2020.js';
import type { ValidationIssue } from './issues';

export const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);

export function formatInstancePath(instancePath: string): string {
  const segments = instancePath
    .split('/')
    .slice(1)
    .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
  let result = '';
  for (const segment of segments) {
    if (/^\d+$/.test(segment)) {
      result += `[${segment}]`;
    } else {
      result += result ? `.${segment}` : segment;
    }
  }
  return result;
}

function schemaKeywordToCode(keyword: string): string {
  return `SCHEMA_${keyword
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toUpperCase()}`;
}

export function mapAjvError(error: ErrorObject): ValidationIssue {
  const path = formatInstancePath(error.instancePath);
  const params = error.params as Record<string, unknown>;
  let message = error.message ?? 'Ungültiger Wert.';

  switch (error.keyword) {
    case 'required':
      message = `Pflichtfeld "${String(params.missingProperty)}" fehlt.`;
      break;
    case 'additionalProperties':
      message = `Unerlaubtes Feld "${String(params.additionalProperty)}".`;
      break;
    case 'enum': {
      const allowed = Array.isArray(params.allowedValues)
        ? params.allowedValues.map(String).join(', ')
        : '';
      message = `Wert ist nicht zulässig (erlaubt: ${allowed}).`;
      break;
    }
    case 'type':
      message = `Falscher Werttyp (erwartet: ${String(params.type)}).`;
      break;
    case 'minLength':
      message = `Wert ist zu kurz (Mindestlänge ${String(params.limit)}).`;
      break;
    case 'minimum':
      message = `Wert ist zu klein (Minimum ${String(params.limit)}).`;
      break;
    case 'minItems':
      message = `Liste enthält zu wenige Einträge (Minimum ${String(params.limit)}).`;
      break;
    case 'format':
      message = `Wert entspricht nicht dem Format "${String(params.format)}".`;
      break;
    case 'pattern':
      message = 'Wert entspricht nicht dem erforderlichen Muster.';
      break;
    case 'uniqueItems':
      message = 'Liste enthält doppelte Einträge.';
      break;
    default:
      break;
  }

  return {
    severity: 'error',
    code: schemaKeywordToCode(error.keyword),
    message: path ? `${path}: ${message}` : message,
    path: path || undefined,
  };
}

export function mapAjvErrors(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  if (!errors) return [];
  return errors.map(mapAjvError);
}
