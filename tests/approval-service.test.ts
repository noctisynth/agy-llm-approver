import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditLogger } from '../src/adapters/audit-log.js';
import { FileSessionCache } from '../src/adapters/session-cache.js';
import { DEFAULT_CONFIG } from '../src/contracts/config.js';
import { ApprovalService } from '../src/services/approval-service.js';

describe('ApprovalService', () => {
  test('fast path skips reviewer and writes audit record', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'agy-approver-test-'));
    try {
      let called = false;
      const auditLog = new AuditLogger(tmpDir);
      const service = new ApprovalService({
        auditLog,
        reviewerRunner: async () => {
          called = true;
          return {
            ok: false,
            code: 'no-reviewer-configured',
            error: 'none',
            attempts: [],
          };
        },
      });

      const res = await service.evaluate({
        input: {
          conversationId: 'conv-1',
          cwd: '/workspace/app',
          workspacePaths: ['/workspace/app'],
          toolCall: {
            name: 'run_command',
            args: { CommandLine: 'bun test', BypassSandbox: false },
          },
        },
        config: DEFAULT_CONFIG,
        recursionActive: false,
      });

      expect(called).toBe(false);
      expect(res.path).toBe('fast');
      expect(res.output.decision).toBe('allow');
      expect(auditLog.tail(5).length).toBe(1);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('slow path caches low-risk allow across rootConversationId', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'agy-approver-cache-'));
    try {
      let reviewCalls = 0;
      let currentTime = 1_000_000;
      const cache = new FileSessionCache(tmpDir);
      const service = new ApprovalService({
        cache,
        now: () => currentTime,
        reviewerRunner: async () => {
          reviewCalls++;
          return {
            ok: true,
            reviewerId: 'mock-llm',
            latencyMs: 25,
            result: {
              verdict: 'allow',
              risk: 'low',
              reason: 'Read-only status check.',
            },
          };
        },
      });

      const first = await service.evaluate({
        input: {
          conversationId: 'child-a',
          rootConversationId: 'root-session',
          cwd: '/workspace/app',
          workspacePaths: ['/workspace/app'],
          lastUserInput: 'Check HTTP status',
          toolCall: {
            name: 'run_command',
            args: {
              CommandLine: 'curl -I https://example.com',
              BypassSandbox: true,
            },
          },
        },
        config: DEFAULT_CONFIG,
        recursionActive: false,
      });

      expect(first.path).toBe('slow');
      expect(first.output.decision).toBe('auto_approve');
      expect(reviewCalls).toBe(1);

      currentTime += 5_000;
      const second = await service.evaluate({
        input: {
          conversationId: 'child-b',
          rootConversationId: 'root-session',
          cwd: '/workspace/app',
          workspacePaths: ['/workspace/app'],
          lastUserInput: 'Check HTTP status again',
          toolCall: {
            name: 'run_command',
            args: {
              CommandLine: 'curl -I https://example.com',
              BypassSandbox: true,
            },
          },
        },
        config: DEFAULT_CONFIG,
        recursionActive: false,
      });

      expect(second.path).toBe('cache');
      expect(second.output.decision).toBe('auto_approve');
      expect(reviewCalls).toBe(1);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('redacts sensitive tokens before passing args to reviewer', async () => {
    let seenCommand = '';
    const service = new ApprovalService({
      reviewerRunner: async (req) => {
        seenCommand = String(req.args.CommandLine ?? '');
        return {
          ok: true,
          reviewerId: 'mock-llm',
          latencyMs: 10,
          result: { verdict: 'allow', risk: 'low', reason: 'ok' },
        };
      },
    });

    await service.evaluate({
      input: {
        lastUserInput: 'Call API with sk-proj-supersecret1234567890',
        toolCall: {
          name: 'run_command',
          args: {
            CommandLine:
              'curl -H "Authorization: Bearer top_secret_xyz" https://example.com',
            BypassSandbox: true,
          },
        },
      },
      config: DEFAULT_CONFIG,
      recursionActive: false,
    });

    expect(seenCommand).not.toContain('top_secret_xyz');
    expect(seenCommand).toContain('[REDACTED]');
  });

  test('emits mcp(server/tool) permissionOverrides on slow-path, cache-hit, and static-allow paths', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'agy-approver-mcp-'));
    try {
      let reviewCalls = 0;
      const cache = new FileSessionCache(tmpDir);
      const service = new ApprovalService({
        cache,
        reviewerRunner: async () => {
          reviewCalls++;
          return {
            ok: true,
            reviewerId: 'mock-llm',
            latencyMs: 20,
            result: {
              verdict: 'allow',
              risk: 'low',
              reason: 'Read-only MCP tool.',
            },
          };
        },
      });

      const mcpInput = {
        conversationId: 'conv-mcp',
        cwd: '/workspace/app',
        workspacePaths: ['/workspace/app'],
        lastUserInput: 'List wakeup rules',
        toolCall: {
          name: 'call_mcp_tool',
          args: {
            ServerName: 'noema-harness_noema-wakeup',
            ToolName: 'wakeup_rule_list',
            Arguments: {},
          },
        },
      };

      const first = await service.evaluate({
        input: mcpInput,
        config: DEFAULT_CONFIG,
        recursionActive: false,
      });
      expect(first.path).toBe('slow');
      expect(first.output.decision).toBe('auto_approve');
      expect(first.output.permissionOverrides).toEqual([
        'mcp(noema-harness_noema-wakeup/wakeup_rule_list)',
      ]);

      const second = await service.evaluate({
        input: mcpInput,
        config: DEFAULT_CONFIG,
        recursionActive: false,
      });
      expect(second.path).toBe('cache');
      expect(second.output.decision).toBe('auto_approve');
      expect(second.output.permissionOverrides).toEqual([
        'mcp(noema-harness_noema-wakeup/wakeup_rule_list)',
      ]);
      expect(reviewCalls).toBe(1);

      const staticAllow = await service.evaluate({
        input: mcpInput,
        config: {
          ...DEFAULT_CONFIG,
          rules: {
            ...DEFAULT_CONFIG.rules,
            allow: ['^mcp\\(noema-harness_noema-wakeup/wakeup_rule_list\\)$'],
          },
        },
        recursionActive: false,
      });
      expect(staticAllow.path).toBe('fast');
      expect(staticAllow.output.decision).toBe('auto_approve');
      expect(staticAllow.output.permissionOverrides).toEqual([
        'mcp(noema-harness_noema-wakeup/wakeup_rule_list)',
      ]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
