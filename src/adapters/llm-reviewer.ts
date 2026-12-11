import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  generateText,
  type LanguageModel,
  NoObjectGeneratedError,
  Output,
} from 'ai';
import { z } from 'zod';
import type { ApproverConfig, ReviewerTarget } from '../contracts/config.js';
import type {
  ReviewerAttempt,
  ReviewOutcome,
  ReviewRequest,
  ReviewResult,
} from '../contracts/review.js';
import { extractJsonObject, invokeCliReviewer } from './cli-reviewer.js';
import { interpolateEnvString } from './config-loader.js';

(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

const REVIEW_RESULT_SCHEMA = z.object({
  verdict: z.enum(['allow', 'deny', 'escalate']),
  risk: z.enum(['low', 'medium', 'high', 'critical']),
  reason: z.string().min(1).max(500),
  suggestedAlternative: z.string().max(500).optional(),
});

const OLLAMA_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'risk', 'reason'],
  properties: {
    verdict: { type: 'string', enum: ['allow', 'deny', 'escalate'] },
    risk: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
    reason: { type: 'string' },
    suggestedAlternative: { type: 'string' },
  },
};

const SYSTEM_PROMPT = [
  'You are an independent security and safety reviewer for an autonomous coding agent.',
  'Decide whether the proposed tool call should be allowed, denied with a safer alternative, or escalated.',
  'Evaluation rules:',
  '1. Verify alignment with lastUserInput and the workspace scope.',
  '2. Prefer verdict="allow" for normal developer tasks (package managers, git/gh/test/build/network fetches, reading/writing expected temp or config artifacts) when blast radius is bounded and non-destructive.',
  '3. Choose verdict="deny" and provide a concrete suggestedAlternative when the action is unnecessarily risky, overly broad, or can be accomplished safely inside the sandbox/workspace.',
  '4. Choose verdict="escalate" only for genuinely high-impact irreversible actions (production deploys, destructive system-wide changes, credential changes, force pushes to shared branches) where human judgment is warranted.',
  '5. Never approve credential exfiltration, destructive wildcard deletes outside workspace, or piping untrusted remote scripts into a shell.',
  'Respond with ONLY a single raw JSON object (no markdown fences, no extra prose) matching this exact shape:',
  '{"verdict":"allow"|"deny"|"escalate","risk":"low"|"medium"|"high"|"critical","reason":"concise explanation","suggestedAlternative":"optional safer alternative when verdict is deny or escalate"}',
].join('\n');

function buildPromptText(request: ReviewRequest): string {
  return JSON.stringify(
    {
      trigger: request.trigger,
      lastUserInput: request.lastUserInput ?? '(not provided)',
      cwd: request.cwd ?? '(unknown)',
      workspacePaths: request.workspacePaths,
      toolName: request.toolName,
      args: request.args,
    },
    null,
    2,
  );
}

function getReviewerId(target: ReviewerTarget, index: number): string {
  if (target.id && target.id.trim().length > 0) {
    return target.id;
  }
  if (target.provider === 'cli') {
    return `cli:${target.command[0] ?? index}`;
  }
  return `${target.provider}:${target.model}`;
}

function resolveOptionalTemplate(
  raw: string | undefined,
  fieldName: string,
): string | undefined {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  const { value, missingVars } = interpolateEnvString(raw);
  if (missingVars.length > 0) {
    throw new Error(
      `Missing environment variable(s) for ${fieldName}: ${missingVars.join(', ')}`,
    );
  }
  return value;
}

function resolveHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!headers) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(headers)) {
    const resolved = resolveOptionalTemplate(rawValue, `header:${key}`);
    if (resolved !== undefined) {
      out[key] = resolved;
    }
  }
  return out;
}

export function resolveEffectiveApiKey(params: {
  provider: 'openai' | 'openai-compatible' | 'anthropic' | 'google' | 'gemini';
  resolvedApiKey?: string;
  baseURL?: string;
  env?: NodeJS.ProcessEnv;
}): string | undefined {
  if (params.resolvedApiKey && params.resolvedApiKey.length > 0) {
    return params.resolvedApiKey;
  }

  const env = params.env ?? process.env;
  let envKey: string | undefined;
  if (params.provider === 'openai') {
    envKey = env.OPENAI_API_KEY;
  } else if (params.provider === 'anthropic') {
    envKey = env.ANTHROPIC_API_KEY;
  } else if (params.provider === 'google' || params.provider === 'gemini') {
    envKey = env.GOOGLE_GENERATIVE_AI_API_KEY || env.GEMINI_API_KEY;
  }

  if (envKey && envKey.length > 0) {
    return envKey;
  }

  if (params.baseURL && params.baseURL.length > 0) {
    return 'not-needed';
  }

  return undefined;
}

function buildLanguageModel(
  target: Exclude<ReviewerTarget, { provider: 'ollama' | 'cli' }>,
): LanguageModel {
  const resolvedApiKey = resolveOptionalTemplate(target.apiKey, 'apiKey');
  const baseURL = resolveOptionalTemplate(target.baseUrl, 'baseUrl');
  const apiKey = resolveEffectiveApiKey({
    provider: target.provider,
    resolvedApiKey,
    baseURL,
  });
  const headers = resolveHeaders(target.headers);

  if (target.provider === 'openai') {
    const provider = createOpenAI({
      ...(apiKey ? { apiKey } : {}),
      ...(baseURL ? { baseURL } : {}),
      ...(headers ? { headers } : {}),
    });
    return target.apiMode === 'chat'
      ? provider.chat(target.model)
      : provider(target.model);
  }

  if (target.provider === 'openai-compatible') {
    if (!baseURL) {
      throw new Error('openai-compatible reviewer requires baseUrl');
    }
    const provider = createOpenAICompatible({
      name: target.id || 'openai-compatible',
      baseURL,
      supportsStructuredOutputs: target.supportsStructuredOutputs ?? false,
      ...(apiKey ? { apiKey } : {}),
      ...(headers ? { headers } : {}),
    });
    return provider.chatModel(target.model);
  }

  if (target.provider === 'anthropic') {
    const provider = createAnthropic({
      ...(apiKey ? { apiKey } : {}),
      ...(baseURL ? { baseURL } : {}),
      ...(headers ? { headers } : {}),
    });
    return provider(target.model);
  }

  const provider = createGoogleGenerativeAI({
    ...(apiKey ? { apiKey } : {}),
    ...(baseURL ? { baseURL } : {}),
    ...(headers ? { headers } : {}),
  });
  return provider(target.model);
}

async function runOllamaReviewer(
  target: Extract<ReviewerTarget, { provider: 'ollama' }>,
  promptText: string,
  signal: AbortSignal,
): Promise<ReviewResult> {
  const baseUrl =
    resolveOptionalTemplate(target.baseUrl, 'baseUrl') ||
    'http://127.0.0.1:11434';
  const headers = resolveHeaders(target.headers) ?? {};
  const url = `${baseUrl.replace(/\/+$/, '')}/api/chat`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({
      model: target.model,
      stream: false,
      think: target.think ?? false,
      format: OLLAMA_JSON_SCHEMA,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: promptText },
      ],
      options: {
        temperature: 0,
      },
    }),
    signal,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Ollama HTTP ${response.status}: ${text.slice(0, 200)}`);
  }

  const data = (await response.json()) as {
    message?: { content?: string };
  };
  const content = data.message?.content;
  if (!content) {
    throw new Error('Ollama returned empty message content');
  }
  const parsed: unknown = JSON.parse(content);
  return REVIEW_RESULT_SCHEMA.parse(parsed);
}

function buildProviderOptions(
  target: Exclude<ReviewerTarget, { provider: 'ollama' | 'cli' }>,
): Record<string, Record<string, string>> | undefined {
  if (
    (target.provider !== 'openai' && target.provider !== 'openai-compatible') ||
    !target.reasoningEffort
  ) {
    return undefined;
  }
  const key =
    target.provider === 'openai' ? 'openai' : target.id || 'openai-compatible';
  return {
    [key]: {
      reasoningEffort: target.reasoningEffort,
    },
  };
}

async function invokeSingleReviewer(
  target: ReviewerTarget,
  promptText: string,
  signal: AbortSignal,
): Promise<ReviewResult> {
  if (target.provider === 'cli') {
    const raw = await invokeCliReviewer(
      target,
      `${SYSTEM_PROMPT}\n\nRequest:\n${promptText}`,
      signal,
    );
    return REVIEW_RESULT_SCHEMA.parse(raw);
  }

  if (target.provider === 'ollama') {
    return await runOllamaReviewer(target, promptText, signal);
  }

  const model = buildLanguageModel(target);
  const providerOptions = buildProviderOptions(target);

  if (
    target.provider === 'openai-compatible' &&
    target.supportsStructuredOutputs !== true
  ) {
    const { text } = await generateText({
      model,
      system: SYSTEM_PROMPT,
      prompt: promptText,
      maxRetries: 0,
      abortSignal: signal,
      ...(providerOptions ? { providerOptions } : {}),
    });
    return REVIEW_RESULT_SCHEMA.parse(extractJsonObject(text));
  }

  try {
    const { output } = await generateText({
      model,
      output: Output.object({ schema: REVIEW_RESULT_SCHEMA }),
      system: SYSTEM_PROMPT,
      prompt: promptText,
      maxRetries: 0,
      abortSignal: signal,
      ...(providerOptions ? { providerOptions } : {}),
    });
    return REVIEW_RESULT_SCHEMA.parse(output);
  } catch (err) {
    if (
      NoObjectGeneratedError.isInstance(err) &&
      typeof err.text === 'string' &&
      err.text.trim().length > 0
    ) {
      return REVIEW_RESULT_SCHEMA.parse(extractJsonObject(err.text));
    }
    throw err;
  }
}

/**
 * Evaluates a slow-path tool call across configured reviewers with fallback & timeout budgets.
 */
export async function runReviewFallbackChain(
  request: ReviewRequest,
  config: ApproverConfig,
): Promise<ReviewOutcome> {
  if (config.reviewers.length === 0) {
    return {
      ok: false,
      code: 'no-reviewer-configured',
      error: 'No reviewer configured',
      attempts: [],
    };
  }

  const promptText = buildPromptText(request);
  const deadlineMs = Date.now() + Math.max(1000, config.totalTimeoutMs);
  const attempts: ReviewerAttempt[] = [];

  for (let i = 0; i < config.reviewers.length; i++) {
    const target = config.reviewers[i];
    if (!target) {
      continue;
    }
    const reviewerId = getReviewerId(target, i);
    const remainingTotalMs = deadlineMs - Date.now();
    if (remainingTotalMs <= 50) {
      attempts.push({
        reviewerId,
        error: 'Total review timeout budget exhausted',
        latencyMs: 0,
      });
      break;
    }

    const perAttemptMs = Math.min(target.timeoutMs ?? 30_000, remainingTotalMs);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Timed out after ${perAttemptMs}ms`));
    }, perAttemptMs);

    const startedAt = Date.now();
    try {
      const result = await invokeSingleReviewer(
        target,
        promptText,
        controller.signal,
      );
      clearTimeout(timer);
      return {
        ok: true,
        result,
        reviewerId,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      clearTimeout(timer);
      const message = err instanceof Error ? err.message : String(err);
      attempts.push({
        reviewerId,
        error: message.slice(0, 300),
        latencyMs: Date.now() - startedAt,
      });
    }
  }

  const summary =
    attempts.map((a) => `${a.reviewerId}: ${a.error}`).join('; ') ||
    'All reviewers failed';

  return {
    ok: false,
    code: 'all-reviewers-failed',
    error: summary,
    attempts,
  };
}
