import { describe, expect, test } from 'bun:test';
import { redactText, redactUnknown } from '../src/domain/redactor.js';

describe('redactor', () => {
  test('masks API keys, bearer tokens, and assignment secrets', () => {
    const input =
      'curl -H "Authorization: Bearer secret_token_123" -e API_KEY=mysecret123 sk-proj-abcdefghijklmnop AIzaSyDummyKeyValue1234567890';
    const redacted = redactText(input);
    expect(redacted).not.toContain('secret_token_123');
    expect(redacted).not.toContain('mysecret123');
    expect(redacted).not.toContain('sk-proj-abcdefghijklmnop');
    expect(redacted).not.toContain('AIzaSyDummyKeyValue1234567890');
    expect(redacted).toContain('[REDACTED');
  });

  test('redacts sensitive object keys recursively', () => {
    const obj = {
      nested: {
        apiKey: 'plain-secret',
        safe: 'ok',
        cmd: 'ghp_1234567890abcdefghij123456',
      },
    };
    const out = redactUnknown(obj) as {
      nested: { apiKey: string; safe: string; cmd: string };
    };
    expect(out.nested.apiKey).toBe('[REDACTED]');
    expect(out.nested.safe).toBe('ok');
    expect(out.nested.cmd).toBe('[REDACTED_TOKEN]');
  });
});
