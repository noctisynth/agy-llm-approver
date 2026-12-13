import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAgyPermissions } from '../adapters/agy-permissions.js';
import { AuditLogger } from '../adapters/audit-log.js';
import {
  getDataDir,
  getGlobalConfigPath,
  loadApproverConfig,
  resolveRealPathForTarget,
} from '../adapters/config-loader.js';
import { FileSessionCache } from '../adapters/session-cache.js';
import type { PreToolUseInput } from '../contracts/agy-hook.js';
import type { PostureMode, ReviewerTarget } from '../contracts/config.js';
import { ApprovalService } from '../services/approval-service.js';

const STARTER_CONFIG = {
  mode: 'balanced',
  onReviewerError: 'ask',
  trustSandboxedCommands: true,
  emitPermissionOverrides: true,
  redactForReviewer: true,
  totalTimeoutMs: 30000,
  cache: {
    enabled: true,
    ttlMs: 600000,
    maxEntries: 500,
  },
  audit: {
    enabled: true,
  },
  context: {
    enabled: true,
    maxTailBytes: 65536,
    maxUserMessages: 3,
    maxEvidenceEntries: 4,
    maxEntryChars: 600,
  },
  rules: {
    enableDefaultDenyRules: true,
    allow: [],
    deny: [],
    review: [],
  },
  reviewers: [
    {
      id: 'primary-openai-compatible',
      provider: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: runtime config placeholder
      apiKey: '${OPENAI_API_KEY}',
      timeoutMs: 20000,
    },
    {
      id: 'fallback-ollama',
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5-coder:7b',
      think: false,
      timeoutMs: 15000,
    },
  ],
};

function parseFlags(args: string[]): {
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token) {
      continue;
    }
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = args[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }
  return { positional, flags };
}

function maskReviewer(reviewer: ReviewerTarget): Record<string, unknown> {
  if (reviewer.provider === 'cli') {
    return { ...reviewer };
  }
  const cloned: Record<string, unknown> = { ...reviewer };
  if ('apiKey' in cloned && typeof cloned.apiKey === 'string') {
    const val = cloned.apiKey;
    cloned.apiKey = val.startsWith('${') ? val : '***';
  }
  return cloned;
}

function printOutput(data: unknown, asJson: boolean): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  if (typeof data === 'string') {
    process.stdout.write(`${data}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function printHelp(): void {
  process.stdout.write(
    [
      'agy-llm-approver CLI',
      '',
      'Commands:',
      '  init [--force] [--path <file>]          Create starter config.json',
      '  status [--json]                         Show resolved config and plugin status',
      '  mode <nonblocking|balanced|strict> [--project <dir>]',
      '                                          Update global or project posture mode',
      '  test --tool <name> [options]            Simulate a PreToolUse evaluation',
      '       [--cmd <cmd>] [--bypass-sandbox] [--path <file>]',
      '       [--server <srv>] [--mcp-tool <t>] [--user-input <text>]',
      '       [--mode <mode>] [--dry-run] [--json]',
      '  logs [--tail <n>] [--json]              Inspect recent audit records',
      '  cache clear                             Clear session approval cache',
      '',
    ].join('\n'),
  );
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const subcommand = args[0];
  const { positional, flags } = parseFlags(args.slice(1));
  const asJson = flags.json === true;

  if (
    !subcommand ||
    subcommand === '--help' ||
    subcommand === '-h' ||
    subcommand === 'help'
  ) {
    printHelp();
    return;
  }

  if (subcommand === 'init') {
    const targetPath =
      typeof flags.path === 'string' ? flags.path : getGlobalConfigPath();
    const force = flags.force === true;
    if (existsSync(targetPath) && !force) {
      throw new Error(
        `Config already exists at ${targetPath}. Pass --force to overwrite.`,
      );
    }
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(
      targetPath,
      `${JSON.stringify(STARTER_CONFIG, null, 2)}\n`,
      'utf8',
    );
    printOutput({ ok: true, configPath: targetPath }, asJson);
    return;
  }

  if (subcommand === 'status') {
    const loaded = loadApproverConfig({ cwd: process.cwd() });
    const dataDir = getDataDir();
    const pluginLinkPath = path.join(
      os.homedir(),
      '.gemini',
      'config',
      'plugins',
      'agy-llm-approver',
    );
    const auditFile =
      loaded.config.audit.filePath || path.join(dataDir, 'audit.jsonl');
    const summary = {
      mode: loaded.config.mode,
      onReviewerError: loaded.config.onReviewerError ?? null,
      emitPermissionOverrides: loaded.config.emitPermissionOverrides,
      globalConfigPath: loaded.globalConfigPath,
      projectConfigPath: loaded.projectConfigPath ?? null,
      loadedFiles: loaded.loadedFiles,
      pluginLinked: existsSync(pluginLinkPath),
      pluginLinkPath,
      cacheFile: path.join(dataDir, 'cache.json'),
      auditFile,
      reviewers: loaded.config.reviewers.map(maskReviewer),
    };
    printOutput(summary, asJson);
    return;
  }

  if (subcommand === 'mode') {
    const targetMode = positional[0] as PostureMode | undefined;
    if (
      targetMode !== 'nonblocking' &&
      targetMode !== 'balanced' &&
      targetMode !== 'strict'
    ) {
      throw new Error(
        'Usage: agy-llm-approver mode <nonblocking|balanced|strict> [--project <dir>]',
      );
    }
    const targetFile =
      typeof flags.project === 'string'
        ? path.join(flags.project, '.agents', 'llm-approver.json')
        : getGlobalConfigPath();
    let existing: Record<string, unknown> = {};
    if (existsSync(targetFile)) {
      try {
        existing = JSON.parse(readFileSync(targetFile, 'utf8')) as Record<
          string,
          unknown
        >;
      } catch {
        existing = {};
      }
    }
    existing.mode = targetMode;
    if (
      targetMode === 'nonblocking' &&
      existing.onReviewerError === undefined
    ) {
      existing.onReviewerError = 'deny';
    }
    mkdirSync(path.dirname(targetFile), { recursive: true });
    writeFileSync(targetFile, `${JSON.stringify(existing, null, 2)}\n`, 'utf8');
    printOutput({ ok: true, mode: targetMode, file: targetFile }, asJson);
    return;
  }

  if (subcommand === 'test') {
    const toolName =
      typeof flags.tool === 'string' ? flags.tool : 'run_command';
    const cwd = process.cwd();
    const loaded = loadApproverConfig({ cwd, workspacePaths: [cwd] });
    if (
      flags.mode === 'nonblocking' ||
      flags.mode === 'balanced' ||
      flags.mode === 'strict'
    ) {
      loaded.config.mode = flags.mode;
    }

    const toolArgs: Record<string, unknown> = {};
    if (toolName === 'run_command') {
      toolArgs.CommandLine =
        typeof flags.cmd === 'string' ? flags.cmd : 'echo hello';
      toolArgs.BypassSandbox = flags['bypass-sandbox'] === true;
    } else if (toolName === 'write_file' || toolName === 'edit_file') {
      toolArgs.Path = typeof flags.path === 'string' ? flags.path : 'README.md';
    } else if (toolName === 'call_mcp_tool') {
      toolArgs.ServerName =
        typeof flags.server === 'string' ? flags.server : 'demo';
      toolArgs.ToolName =
        typeof flags['mcp-tool'] === 'string' ? flags['mcp-tool'] : 'ping';
    }

    const input: PreToolUseInput = {
      hookEventName: 'PreToolUse',
      conversationId: 'cli-test-session',
      cwd,
      workspacePaths: [cwd],
      lastUserInput:
        typeof flags['user-input'] === 'string'
          ? flags['user-input']
          : 'Run diagnostic tool call',
      toolCall: {
        id: 'cli-test-call',
        name: toolName,
        args: toolArgs,
      },
    };

    const dataDir = getDataDir();
    const service = new ApprovalService({
      cache: new FileSessionCache(dataDir),
      auditLog: new AuditLogger(dataDir, loaded.config.audit.filePath),
      resolvePath: resolveRealPathForTarget,
    });

    const result = await service.evaluate({
      input,
      config: loaded.config,
      recursionActive: false,
      agyPermissions: loadAgyPermissions(input.workspacePaths, input.cwd),
      dryRun: flags['dry-run'] === true,
    });

    printOutput(result, asJson);
    return;
  }

  if (subcommand === 'logs') {
    const loaded = loadApproverConfig({ cwd: process.cwd() });
    const logger = new AuditLogger(getDataDir(), loaded.config.audit.filePath);
    const tailCount =
      typeof flags.tail === 'string' ? Number.parseInt(flags.tail, 10) : 20;
    const records = logger.tail(Number.isFinite(tailCount) ? tailCount : 20);
    printOutput(records, asJson);
    return;
  }

  if (subcommand === 'cache' && positional[0] === 'clear') {
    const cache = new FileSessionCache(getDataDir());
    cache.clear();
    printOutput({ ok: true, cleared: cache.filePath }, asJson);
    return;
  }

  throw new Error(`Unknown command: ${subcommand}`);
}

runCli().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
});
