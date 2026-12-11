import { describe, expect, test } from 'bun:test';
import { DEFAULT_CONFIG } from '../src/contracts/config.js';
import type { ReviewOutcome } from '../src/contracts/review.js';
import { mapOutcomeToHookOutput } from '../src/domain/policy-mapper.js';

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
        reason: 'Safe read-only HTTP check.',
      },
    };
    const out = mapOutcomeToHookOutput({
      outcome,
      mode: 'balanced',
      config: DEFAULT_CONFIG,
      toolCall: cmdToolCall,
    });
    expect(out.decision).toBe('allow');
    expect(out.permissionOverrides).toEqual([
      'command(curl -I https://example.com)',
    ]);
  });

  test('nonblocking turns escalate and critical-allow into deny without blocking', () => {
    const escalate: ReviewOutcome = {
      ok: true,
      reviewerId: 'test-model',
      latencyMs: 80,
      result: {
        verdict: 'escalate',
        risk: 'high',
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
});
