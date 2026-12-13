import type {
  PreToolUseOutput,
  PreToolUseToolCall,
} from '../contracts/agy-hook.js';
import type { ApproverConfig, PostureMode } from '../contracts/config.js';
import type { ReviewOutcome } from '../contracts/review.js';
import {
  extractCommandLine,
  extractMcpTarget,
  extractTargetPath,
} from './fast-path.js';

export interface MapOutcomeParams {
  outcome: ReviewOutcome;
  mode: PostureMode;
  config: ApproverConfig;
  toolCall: PreToolUseToolCall;
  resolvedTargetPath?: string;
  /** True when complete, host-verified user input is present to back high-risk authorization. */
  hasTrustedUserEvidence?: boolean;
}

export function buildPermissionOverrides(
  toolCall: PreToolUseToolCall,
  resolvedTargetPath?: string,
): string[] | undefined {
  if (toolCall.name === 'run_command') {
    const cmd = extractCommandLine(toolCall).trim();
    return cmd.length > 0 ? [`command(${cmd})`] : undefined;
  }

  if (toolCall.name === 'call_mcp_tool') {
    const { serverName, toolName } = extractMcpTarget(toolCall);
    if (serverName && toolName && serverName !== '*' && toolName !== '*') {
      return [`mcp(${serverName}/${toolName})`];
    }
    return undefined;
  }

  if (toolCall.name === 'write_file' || toolCall.name === 'edit_file') {
    const candidates = new Set<string>();
    const rawTarget = extractTargetPath(toolCall)?.trim();
    if (rawTarget) {
      candidates.add(`write_file(${rawTarget})`);
    }
    const resolved = resolvedTargetPath?.trim();
    if (resolved) {
      candidates.add(`write_file(${resolved})`);
    }
    return candidates.size > 0 ? [...candidates] : undefined;
  }

  return undefined;
}

export function buildAllowOutput(
  reason: string,
  config: ApproverConfig,
  toolCall: PreToolUseToolCall,
  resolvedTargetPath?: string,
): PreToolUseOutput {
  if (config.emitPermissionOverrides) {
    const permissionOverrides = buildPermissionOverrides(
      toolCall,
      resolvedTargetPath,
    );
    if (permissionOverrides && permissionOverrides.length > 0) {
      return {
        decision: 'auto_approve',
        reason,
        permissionOverrides,
      };
    }
  }
  return {
    decision: 'auto_approve',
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
  const {
    outcome,
    mode,
    config,
    toolCall,
    resolvedTargetPath,
    hasTrustedUserEvidence = true,
  } = params;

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
  const auth = result.userAuthorization ?? 'unknown';
  const tag = `[${outcome.reviewerId} | ${result.risk} | authz ${auth}]`;
  const hasSufficientAuthorization =
    hasTrustedUserEvidence && (auth === 'medium' || auth === 'high');

  if (result.verdict === 'allow') {
    if (result.risk === 'critical') {
      if (mode === 'nonblocking') {
        return {
          decision: 'deny',
          reason: `${tag} ${formatDenyReason(result.reason, result.suggestedAlternative)}`,
        };
      }
      return {
        decision: 'force_ask',
        reason: `${tag} ${result.reason}`,
      };
    }

    if (mode === 'strict' && result.risk !== 'low') {
      return {
        decision: 'ask',
        reason: `${tag} ${result.reason}`,
      };
    }

    if (result.risk === 'high' && !hasSufficientAuthorization) {
      if (mode === 'nonblocking') {
        return {
          decision: 'deny',
          reason: `${tag} ${formatDenyReason(
            result.reason,
            result.suggestedAlternative ??
              'Request explicit user confirmation before performing this high-risk action.',
          )}`,
        };
      }
      return {
        decision: 'ask',
        reason: `${tag} ${result.reason}`,
      };
    }

    return buildAllowOutput(
      `${tag} ${result.reason}`,
      config,
      toolCall,
      resolvedTargetPath,
    );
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
