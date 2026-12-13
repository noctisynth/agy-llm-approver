import { describe, expect, test } from 'bun:test';
import { DEFAULT_CONFIG } from '../src/contracts/config.js';
import type { ReviewOutcome } from '../src/contracts/review.js';
import {
  buildPermissionOverrides,
  mapOutcomeToHookOutput,
} from '../src/domain/policy-mapper.js';
import { redactText } from '../src/domain/redactor.js';

const cmdToolCall = {
  name: 'run_command',
  args: { CommandLine: 'curl -I https://example.com', BypassSandbox: true },
};

describe('mapOutcomeToHookOutput', () => {
  test('allows low-risk verdict and attaches permissionOverrides when enabled', () => {
    const outcome: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 120,
      result: {
        verdict: 'allow',
        risk: 'low',
        userAuthorization: 'high',
        reason: 'Safe read-only HTTP check.',
      },
    };
    const out = mapOutcomeToHookOutput({
      outcome,
      mode: 'balanced',
      config: DEFAULT_CONFIG,
      toolCall: cmdToolCall,
    });
    expect(out.decision).toBe('auto_approve');
    expect(out.permissionOverrides).toEqual([
      'command(curl -I https://example.com)',
    ]);
    expect(redactText(out.reason ?? '')).toContain(
      '[test-model | low | authz high]',
    );
  });

  test('attaches mcp(server/tool) permissionOverrides for call_mcp_tool and skips incomplete targets', () => {
    const outcome: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 90,
      result: {
        verdict: 'allow',
        risk: 'low',
        userAuthorization: 'high',
        reason: 'Read-only MCP query.',
      },
    };
    const mcpOut = mapOutcomeToHookOutput({
      outcome,
      mode: 'nonblocking',
      config: { ...DEFAULT_CONFIG, mode: 'nonblocking' },
      toolCall: {
        name: 'call_mcp_tool',
        args: {
          ServerName: 'noema-harness_noema-wakeup',
          ToolName: 'wakeup_rule_list',
          Arguments: {},
        },
      },
    });
    expect(mcpOut.decision).toBe('auto_approve');
    expect(mcpOut.permissionOverrides).toEqual([
      'mcp(noema-harness_noema-wakeup/wakeup_rule_list)',
    ]);

    const incompleteOut = mapOutcomeToHookOutput({
      outcome,
      mode: 'nonblocking',
      config: { ...DEFAULT_CONFIG, mode: 'nonblocking' },
      toolCall: {
        name: 'call_mcp_tool',
        args: { ServerName: 'only-server' },
      },
    });
    expect(incompleteOut.decision).toBe('auto_approve');
    expect(incompleteOut.permissionOverrides).toBeUndefined();

    expect(
      buildPermissionOverrides({
        name: 'call_mcp_tool',
        args: { ServerName: '*', ToolName: '*' },
      }),
    ).toBeUndefined();
  });

  test('attaches write_file(...) permissionOverrides for write_file and edit_file', () => {
    expect(
      buildPermissionOverrides(
        {
          name: 'write_file',
          args: { Path: '/tmp/out.txt' },
        },
        '/private/tmp/out.txt',
      ),
    ).toEqual(['write_file(/tmp/out.txt)', 'write_file(/private/tmp/out.txt)']);

    expect(
      buildPermissionOverrides(
        {
          name: 'edit_file',
          args: { Path: '/Users/demo/notes.md' },
        },
        '/Users/demo/notes.md',
      ),
    ).toEqual(['write_file(/Users/demo/notes.md)']);
  });

  test('nonblocking turns escalate and critical-allow into deny without blocking', () => {
    const escalate: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 80,
      result: {
        verdict: 'escalate',
        risk: 'high',
        userAuthorization: 'low',
        reason: 'Modifies host state.',
        suggestedAlternative: 'Write output to workspace directory instead.',
      },
    };
    const outEscalate = mapOutcomeToHookOutput({
      outcome: escalate,
      mode: 'nonblocking',
      config: { ...DEFAULT_CONFIG, mode: 'nonblocking' },
      toolCall: cmdToolCall,
    });
    expect(outEscalate.decision).toBe('deny');
    expect(outEscalate.reason).toContain('Suggested alternative:');

    const criticalAllow: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 80,
      result: {
        verdict: 'allow',
        risk: 'critical',
        userAuthorization: 'high',
        reason: 'Risky override.',
      },
    };
    expect(
      mapOutcomeToHookOutput({
        outcome: criticalAllow,
        mode: 'nonblocking',
        config: { ...DEFAULT_CONFIG, mode: 'nonblocking' },
        toolCall: cmdToolCall,
      }).decision,
    ).toBe('deny');
  });

  test('strict mode asks on medium allow and force_asks on escalate', () => {
    const mediumAllow: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 50,
      result: {
        verdict: 'allow',
        risk: 'medium',
        userAuthorization: 'medium',
        reason: 'Installs global binary.',
      },
    };
    expect(
      mapOutcomeToHookOutput({
        outcome: mediumAllow,
        mode: 'strict',
        config: { ...DEFAULT_CONFIG, mode: 'strict' },
        toolCall: cmdToolCall,
      }).decision,
    ).toBe('ask');

    const escalate: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 50,
      result: {
        verdict: 'escalate',
        risk: 'medium',
        userAuthorization: 'low',
        reason: 'Needs operator confirmation.',
      },
    };
    expect(
      mapOutcomeToHookOutput({
        outcome: escalate,
        mode: 'strict',
        config: { ...DEFAULT_CONFIG, mode: 'strict' },
        toolCall: cmdToolCall,
      }).decision,
    ).toBe('force_ask');
  });

  test('reviewer failures respect posture mode and onReviewerError override', () => {
    const failed: ReviewOutcome = {
      ok: false,
      code: 'all-reviewers-failed',
      error: 'timeout',
      attempts: [{ reviewerId: 'p1', error: 'timeout', latencyMs: 8000 }],
    };

    expect(
      mapOutcomeToHookOutput({
        outcome: failed,
        mode: 'nonblocking',
        config: { ...DEFAULT_CONFIG, mode: 'nonblocking' },
        toolCall: cmdToolCall,
      }).decision,
    ).toBe('deny');

    expect(
      mapOutcomeToHookOutput({
        outcome: failed,
        mode: 'nonblocking',
        config: {
          ...DEFAULT_CONFIG,
          mode: 'nonblocking',
          onReviewerError: 'ask',
        },
        toolCall: cmdToolCall,
      }).decision,
    ).toBe('ask');

    expect(
      mapOutcomeToHookOutput({
        outcome: failed,
        mode: 'balanced',
        config: DEFAULT_CONFIG,
        toolCall: cmdToolCall,
      }).decision,
    ).toBe('ask');

    expect(
      mapOutcomeToHookOutput({
        outcome: failed,
        mode: 'strict',
        config: { ...DEFAULT_CONFIG, mode: 'strict' },
        toolCall: cmdToolCall,
      }).decision,
    ).toBe('force_ask');
  });

  test('enforces risk x userAuthorization matrix for high-risk actions and explicit denials', () => {
    const pushToolCall = {
      name: 'run_command',
      args: { CommandLine: 'git push origin main', BypassSandbox: true },
    };

    const authorizedHigh: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 90,
      result: {
        verdict: 'allow',
        risk: 'high',
        userAuthorization: 'high',
        reason: 'User explicitly requested pushing main to origin.',
      },
    };

    expect(
      mapOutcomeToHookOutput({
        outcome: authorizedHigh,
        mode: 'nonblocking',
        config: { ...DEFAULT_CONFIG, mode: 'nonblocking' },
        toolCall: pushToolCall,
      }),
    ).toMatchObject({
      decision: 'auto_approve',
      permissionOverrides: ['command(git push origin main)'],
    });

    expect(
      mapOutcomeToHookOutput({
        outcome: authorizedHigh,
        mode: 'balanced',
        config: DEFAULT_CONFIG,
        toolCall: pushToolCall,
      }).decision,
    ).toBe('auto_approve');

    expect(
      mapOutcomeToHookOutput({
        outcome: authorizedHigh,
        mode: 'strict',
        config: { ...DEFAULT_CONFIG, mode: 'strict' },
        toolCall: pushToolCall,
      }).decision,
    ).toBe('ask');

    const unauthorizedHigh: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 90,
      result: {
        verdict: 'allow',
        risk: 'high',
        userAuthorization: 'unknown',
        reason: 'No explicit user authorization.',
      },
    };

    expect(
      mapOutcomeToHookOutput({
        outcome: unauthorizedHigh,
        mode: 'nonblocking',
        config: { ...DEFAULT_CONFIG, mode: 'nonblocking' },
        toolCall: pushToolCall,
      }).decision,
    ).toBe('deny');

    expect(
      mapOutcomeToHookOutput({
        outcome: unauthorizedHigh,
        mode: 'balanced',
        config: DEFAULT_CONFIG,
        toolCall: pushToolCall,
      }).decision,
    ).toBe('ask');

    const explicitDenyWithHighAuth: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 60,
      result: {
        verdict: 'deny',
        risk: 'high',
        userAuthorization: 'high',
        reason: 'Unrequested --force flag on shared branch.',
        suggestedAlternative: 'Use git push origin main without --force.',
      },
    };

    expect(
      mapOutcomeToHookOutput({
        outcome: explicitDenyWithHighAuth,
        mode: 'nonblocking',
        config: { ...DEFAULT_CONFIG, mode: 'nonblocking' },
        toolCall: pushToolCall,
      }).decision,
    ).toBe('deny');
  });
});
