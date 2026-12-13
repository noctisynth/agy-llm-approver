import { createHash } from 'node:crypto';
import type { PreToolUseInput } from '../contracts/agy-hook.js';
import {
  extractCommandLine,
  extractMcpTarget,
  isSandboxBypassed,
} from './fast-path.js';
import { extractTrustedUserText } from './transcript-parser.js';

export interface CacheKeyResult {
  cacheable: boolean;
  key?: string;
}

const NON_CACHEABLE_COMMAND_PATTERN =
  /(?:;|&&|\|\||\|>|>>|>|<|\$\(|`|\b(?:rm|mv|chmod|chown|sudo|kill|pkill|dd|mkfs)\b|\bgit\s+(?:push|reset|clean)\b)/i;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

function sha256(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Generates a deterministic session-scoped cache key when safe to cache.
 */
export function buildCacheKey(input: PreToolUseInput): CacheKeyResult {
  const scope = input.rootConversationId || input.conversationId || 'default';
  const trustedUserInput = extractTrustedUserText(input.lastUserInput);
  const normalizedUserInput = (trustedUserInput ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!normalizedUserInput) {
    return { cacheable: false };
  }
  const { toolCall } = input;

  if (toolCall.name === 'run_command') {
    const normalizedCmd = extractCommandLine(toolCall)
      .trim()
      .replace(/\s+/g, ' ');
    if (!normalizedCmd || NON_CACHEABLE_COMMAND_PATTERN.test(normalizedCmd)) {
      return { cacheable: false };
    }
    const bypassed = isSandboxBypassed(toolCall);
    const key = sha256(
      JSON.stringify([
        scope,
        normalizedUserInput,
        'run_command',
        input.cwd ?? '',
        bypassed,
        normalizedCmd,
      ]),
    );
    return { cacheable: true, key };
  }

  if (toolCall.name === 'write_file' || toolCall.name === 'edit_file') {
    return { cacheable: false };
  }

  if (toolCall.name === 'call_mcp_tool') {
    const args = toolCall.args ?? {};
    const { serverName = '', toolName = '' } = extractMcpTarget(toolCall);
    const key = sha256(
      JSON.stringify([
        scope,
        normalizedUserInput,
        'call_mcp_tool',
        serverName,
        toolName,
        stableStringify(args.Arguments ?? args),
      ]),
    );
    return { cacheable: true, key };
  }

  return { cacheable: false };
}
