import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { PreToolUseDecision } from '../contracts/agy-hook.js';
import type { PostureMode } from '../contracts/config.js';
import type { RiskLevel, UserAuthorization } from '../contracts/review.js';
import { redactText, redactUnknown } from '../domain/redactor.js';

export interface AuditRecord {
  ts: string;
  conversationId?: string;
  toolName: string;
  path: 'fast' | 'cache' | 'slow';
  trigger: string;
  mode: PostureMode;
  decision: PreToolUseDecision;
  permissionOverrides?: string[];
  risk?: RiskLevel;
  userAuthorization?: UserAuthorization;
  reason: string;
  reviewerId?: string;
  latencyMs: number;
  argsPreview?: unknown;
}

export class AuditLogger {
  readonly filePath: string;

  constructor(dataDir: string, overrideFilePath?: string) {
    this.filePath = overrideFilePath || path.join(dataDir, 'audit.jsonl');
  }

  write(record: AuditRecord): void {
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      const sanitized: AuditRecord = {
        ...record,
        permissionOverrides: record.permissionOverrides?.map((item) =>
          redactText(item),
        ),
        reason: redactText(record.reason),
        argsPreview:
          record.argsPreview !== undefined
            ? redactUnknown(record.argsPreview)
            : undefined,
      };
      appendFileSync(this.filePath, `${JSON.stringify(sanitized)}\n`, 'utf8');
    } catch {
      // Audit logging is best-effort and must never break hook execution.
    }
  }

  tail(limit = 20): AuditRecord[] {
    if (!existsSync(this.filePath)) {
      return [];
    }
    try {
      const lines = readFileSync(this.filePath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean);
      return lines
        .slice(-Math.max(1, limit))
        .map((line) => JSON.parse(line) as AuditRecord);
    } catch {
      return [];
    }
  }
}
