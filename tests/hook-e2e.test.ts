import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const RUN_HOOK_SH = path.join(REPO_ROOT, 'plugin', 'bin', 'run-hook.sh');
const DIST_HOOK_JS = path.join(REPO_ROOT, 'plugin', 'dist', 'hook.js');

async function invokeHook(
  stdin: string,
  extraEnv: Record<string, string> = {},
  cmd: string[] = [RUN_HOOK_SH],
): Promise<{
  exitCode: number;
  stdout: string;
  parsed: Record<string, unknown>;
}> {
  const proc = Bun.spawn(cmd, {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...extraEnv,
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  proc.stdin.write(stdin);
  proc.stdin.end();
  const stdout = await new Response(proc.stdout).text();
  const exitCode = await proc.exited;
  return {
    exitCode,
    stdout,
    parsed: JSON.parse(stdout.trim()) as Record<string, unknown>,
  };
}

describe('Hook E2E and bundle isolation', () => {
  test('dist/hook.js keeps AI SDK out of static top-level bundle', () => {
    const content = readFileSync(DIST_HOOK_JS, 'utf8');
    expect(content).not.toContain('api.anthropic.com');
    expect(content).not.toContain('generativelanguage.googleapis.com');
  });

  test('fast-path sandboxed command exits 0 with allow via run-hook.sh', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'agy-hook-e2e-'));
    try {
      const cfgPath = path.join(tmpDir, 'config.json');
      writeFileSync(
        cfgPath,
        JSON.stringify({ mode: 'balanced', reviewers: [] }),
      );

      const res = await invokeHook(
        JSON.stringify({
          hookEventName: 'PreToolUse',
          conversationId: 'e2e-1',
          cwd: REPO_ROOT,
          workspacePaths: [REPO_ROOT],
          toolCall: {
            name: 'run_command',
            args: { CommandLine: 'echo ok', BypassSandbox: false },
          },
        }),
        {
          AGY_APPROVER_CONFIG: cfgPath,
          PLUGIN_DATA: tmpDir,
        },
      );

      expect(res.exitCode).toBe(0);
      expect(res.parsed.decision).toBe('allow');
      expect(res.parsed.reason).toBe('sandboxed-command');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('malformed JSON fail-safe exits 0 and avoids fail-open', async () => {
    const res = await invokeHook('{invalid json', {
      AGY_APPROVER_MODE: 'balanced',
    });
    expect(res.exitCode).toBe(0);
    expect(res.parsed.decision).toBe('ask');

    const nonblockingRes = await invokeHook('{invalid json', {
      AGY_APPROVER_MODE: 'nonblocking',
    });
    expect(nonblockingRes.exitCode).toBe(0);
    expect(nonblockingRes.parsed.decision).toBe('deny');
  });

  test('no-reviewer slow path respects balanced vs nonblocking', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'agy-hook-norev-'));
    try {
      const cfgPath = path.join(tmpDir, 'config.json');
      writeFileSync(
        cfgPath,
        JSON.stringify({ mode: 'balanced', reviewers: [] }),
      );
      const payload = JSON.stringify({
        hookEventName: 'PreToolUse',
        conversationId: 'e2e-2',
        cwd: REPO_ROOT,
        workspacePaths: [REPO_ROOT],
        toolCall: {
          name: 'run_command',
          args: {
            CommandLine: 'curl -I https://example.com',
            BypassSandbox: true,
          },
        },
      });

      const balanced = await invokeHook(
        payload,
        { AGY_APPROVER_CONFIG: cfgPath, PLUGIN_DATA: tmpDir },
        ['bun', DIST_HOOK_JS],
      );
      expect(balanced.exitCode).toBe(0);
      expect(balanced.parsed.decision).toBe('ask');

      const nonblocking = await invokeHook(
        payload,
        {
          AGY_APPROVER_CONFIG: cfgPath,
          PLUGIN_DATA: tmpDir,
          AGY_APPROVER_MODE: 'nonblocking',
        },
        ['bun', DIST_HOOK_JS],
      );
      expect(nonblocking.exitCode).toBe(0);
      expect(nonblocking.parsed.decision).toBe('deny');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('recursion guard skips review even on dangerous commands', async () => {
    const res = await invokeHook(
      JSON.stringify({
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'rm -rf /', BypassSandbox: true },
        },
      }),
      { AGY_LLM_APPROVER_ACTIVE: '1' },
    );
    expect(res.exitCode).toBe(0);
    expect(res.parsed.decision).toBe('allow');
    expect(res.parsed.reason).toBe('recursion-guard');
  });

  test('static-allow call_mcp_tool exits 0 with auto_approve and mcp permissionOverrides', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'agy-hook-mcp-'));
    try {
      const cfgPath = path.join(tmpDir, 'config.json');
      writeFileSync(
        cfgPath,
        JSON.stringify({
          mode: 'nonblocking',
          rules: { allow: ['^mcp\\(demo/ping\\)$'] },
          reviewers: [],
        }),
      );

      const res = await invokeHook(
        JSON.stringify({
          hookEventName: 'PreToolUse',
          conversationId: 'e2e-mcp',
          cwd: REPO_ROOT,
          workspacePaths: [REPO_ROOT],
          toolCall: {
            name: 'call_mcp_tool',
            args: { ServerName: 'demo', ToolName: 'ping', Arguments: {} },
          },
        }),
        {
          AGY_APPROVER_CONFIG: cfgPath,
          PLUGIN_DATA: tmpDir,
        },
        ['bun', DIST_HOOK_JS],
      );

      expect(res.exitCode).toBe(0);
      expect(res.parsed.decision).toBe('auto_approve');
      expect(res.parsed.permissionOverrides).toEqual(['mcp(demo/ping)']);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
