import type {
  PreToolUseOutput,
  PreToolUseToolCall,
} from '../contracts/agy-hook.js';
import type { ApproverConfig, PostureMode } from '../contracts/config.js';
import type { ReviewOutcome } from '../contracts/review.js';
import { extractCommandLine } from './fast-path.js';

export interface MapOutcomeParams {
  outcome: ReviewOutcome;
  mode: PostureMode;
  config: ApproverConfig;
  toolCall: PreToolUseToolCall;
}

function buildAllowOutput(
  reason: string,
  config: ApproverConfig,
  toolCall: PreToolUseToolCall,
): PreToolUseOutput {
  if (config.emitPermissionOverrides && toolCall.name === 'run_command') {
    const cmd = extractCommandLine(toolCall).trim();
    if (cmd.length > 0) {
      return {
        decision: 'allow',
        reason,
        permissionOverrides: [`command(${cmd})`],
      };
    }
  }
  return {
    decision: 'allow',
    reason,
  };
}

function formatDenyReason(
  reason: string,
  suggestedAlternative?: string,
): string {
  if (suggestedAlternative && suggestedAlternative.trim().length > 0) {
    return `${reason} Suggested alternative: ${suggestedAlternative.trim()}`;
  }
  return reason;
}

/**
 * Pure policy mapper converting reviewer outcome + posture mode into AGY PreToolUseOutput.
 */
export function mapOutcomeToHookOutput(
  params: MapOutcomeParams,
): PreToolUseOutput {
  const { outcome, mode, config, toolCall } = params;

  if (!outcome.ok) {
    const defaultDecision =
      mode === 'nonblocking' ? 'deny' : mode === 'strict' ? 'force_ask' : 'ask';
    const decision = config.onReviewerError ?? defaultDecision;
    const hint =
      outcome.code === 'no-reviewer-configured'
        ? 'No LLM reviewer configured (run `agy-llm-approver init` or edit config.json).'
        : `LLM reviewer unavailable (${outcome.error}).`;
    const guidance =
      decision === 'deny'
        ? `${hint} Please use a sandboxed or workspace-local alternative.`
        : hint;
    return { decision, reason: guidance };
  }

  const { result } = outcome;
  const tag = `[${outcome.reviewerId} | ${result.risk}]`;

  if (result.verdict === 'allow') {
    if (mode === 'strict' && result.risk !== 'low') {
      return {
        decision: 'ask',
        reason: `${tag} ${result.reason}`,
      };
    }
    if (
      mode === 'balanced' &&
      (result.risk === 'high' || result.risk === 'critical')
    ) {
      return {
        decision: 'ask',
        reason: `${tag} ${result.reason}`,
      };
    }
    if (mode === 'nonblocking' && result.risk === 'critical') {
      return {
        decision: 'deny',
        reason: `${tag} ${formatDenyReason(result.reason, result.suggestedAlternative)}`,
      };
    }
    return buildAllowOutput(`${tag} ${result.reason}`, config, toolCall);
  }

  if (result.verdict === 'deny') {
    return {
      decision: 'deny',
      reason: `${tag} ${formatDenyReason(result.reason, result.suggestedAlternative)}`,
    };
  }

  // verdict === 'escalate'
  if (mode === 'nonblocking') {
    return {
      decision: 'deny',
      reason: `${tag} ${formatDenyReason(
        result.reason,
        result.suggestedAlternative ??
          'Choose a safer or sandboxed alternative.',
      )}`,
    };
  }
  if (mode === 'strict') {
    return {
      decision: 'force_ask',
      reason: `${tag} ${result.reason}`,
    };
  }
  return {
    decision: result.risk === 'critical' ? 'force_ask' : 'ask',
    reason: `${tag} ${result.reason}`,
  };
}
