import { describe, expect, it } from 'vitest';
import { parseProjectText } from '../src/domain/parse';

describe('Text-Parsing', () => {
  it('parst gültiges JSON und YAML', () => {
    expect(parseProjectText('{"a": 1}', 'json')).toMatchObject({ ok: true, value: { a: 1 } });
    expect(parseProjectText('a: 1\nb:\n  - x\n', 'yaml')).toMatchObject({
      ok: true,
      value: { a: 1, b: ['x'] },
    });
  });

  it('liefert bei ungültigem JSON eine Fehlerzeile und -spalte', () => {
    const result = parseProjectText('{\n  "a": 1,\n  "b": nope\n}', 'json');
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('E_JSON_PARSE');
    expect(result.issues[0]?.line).toBeGreaterThanOrEqual(1);
    expect(result.issues[0]?.column).toBeGreaterThanOrEqual(1);
  });

  it('liefert bei ungültigem YAML Positionsangaben', () => {
    const result = parseProjectText('a: [1, 2\nb: 3\n', 'yaml');
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('E_YAML_PARSE');
    expect(result.issues[0]?.line).toBe(2);
    expect(result.issues[0]?.column).toBe(1);
  });

  it('lehnt doppelte YAML-Schlüssel ab', () => {
    const result = parseProjectText('a: 1\na: 2\n', 'yaml');
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('E_YAML_PARSE');
  });
});
