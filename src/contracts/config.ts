export type PostureMode = 'nonblocking' | 'balanced' | 'strict';

export type ReviewerErrorAction = 'deny' | 'ask' | 'force_ask';

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high';

export interface OpenAiReviewerTarget {
  id?: string;
  provider: 'openai';
  model: string;
  apiKey?: string;
  baseUrl?: string;
  apiMode?: 'chat' | 'responses';
  reasoningEffort?: ReasoningEffort;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface OpenAiCompatibleReviewerTarget {
  id?: string;
  provider: 'openai-compatible';
  model: string;
  baseUrl: string;
  apiKey?: string;
  supportsStructuredOutputs?: boolean;
  reasoningEffort?: ReasoningEffort;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface AnthropicReviewerTarget {
  id?: string;
  provider: 'anthropic';
  model: string;
  apiKey?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface GoogleReviewerTarget {
  id?: string;
  provider: 'google' | 'gemini';
  model: string;
  apiKey?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface OllamaReviewerTarget {
  id?: string;
  provider: 'ollama';
  model: string;
  baseUrl?: string;
  think?: boolean;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface CliReviewerTarget {
  id?: string;
  provider: 'cli';
  command: string[];
  timeoutMs?: number;
  env?: Record<string, string>;
}

export type ReviewerTarget =
  | OpenAiReviewerTarget
  | OpenAiCompatibleReviewerTarget
  | AnthropicReviewerTarget
  | GoogleReviewerTarget
  | OllamaReviewerTarget
  | CliReviewerTarget;

export interface StaticRules {
  allow?: string[];
  deny?: string[];
  review?: string[];
  enableDefaultDenyRules?: boolean;
}

export interface CacheConfig {
  enabled: boolean;
  ttlMs: number;
  maxEntries: number;
}

export interface AuditConfig {
  enabled: boolean;
  filePath?: string;
}

export interface TranscriptContextConfig {
  enabled: boolean;
  maxTailBytes: number;
  maxUserMessages: number;
  maxEvidenceEntries: number;
  maxEntryChars: number;
}

export interface ApproverConfig {
  mode: PostureMode;
  onReviewerError?: ReviewerErrorAction;
  trustSandboxedCommands: boolean;
  emitPermissionOverrides: boolean;
  redactForReviewer: boolean;
  totalTimeoutMs: number;
  cache: CacheConfig;
  audit: AuditConfig;
  context: TranscriptContextConfig;
  rules: StaticRules;
  reviewers: ReviewerTarget[];
}

export const DEFAULT_CONFIG: ApproverConfig = {
  mode: 'balanced',
  trustSandboxedCommands: true,
  emitPermissionOverrides: true,
  redactForReviewer: true,
  totalTimeoutMs: 30_000,
  cache: {
    enabled: true,
    ttlMs: 600_000,
    maxEntries: 500,
  },
  audit: {
    enabled: true,
  },
  context: {
    enabled: true,
    maxTailBytes: 65_536,
    maxUserMessages: 3,
    maxEvidenceEntries: 4,
    maxEntryChars: 600,
  },
  rules: {
    enableDefaultDenyRules: true,
  },
  reviewers: [],
};
