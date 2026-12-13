import type { PostureMode } from './config.js';

export type ReviewVerdict = 'allow' | 'deny' | 'escalate';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export type UserAuthorization = 'unknown' | 'low' | 'medium' | 'high';

export interface ReviewContextEntry {
  role: 'assistant' | 'tool';
  text: string;
}

export interface ReviewTranscriptContext {
  trustedUserMessages: string[];
  recentEvidence: ReviewContextEntry[];
  truncated: boolean;
  hasTruncatedUserMessage?: boolean;
}

export interface ReviewRequest {
  toolName: string;
  args: Record<string, unknown>;
  trigger: string;
  mode: PostureMode;
  lastUserInput?: string;
  cwd?: string;
  workspacePaths: string[];
  context?: ReviewTranscriptContext;
}

export interface ReviewResult {
  verdict: ReviewVerdict;
  risk: RiskLevel;
  userAuthorization: UserAuthorization;
  reason: string;
  suggestedAlternative?: string;
}

export interface ReviewerAttempt {
  reviewerId: string;
  error: string;
  latencyMs: number;
}

export type ReviewOutcome =
  | {
      ok: true;
      result: ReviewResult;
      reviewerId: string;
      latencyMs: number;
    }
  | {
      ok: false;
      error: string;
      code: 'no-reviewer-configured' | 'all-reviewers-failed';
      attempts: ReviewerAttempt[];
    };
