import type { AuditLogger, AuditRecord } from '../adapters/audit-log.js';
import type { FileSessionCache } from '../adapters/session-cache.js';
import type {
  PreToolUseInput,
  PreToolUseOutput,
} from '../contracts/agy-hook.js';
import type { ApproverConfig } from '../contracts/config.js';
import type { ReviewOutcome, ReviewRequest } from '../contracts/review.js';
import { buildCacheKey } from '../domain/cache-key.js';
import {
  type AgyPermissionLists,
  classifyToolCall,
  extractCommandLine,
  extractTargetPath,
} from '../domain/fast-path.js';
import { mapOutcomeToHookOutput } from '../domain/policy-mapper.js';
import { redactText, redactUnknown } from '../domain/redactor.js';

export type ReviewerRunner = (
  request: ReviewRequest,
  config: ApproverConfig,
) => Promise<ReviewOutcome>;

export interface ApprovalServiceDeps {
  reviewerRunner?: ReviewerRunner;
  cache?: Pick<FileSessionCache, 'get' | 'set'>;
  auditLog?: Pick<AuditLogger, 'write'>;
  now?: () => number;
  resolvePath?: (targetPath: string, cwd?: string) => string;
}

export interface EvaluateContext {
  input: PreToolUseInput;
  config: ApproverConfig;
  recursionActive: boolean;
  agyPermissions?: AgyPermissionLists;
  dryRun?: boolean;
}

export interface EvaluateResult {
  output: PreToolUseOutput;
  path: 'fast' | 'cache' | 'slow';
  trigger: string;
  reviewerId?: string;
}

function buildAllowWithOverride(
  reason: string,
  config: ApproverConfig,
  input: PreToolUseInput,
): PreToolUseOutput {
  if (config.emitPermissionOverrides && input.toolCall.name === 'run_command') {
    const cmd = extractCommandLine(input.toolCall).trim();
    if (cmd.length > 0) {
      return {
        decision: 'allow',
        reason,
        permissionOverrides: [`command(${cmd})`],
      };
    }
  }
  return { decision: 'allow', reason };
}

/**
 * Orchestrates fast-path filtering, session cache, lazy-loaded LLM review, and audit logging.
 * Notice: NEVER statically imports `llm-reviewer.ts` so fast-path stays zero-SDK-overhead.
 */
export class ApprovalService {
  private readonly deps: ApprovalServiceDeps;

  constructor(deps: ApprovalServiceDeps = {}) {
    this.deps = deps;
  }

  private writeAudit(config: ApproverConfig, record: AuditRecord): void {
    if (!config.audit.enabled || !this.deps.auditLog) {
      return;
    }
    this.deps.auditLog.write(record);
  }

  async evaluate(ctx: EvaluateContext): Promise<EvaluateResult> {
    const now = this.deps.now ?? Date.now;
    const startedAt = now();
    const { input, config, recursionActive, agyPermissions, dryRun } = ctx;
    const resolvePath =
      this.deps.resolvePath ?? ((targetPath: string) => targetPath);

    const rawTarget = extractTargetPath(input.toolCall);
    const resolvedTargetPath = rawTarget
      ? resolvePath(rawTarget, input.cwd)
      : undefined;

    const rawRoots = [
      ...(input.workspacePaths ?? []),
      ...(input.artifactDirectoryPath ? [input.artifactDirectoryPath] : []),
    ];
    const resolvedAllowedRoots = rawRoots.map((root) =>
      resolvePath(root, input.cwd),
    );

    const classification = classifyToolCall({
      input,
      config,
      recursionActive,
      resolvedTargetPath,
      resolvedAllowedRoots,
      agyPermissions,
    });

    if (classification.kind === 'fast_allow') {
      const output: PreToolUseOutput = {
        decision: 'allow',
        reason: classification.reason,
      };
      this.writeAudit(config, {
        ts: new Date(startedAt).toISOString(),
        conversationId: input.rootConversationId ?? input.conversationId,
        toolName: input.toolCall.name,
        path: 'fast',
        trigger: classification.reason,
        mode: config.mode,
        decision: output.decision,
        reason: classification.reason,
        latencyMs: Math.max(0, now() - startedAt),
      });
      return { output, path: 'fast', trigger: classification.reason };
    }

    if (classification.kind === 'fast_deny') {
      const output: PreToolUseOutput = {
        decision: 'deny',
        reason: classification.reason,
      };
      this.writeAudit(config, {
        ts: new Date(startedAt).toISOString(),
        conversationId: input.rootConversationId ?? input.conversationId,
        toolName: input.toolCall.name,
        path: 'fast',
        trigger: 'deny-rule',
        mode: config.mode,
        decision: output.decision,
        reason: classification.reason,
        latencyMs: Math.max(0, now() - startedAt),
        argsPreview: input.toolCall.args,
      });
      return { output, path: 'fast', trigger: 'deny-rule' };
    }

    if (classification.kind === 'fast_ask') {
      const output: PreToolUseOutput = {
        decision: 'ask',
        reason: classification.reason,
      };
      this.writeAudit(config, {
        ts: new Date(startedAt).toISOString(),
        conversationId: input.rootConversationId ?? input.conversationId,
        toolName: input.toolCall.name,
        path: 'fast',
        trigger: 'ask-rule',
        mode: config.mode,
        decision: output.decision,
        reason: classification.reason,
        latencyMs: Math.max(0, now() - startedAt),
      });
      return { output, path: 'fast', trigger: 'ask-rule' };
    }

    // Slow-path candidate: check session cache first.
    const cacheKeyInfo = config.cache.enabled
      ? buildCacheKey(input)
      : { cacheable: false };

    if (cacheKeyInfo.cacheable && cacheKeyInfo.key && this.deps.cache) {
      const cached = this.deps.cache.get(cacheKeyInfo.key, startedAt);
      if (cached) {
        const output = buildAllowWithOverride(
          `[cache | ${cached.reviewerId}] ${cached.reason}`,
          config,
          input,
        );
        this.writeAudit(config, {
          ts: new Date(startedAt).toISOString(),
          conversationId: input.rootConversationId ?? input.conversationId,
          toolName: input.toolCall.name,
          path: 'cache',
          trigger: classification.trigger,
          mode: config.mode,
          decision: output.decision,
          reason: output.reason ?? '',
          reviewerId: cached.reviewerId,
          latencyMs: Math.max(0, now() - startedAt),
        });
        return {
          output,
          path: 'cache',
          trigger: classification.trigger,
          reviewerId: cached.reviewerId,
        };
      }
    }

    if (dryRun) {
      const output: PreToolUseOutput = {
        decision: 'ask',
        reason: `[dry-run] Would invoke LLM reviewer (trigger=${classification.trigger}, mode=${config.mode})`,
      };
      return { output, path: 'slow', trigger: classification.trigger };
    }

    const args = (input.toolCall.args ?? {}) as Record<string, unknown>;
    const reviewRequest: ReviewRequest = {
      toolName: input.toolCall.name,
      args: config.redactForReviewer
        ? (redactUnknown(args) as Record<string, unknown>)
        : args,
      trigger: classification.trigger,
      lastUserInput:
        config.redactForReviewer && input.lastUserInput
          ? redactText(input.lastUserInput)
          : input.lastUserInput,
      cwd: input.cwd,
      workspacePaths: input.workspacePaths ?? [],
    };

    const runner =
      this.deps.reviewerRunner ??
      (await import('../adapters/llm-reviewer.js')).runReviewFallbackChain;
    const outcome = await runner(reviewRequest, config);

    const output = mapOutcomeToHookOutput({
      outcome,
      mode: config.mode,
      config,
      toolCall: input.toolCall,
    });

    if (
      outcome.ok &&
      outcome.result.verdict === 'allow' &&
      outcome.result.risk === 'low' &&
      output.decision === 'allow' &&
      cacheKeyInfo.cacheable &&
      cacheKeyInfo.key &&
      this.deps.cache
    ) {
      this.deps.cache.set(
        cacheKeyInfo.key,
        {
          reason: outcome.result.reason,
          reviewerId: outcome.reviewerId,
        },
        config.cache.ttlMs,
        config.cache.maxEntries,
        now(),
      );
    }

    this.writeAudit(config, {
      ts: new Date(startedAt).toISOString(),
      conversationId: input.rootConversationId ?? input.conversationId,
      toolName: input.toolCall.name,
      path: 'slow',
      trigger: classification.trigger,
      mode: config.mode,
      decision: output.decision,
      reason: output.reason ?? '',
      reviewerId: outcome.ok ? outcome.reviewerId : undefined,
      latencyMs: Math.max(0, now() - startedAt),
      argsPreview: input.toolCall.args,
    });

    return {
      output,
      path: 'slow',
      trigger: classification.trigger,
      reviewerId: outcome.ok ? outcome.reviewerId : undefined,
    };
  }
}
