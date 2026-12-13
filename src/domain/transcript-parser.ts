import type { TranscriptContextConfig } from '../contracts/config.js';
import type {
  ReviewContextEntry,
  ReviewTranscriptContext,
} from '../contracts/review.js';

const USER_REQUEST_OPEN = '<USER_REQUEST>';
const USER_REQUEST_CLOSE = '</USER_REQUEST>';
const METADATA_OPEN = '<ADDITIONAL_METADATA>';
const METADATA_CLOSE = '</ADDITIONAL_METADATA>';
const TRUNCATION_SUFFIX = ' ...[truncated]';
const MID_TRUNCATION_MARKER = ' ...[truncated]... ';

function hasSyntheticSystemMarker(raw: string): boolean {
  return (
    raw.includes('<SYSTEM_MESSAGE>') ||
    raw.toUpperCase().includes('[AUTONOMOUS WAKEUP')
  );
}

function sliceCodePointSafe(text: string, maxUnits: number): string {
  if (maxUnits <= 0) {
    return '';
  }
  if (text.length <= maxUnits) {
    return text;
  }
  let end = maxUnits;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end--;
  }
  return text.slice(0, end);
}

function sliceTailCodePointSafe(text: string, maxUnits: number): string {
  if (maxUnits <= 0) {
    return '';
  }
  if (text.length <= maxUnits) {
    return text;
  }
  let start = text.length - maxUnits;
  const firstCode = text.charCodeAt(start);
  if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
    start++;
  }
  return text.slice(start);
}

function truncateText(
  raw: string,
  maxChars: number,
  preserveTail = false,
): { text: string; wasTruncated: boolean } {
  const normalized = raw.trim();
  if (normalized.length <= maxChars) {
    return { text: normalized, wasTruncated: false };
  }
  if (preserveTail && maxChars > MID_TRUNCATION_MARKER.length + 8) {
    const budget = maxChars - MID_TRUNCATION_MARKER.length;
    const headBudget = Math.floor(budget * 0.3);
    const tailBudget = budget - headBudget;
    const head = sliceCodePointSafe(normalized, headBudget).trimEnd();
    const tail = sliceTailCodePointSafe(normalized, tailBudget).trimStart();
    return {
      text: `${head}${MID_TRUNCATION_MARKER}${tail}`,
      wasTruncated: true,
    };
  }
  if (maxChars <= TRUNCATION_SUFFIX.length) {
    return {
      text: sliceCodePointSafe(normalized, maxChars),
      wasTruncated: true,
    };
  }
  const head = sliceCodePointSafe(
    normalized,
    maxChars - TRUNCATION_SUFFIX.length,
  ).trimEnd();
  return {
    text: `${head}${TRUNCATION_SUFFIX}`,
    wasTruncated: true,
  };
}

function isAllowedTrailingEnvelope(rest: string): boolean {
  const trimmed = rest.trim();
  if (trimmed.length === 0) {
    return true;
  }
  if (
    trimmed.startsWith(METADATA_OPEN) &&
    trimmed.endsWith(METADATA_CLOSE) &&
    !trimmed.includes(USER_REQUEST_OPEN)
  ) {
    return true;
  }
  return false;
}

/**
 * Deterministic O(n) envelope parser for host-verified USER_EXPLICIT entries.
 * Rejects synthetic system messages and any embedded/quoted <USER_REQUEST> tags.
 */
export function extractTrustedUserText(
  rawContent: string | undefined,
): string | undefined {
  if (typeof rawContent !== 'string' || rawContent.trim().length === 0) {
    return undefined;
  }
  if (hasSyntheticSystemMarker(rawContent)) {
    return undefined;
  }
  const trimmed = rawContent.trim();
  if (trimmed.startsWith(USER_REQUEST_OPEN)) {
    const closeIdx = trimmed.indexOf(
      USER_REQUEST_CLOSE,
      USER_REQUEST_OPEN.length,
    );
    if (closeIdx === -1) {
      return undefined;
    }
    const inner = trimmed.slice(USER_REQUEST_OPEN.length, closeIdx).trim();
    const trailing = trimmed.slice(closeIdx + USER_REQUEST_CLOSE.length);
    if (
      !inner ||
      inner.includes(USER_REQUEST_OPEN) ||
      !isAllowedTrailingEnvelope(trailing)
    ) {
      return undefined;
    }
    return inner;
  }

  if (
    trimmed.includes(USER_REQUEST_OPEN) ||
    trimmed.includes(USER_REQUEST_CLOSE)
  ) {
    return undefined;
  }

  const metaIdx = trimmed.indexOf(METADATA_OPEN);
  const body = metaIdx >= 0 ? trimmed.slice(0, metaIdx).trim() : trimmed;
  return body.length > 0 ? body : undefined;
}

export function isTrustedUserText(rawContent: string | undefined): boolean {
  return extractTrustedUserText(rawContent) !== undefined;
}

function stripTimestampHeaders(rawContent: string): string {
  let cursor = rawContent;
  for (const prefix of ['Created At:', 'Completed At:']) {
    if (cursor.startsWith(prefix)) {
      const nl = cursor.indexOf('\n');
      cursor = nl === -1 ? '' : cursor.slice(nl + 1);
    }
  }
  return cursor.trim();
}

export interface ParseTranscriptOptions {
  /** Optional text transform (e.g. secret redaction) applied BEFORE truncation. */
  transformText?: (text: string) => string;
}

/**
 * Pure parser converting the bounded tail of an AGY JSONL transcript into
 * provenance-separated trusted user instructions and untrusted recent evidence.
 */
export function parseTranscriptTail(
  rawTail: string,
  config: TranscriptContextConfig,
  startsMidFile: boolean,
  options: ParseTranscriptOptions = {},
): ReviewTranscriptContext | undefined {
  const maxEntryChars = Math.floor(config.maxEntryChars);
  if (!config.enabled || maxEntryChars <= 0 || rawTail.trim().length === 0) {
    return undefined;
  }

  let truncated = startsMidFile;
  let body = rawTail;
  if (startsMidFile) {
    const firstNewline = body.indexOf('\n');
    if (firstNewline === -1) {
      return undefined;
    }
    body = body.slice(firstNewline + 1);
  }

  const transform = options.transformText;
  const allUserMessages: Array<{ text: string; wasTruncated: boolean }> = [];
  const allEvidence: Array<ReviewContextEntry & { seq: number }> = [];
  let seq = 0;

  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== 'object') {
      continue;
    }
    const entry = parsed as Record<string, unknown>;
    const type = typeof entry.type === 'string' ? entry.type : '';
    const source = typeof entry.source === 'string' ? entry.source : '';
    const content = typeof entry.content === 'string' ? entry.content : '';

    if (!content) {
      continue;
    }

    if (type === 'USER_INPUT' && source === 'USER_EXPLICIT') {
      const userText = extractTrustedUserText(content);
      if (userText) {
        const prepared = transform ? transform(userText) : userText;
        const res = truncateText(prepared, maxEntryChars);
        if (res.wasTruncated) {
          truncated = true;
        }
        allUserMessages.push(res);
      }
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      const visible = content.trim();
      if (visible.length > 0) {
        const prepared = transform ? transform(visible) : visible;
        const res = truncateText(prepared, maxEntryChars, true);
        if (res.wasTruncated) {
          truncated = true;
        }
        allEvidence.push({ role: 'assistant', text: res.text, seq: seq++ });
      }
      continue;
    }

    if (type === 'GENERIC') {
      const toolText = stripTimestampHeaders(content);
      if (toolText.length > 0) {
        const prepared = transform ? transform(toolText) : toolText;
        const res = truncateText(prepared, maxEntryChars);
        if (res.wasTruncated) {
          truncated = true;
        }
        allEvidence.push({ role: 'tool', text: res.text, seq: seq++ });
      }
    }
  }

  const maxUsers = Math.max(0, Math.floor(config.maxUserMessages));
  const maxEvidence = Math.max(0, Math.floor(config.maxEvidenceEntries));

  if (allUserMessages.length > maxUsers || allEvidence.length > maxEvidence) {
    truncated = true;
  }

  const retainedUsers = maxUsers > 0 ? allUserMessages.slice(-maxUsers) : [];
  const trustedUserMessages = retainedUsers.map((item) => item.text);
  const hasTruncatedUserMessage = retainedUsers.some(
    (item) => item.wasTruncated,
  );

  // Reserve slots for recent assistant replies so tool output chatter cannot evict
  // the proposal/question that a short user confirmation (e.g. "好。") refers to.
  let recentEvidence: ReviewContextEntry[] = [];
  if (maxEvidence > 0 && allEvidence.length > 0) {
    if (allEvidence.length <= maxEvidence) {
      recentEvidence = allEvidence.map(({ role, text }) => ({ role, text }));
    } else {
      const assistantCap = Math.min(2, Math.ceil(maxEvidence / 2));
      const latestAssistants = allEvidence
        .filter((item) => item.role === 'assistant')
        .slice(-assistantCap);
      const selectedSeqs = new Set(latestAssistants.map((item) => item.seq));
      for (let i = allEvidence.length - 1; i >= 0; i--) {
        if (selectedSeqs.size >= maxEvidence) {
          break;
        }
        const item = allEvidence[i];
        if (!item || selectedSeqs.has(item.seq)) {
          continue;
        }
        selectedSeqs.add(item.seq);
      }
      recentEvidence = allEvidence
        .filter((item) => selectedSeqs.has(item.seq))
        .map(({ role, text }) => ({ role, text }));
    }
  }

  if (trustedUserMessages.length === 0 && recentEvidence.length === 0) {
    return undefined;
  }

  return {
    trustedUserMessages,
    recentEvidence,
    truncated,
    ...(hasTruncatedUserMessage ? { hasTruncatedUserMessage: true } : {}),
  };
}
