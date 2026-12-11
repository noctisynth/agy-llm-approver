import { describe, expect, test } from 'bun:test';
import { extractJsonObject } from '../src/adapters/cli-reviewer.js';

describe('extractJsonObject', () => {
  test('parses raw JSON string', () => {
    const parsed = extractJsonObject(
      '{"verdict":"allow","risk":"low","reason":"Safe read-only curl"}',
    );
    expect(parsed).toEqual({
      verdict: 'allow',
      risk: 'low',
      reason: 'Safe read-only curl',
    });
  });

  test('extracts JSON from markdown code fences', () => {
    const parsed = extractJsonObject(
      '```json\n{"verdict":"deny","risk":"medium","reason":"Risky"}\n```',
    );
    expect(parsed).toEqual({
      verdict: 'deny',
      risk: 'medium',
      reason: 'Risky',
    });
  });

  test('extracts JSON object wrapped in prose', () => {
    const parsed = extractJsonObject(
      'Here is the decision:\n{"verdict":"allow","risk":"low","reason":"OK"}\nDone.',
    );
    expect(parsed).toEqual({
      verdict: 'allow',
      risk: 'low',
      reason: 'OK',
    });
  });

  test('throws on non-JSON input', () => {
    expect(() => extractJsonObject('No JSON here')).toThrow();
  });
});
