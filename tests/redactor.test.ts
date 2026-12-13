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

  test('redacts serialized JSON credential fields, quoted assignments with spaces/&, and stays linear on malformed input', () => {
    const raw =
      'payload={"password":"dummy-value","api_key":"secret-abc","safe":"ok"} token="my secret & key" api_key=\'another secret value\'';
    const redacted = redactText(raw);
    expect(redacted).not.toContain('dummy-value');
    expect(redacted).not.toContain('secret-abc');
    expect(redacted).not.toContain('my secret & key');
    expect(redacted).not.toContain('another secret value');
    expect(redacted).toContain('"password": "[REDACTED]"');
    expect(redacted).toContain('"api_key": "[REDACTED]"');
    expect(redacted).toContain('token="[REDACTED]"');
    expect(redacted).toContain("api_key='[REDACTED]'");
    expect(redacted).toContain('"safe":"ok"');

    // Malformed unclosed JSON string must run in linear time (no backtracking).
    const malformed = `"password":"${'a'.repeat(5000)}`;
    const started = performance.now();
    redactText(malformed);
    expect(performance.now() - started).toBeLessThan(20);
  });
});
