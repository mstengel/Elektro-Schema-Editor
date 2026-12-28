import { parse as parseJsonWithErrors, type ParseError } from 'jsonc-parser';
import { parseDocument } from 'yaml';
import type { ValidationIssue } from './issues';

export type SourceFormat = 'yaml' | 'json';

export interface TextParseResult {
  ok: boolean;
  value?: unknown;
  issues: ValidationIssue[];
}

function lineColumnAt(text: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const before = text.slice(0, clamped);
  const lines = before.split('\n');
  return { line: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
}

function parseJson(text: string): TextParseResult {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value, issues: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const positionMatch = /position (\d+)/i.exec(message);
    const lineMatch = /line (\d+) column (\d+)/i.exec(message);
    let location: { line: number; column: number } | undefined;
    if (lineMatch) {
      location = { line: Number(lineMatch[1]), column: Number(lineMatch[2]) };
    } else if (positionMatch) {
      location = lineColumnAt(text, Number(positionMatch[1]));
    } else {
      const parseErrors: ParseError[] = [];
      parseJsonWithErrors(text, parseErrors, {
        disallowComments: true,
        allowTrailingComma: false,
        allowEmptyContent: false,
      });
      const offset = parseErrors[0]?.offset;
      if (offset !== undefined) {
        location = lineColumnAt(text, offset);
      }
    }
    return {
      ok: false,
      issues: [
        {
          severity: 'error',
          code: 'E_JSON_PARSE',
          message: `JSON konnte nicht geparst werden: ${message}`,
          line: location?.line,
          column: location?.column,
        },
      ],
    };
  }
}

function yamlErrorLocation(text: string, error: unknown): { line?: number; column?: number } {
  if (typeof error !== 'object' || error === null) return {};
  const detail = error as {
    linePos?: Array<{ line: number; col: number }>;
    pos?: Array<number | undefined>;
  };
  const linePos = detail.linePos?.[0];
  if (linePos) {
    return { line: linePos.line, column: linePos.col };
  }
  const offset = detail.pos?.[0];
  if (typeof offset === 'number') {
    return lineColumnAt(text, offset);
  }
  return {};
}

function parseYaml(text: string): TextParseResult {
  try {
    const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: true });
    if (doc.errors.length > 0) {
      return {
        ok: false,
        issues: doc.errors.map((error) => ({
          severity: 'error' as const,
          code: 'E_YAML_PARSE',
          message: error.message,
          ...yamlErrorLocation(text, error),
        })),
      };
    }
    let value: unknown;
    try {
      value = doc.toJS() as unknown;
    } catch (error) {
      return {
        ok: false,
        issues: [
          {
            severity: 'error',
            code: 'E_YAML_PARSE',
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
    return { ok: true, value, issues: [] };
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          severity: 'error',
          code: 'E_YAML_PARSE',
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
}

export function parseProjectText(text: string, format: SourceFormat): TextParseResult {
  if (text.trim().length === 0) {
    return {
      ok: false,
      issues: [
        {
          severity: 'error',
          code: 'E_EMPTY_INPUT',
          message: 'Die Eingabe ist leer.',
        },
      ],
    };
  }
  return format === 'json' ? parseJson(text) : parseYaml(text);
}
