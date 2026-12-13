import type {
  PreToolUseInput,
  PreToolUseToolCall,
} from '../contracts/agy-hook.js';
import type { ApproverConfig } from '../contracts/config.js';
import { isPathWithinRoots } from './path-guard.js';

export interface AgyPermissionLists {
  allow: readonly string[];
  ask: readonly string[];
  deny: readonly string[];
}

export type FastPathDecision =
  | { kind: 'fast_allow'; reason: string }
  | { kind: 'fast_deny'; reason: string }
  | { kind: 'fast_ask'; reason: string }
  | { kind: 'needs_review'; trigger: string };

export interface ClassifyToolCallParams {
  input: PreToolUseInput;
  config: ApproverConfig;
  recursionActive: boolean;
  resolvedTargetPath?: string;
  resolvedAllowedRoots: readonly string[];
  agyPermissions?: AgyPermissionLists;
}

const DEFAULT_CATASTROPHIC_COMMAND_RULES: ReadonlyArray<{
  pattern: RegExp;
  reason: string;
}> = [
  {
    pattern:
      /(?:^|\s|;|&&|\|\|)rm\s+-[a-zA-Z]*[rR][a-zA-Z]*f[a-zA-Z]*\s+(?:\/(?:\*|\s|$)|~(?:\/|\s|$)|\$HOME(?:\s|\/|$))/i,
    reason:
      'Blocked catastrophic recursive delete targeting root or home directory.',
  },
  {
    pattern:
      /(?:^|\s|;|&&|\|\|)rm\s+-[a-zA-Z]*f[a-zA-Z]*[rR][a-zA-Z]*\s+(?:\/(?:\*|\s|$)|~(?:\/|\s|$)|\$HOME(?:\s|\/|$))/i,
    reason:
      'Blocked catastrophic recursive delete targeting root or home directory.',
  },
  {
    pattern: /(?:^|\s|;|&&|\|\|)mkfs(?:\.[a-z0-9]+)?\s+/i,
    reason: 'Blocked filesystem format command (mkfs).',
  },
  {
    pattern: /(?:^|\s|;|&&|\|\|)dd\s+[^|;]*\bof=\/dev\/(?:sd|nvme|disk|hd)/i,
    reason: 'Blocked raw block-device write command (dd of=/dev/...).',
  },
  {
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: 'Blocked fork bomb pattern.',
  },
  {
    pattern: /(?:curl|wget)\b[^|;\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b/i,
    reason: 'Blocked remote script pipe directly into shell.',
  },
  {
    pattern:
      /(?:~\/\.ssh|~\/\.aws|\.env\b)[^|;\n]*\|\s*(?:curl|nc|ncat|scp|rsync)\b/i,
    reason: 'Blocked potential credential exfiltration over network.',
  },
];

export function extractCommandLine(toolCall: PreToolUseToolCall): string {
  const args = toolCall.args ?? {};
  const cmd = args.CommandLine ?? args.commandLine ?? args.command;
  return typeof cmd === 'string' ? cmd : '';
}

export function isSandboxBypassed(toolCall: PreToolUseToolCall): boolean {
  const raw = toolCall.args?.BypassSandbox ?? toolCall.args?.bypassSandbox;
  return raw === true || raw === 'true';
}

export function extractTargetPath(
  toolCall: PreToolUseToolCall,
): string | undefined {
  const args = toolCall.args ?? {};
  const candidate = args.Path ?? args.TargetFile ?? args.path;
  return typeof candidate === 'string' && candidate.length > 0
    ? candidate
    : undefined;
}

export interface McpTarget {
  serverName?: string;
  toolName?: string;
}

export function extractMcpTarget(toolCall: PreToolUseToolCall): McpTarget {
  const args = toolCall.args ?? {};
  const rawServer = args.ServerName ?? args.serverName;
  const rawTool = args.ToolName ?? args.toolName;
  const serverName =
    typeof rawServer === 'string' && rawServer.trim().length > 0
      ? rawServer.trim()
      : undefined;
  const toolName =
    typeof rawTool === 'string' && rawTool.trim().length > 0
      ? rawTool.trim()
      : undefined;
  return { serverName, toolName };
}

function buildMcpTargetString(toolCall: PreToolUseToolCall): string {
  const { serverName, toolName } = extractMcpTarget(toolCall);
  return `mcp(${serverName ?? '*'}/${toolName ?? '*'})`;
}

function matchRegexList(
  patterns: readonly string[] | undefined,
  text: string,
): string | undefined {
  if (!patterns || patterns.length === 0 || !text) {
    return undefined;
  }
  for (const raw of patterns) {
    try {
      if (new RegExp(raw, 'i').test(text)) {
        return raw;
      }
    } catch {
      // Ignore malformed user regex rather than crashing the hook.
    }
  }
  return undefined;
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function matchAgyRules(
  rules: readonly string[] | undefined,
  candidates: readonly string[],
): string | undefined {
  if (!rules || rules.length === 0) {
    return undefined;
  }
  for (const rule of rules) {
    const regex = globToRegex(rule);
    for (const candidate of candidates) {
      if (candidate && regex.test(candidate)) {
        return rule;
      }
    }
  }
  return undefined;
}

function buildAgyRuleCandidates(
  toolCall: PreToolUseToolCall,
  commandLine: string,
  targetPath: string | undefined,
): string[] {
  const candidates = [toolCall.name];
  if (toolCall.name === 'run_command' && commandLine) {
    const firstToken = commandLine.trim().split(/\s+/)[0] ?? '';
    candidates.push(`command(${commandLine})`);
    if (firstToken) {
      candidates.push(`command(${firstToken})`);
    }
  } else if (
    (toolCall.name === 'write_file' || toolCall.name === 'edit_file') &&
    targetPath
  ) {
    candidates.push(`write_file(${targetPath})`);
    if (toolCall.name === 'edit_file') {
      candidates.push(`edit_file(${targetPath})`);
    }
  } else if (toolCall.name === 'call_mcp_tool') {
    candidates.push(buildMcpTargetString(toolCall));
  }
  return candidates;
}

/**
 * Pure fast-path classifier replicating AGY auto-mode approval boundaries.
 */
export function classifyToolCall(
  params: ClassifyToolCallParams,
): FastPathDecision {
  const {
    input,
    config,
    recursionActive,
    resolvedTargetPath,
    resolvedAllowedRoots,
    agyPermissions,
  } = params;
  const { toolCall } = input;

  if (recursionActive) {
    return { kind: 'fast_allow', reason: 'recursion-guard' };
  }

  const commandLine = extractCommandLine(toolCall);
  const rawTargetPath = extractTargetPath(toolCall);
  const agyCandidates = buildAgyRuleCandidates(
    toolCall,
    commandLine,
    resolvedTargetPath ?? rawTargetPath,
  );
  const userRuleTarget =
    commandLine ||
    resolvedTargetPath ||
    rawTargetPath ||
    buildMcpTargetString(toolCall);

  if (
    config.rules.enableDefaultDenyRules !== false &&
    toolCall.name === 'run_command'
  ) {
    for (const rule of DEFAULT_CATASTROPHIC_COMMAND_RULES) {
      if (rule.pattern.test(commandLine)) {
        return { kind: 'fast_deny', reason: rule.reason };
      }
    }
  }

  const customDeny = matchRegexList(config.rules.deny, userRuleTarget);
  if (customDeny) {
    return {
      kind: 'fast_deny',
      reason: `Matched configured deny rule: ${customDeny}`,
    };
  }

  const agyDeny = matchAgyRules(agyPermissions?.deny, agyCandidates);
  if (agyDeny) {
    return {
      kind: 'fast_deny',
      reason: `Matched AGY deny permission rule: ${agyDeny}`,
    };
  }

  const customReview = matchRegexList(config.rules.review, userRuleTarget);
  if (customReview) {
    return { kind: 'needs_review', trigger: 'explicit-review-rule' };
  }

  const agyAsk = matchAgyRules(agyPermissions?.ask, agyCandidates);
  const agyAllow = matchAgyRules(agyPermissions?.allow, agyCandidates);

  const customAllow = matchRegexList(config.rules.allow, userRuleTarget);
  if (customAllow && !agyAsk) {
    return { kind: 'fast_allow', reason: 'static-allow-rule' };
  }

  if (toolCall.name === 'run_command') {
    const bypassed = isSandboxBypassed(toolCall);
    if (!bypassed && config.trustSandboxedCommands) {
      if (agyAsk) {
        return { kind: 'needs_review', trigger: 'agy-ask-rule' };
      }
      return { kind: 'fast_allow', reason: 'sandboxed-command' };
    }
    if (agyAllow && !agyAsk) {
      return { kind: 'fast_allow', reason: 'agy-allow-rule' };
    }
    return {
      kind: 'needs_review',
      trigger: bypassed ? 'bypass-sandbox' : 'untrusted-sandbox-command',
    };
  }

  if (toolCall.name === 'write_file' || toolCall.name === 'edit_file') {
    if (
      resolvedTargetPath &&
      isPathWithinRoots(resolvedTargetPath, resolvedAllowedRoots) &&
      !agyAsk
    ) {
      return { kind: 'fast_allow', reason: 'in-workspace-write' };
    }
    if (agyAllow && !agyAsk) {
      return { kind: 'fast_allow', reason: 'agy-allow-rule' };
    }
    return { kind: 'needs_review', trigger: 'outside-workspace-write' };
  }

  if (toolCall.name === 'call_mcp_tool') {
    if (agyAllow && !agyAsk) {
      return { kind: 'fast_allow', reason: 'agy-allow-rule' };
    }
    return { kind: 'needs_review', trigger: 'mcp-tool' };
  }

  return { kind: 'needs_review', trigger: 'other-tool' };
}
