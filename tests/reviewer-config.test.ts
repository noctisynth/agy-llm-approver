import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  LENIENT_REVIEW_RESULT_SCHEMA,
  resolveEffectiveApiKey,
  WIRE_REVIEW_RESULT_SCHEMA,
} from '../src/adapters/llm-reviewer.js';

describe('resolveEffectiveApiKey', () => {
  test('prefers explicit apiKey over env or baseURL fallback', () => {
    expect(
      resolveEffectiveApiKey({
        provider: 'openai',
        resolvedApiKey: 'explicit-key',
        baseURL: 'http://127.0.0.1:8080/v1',
        env: { OPENAI_API_KEY: 'env-key' },
      }),
    ).toBe('explicit-key');
  });

  test('falls back to placeholder when custom baseURL is set without key', () => {
    expect(
      resolveEffectiveApiKey({
        provider: 'openai',
        baseURL: 'http://127.0.0.1:8080/v1',
        env: {},
      }),
    ).toBe('not-needed');

    expect(
      resolveEffectiveApiKey({
        provider: 'openai-compatible',
        baseURL: 'http://127.0.0.1:8080/v1',
        env: {},
      }),
    ).toBe('not-needed');
  });

  test('returns undefined without baseURL and env key', () => {
    expect(
      resolveEffectiveApiKey({
        provider: 'openai',
        env: {},
      }),
    ).toBeUndefined();
  });

  test('supports GEMINI_API_KEY fallback for gemini/google providers', () => {
    expect(
      resolveEffectiveApiKey({
        provider: 'gemini',
        env: { GEMINI_API_KEY: 'gem-key' },
      }),
    ).toBe('gem-key');
  });

  test('wire schema marks all properties required for OpenAI strict structured outputs while lenient schema defaults legacy fields', () => {
    const jsonSchema = z.toJSONSchema(WIRE_REVIEW_RESULT_SCHEMA) as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    const propKeys = Object.keys(jsonSchema.properties ?? {}).sort();
    const requiredKeys = [...(jsonSchema.required ?? [])].sort();
    expect(requiredKeys).toEqual(propKeys);
    expect(requiredKeys).toEqual([
      'reason',
      'risk',
      'suggestedAlternative',
      'userAuthorization',
      'verdict',
    ]);

    const legacy = LENIENT_REVIEW_RESULT_SCHEMA.parse({
      verdict: 'allow',
      risk: 'high',
      reason: 'Legacy CLI reviewer without userAuthorization.',
    });
    expect(legacy.userAuthorization).toBe('unknown');
    expect(legacy.suggestedAlternative).toBeUndefined();
  });
});
