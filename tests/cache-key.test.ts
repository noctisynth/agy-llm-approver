import { describe, expect, test } from 'bun:test';
import { buildCacheKey } from '../src/domain/cache-key.js';

describe('buildCacheKey', () => {
  test('normalizes whitespace and scopes by rootConversationId', () => {
    const a = buildCacheKey({
      conversationId: 'child-1',
      rootConversationId: 'root-1',
      cwd: '/workspace/app',
      lastUserInput: 'Check HTTP headers',
      toolCall: {
        name: 'run_command',
        args: {
          CommandLine: 'curl   -I   https://example.com',
          BypassSandbox: true,
        },
      },
    });
    const b = buildCacheKey({
      conversationId: 'child-2',
      rootConversationId: 'root-1',
      cwd: '/workspace/app',
      lastUserInput: 'Check   HTTP   headers',
      toolCall: {
        name: 'run_command',
        args: {
          CommandLine: 'curl -I https://example.com',
          BypassSandbox: true,
        },
      },
    });
    expect(a.cacheable).toBe(true);
    expect(a.key).toBeDefined();
    expect(a.key).toBe(b.key);
  });

  test('marks destructive or chained commands non-cacheable', () => {
    expect(
      buildCacheKey({
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'rm -rf ./dist' },
        },
      }).cacheable,
    ).toBe(false);

    expect(
      buildCacheKey({
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'echo ok && git push' },
        },
      }).cacheable,
    ).toBe(false);
  });

  test('marks write_file non-cacheable and hashes MCP args stably', () => {
    expect(
      buildCacheKey({
        toolCall: {
          name: 'write_file',
          args: { Path: '/tmp/foo.txt', Content: 'hello' },
        },
      }).cacheable,
    ).toBe(false);

    const mcp1 = buildCacheKey({
      conversationId: 's1',
      lastUserInput: 'Query docs',
      toolCall: {
        name: 'call_mcp_tool',
        args: {
          ServerName: 'docs',
          ToolName: 'get',
          Arguments: { a: 1, b: 2 },
        },
      },
    });
    const mcp2 = buildCacheKey({
      conversationId: 's1',
      lastUserInput: 'Query docs',
      toolCall: {
        name: 'call_mcp_tool',
        args: {
          ServerName: 'docs',
          ToolName: 'get',
          Arguments: { b: 2, a: 1 },
        },
      },
    });
    expect(mcp1.cacheable).toBe(true);
    expect(mcp1.key).toBe(mcp2.key);

    const missingUserInput = buildCacheKey({
      conversationId: 's1',
      toolCall: {
        name: 'call_mcp_tool',
        args: {
          ServerName: 'docs',
          ToolName: 'get',
          Arguments: { a: 1, b: 2 },
        },
      },
    });
    expect(missingUserInput.cacheable).toBe(false);

    const syntheticUserInput = buildCacheKey({
      conversationId: 's1',
      lastUserInput: '<SYSTEM_MESSAGE>[AUTONOMOUS WAKEUP]</SYSTEM_MESSAGE>',
      toolCall: {
        name: 'call_mcp_tool',
        args: {
          ServerName: 'docs',
          ToolName: 'get',
          Arguments: { a: 1, b: 2 },
        },
      },
    });
    expect(syntheticUserInput.cacheable).toBe(false);

    const revoked = buildCacheKey({
      conversationId: 's1',
      lastUserInput: 'Stop calling docs MCP',
      toolCall: {
        name: 'call_mcp_tool',
        args: {
          ServerName: 'docs',
          ToolName: 'get',
          Arguments: { a: 1, b: 2 },
        },
      },
    });
    expect(revoked.key).not.toBe(mcp1.key);
  });
});
