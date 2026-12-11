export type ReviewVerdict = 'allow' | 'deny' | 'escalate';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface ReviewRequest {
  toolName: string;
  args: Record<string, unknown>;
  trigger: string;
  lastUserInput?: string;
  cwd?: string;
  workspacePaths: string[];
}

export interface ReviewResult {
  verdict: ReviewVerdict;
  risk: RiskLevel;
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
