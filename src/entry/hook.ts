import { loadAgyPermissions } from '../adapters/agy-permissions.js';
import { AuditLogger } from '../adapters/audit-log.js';
import {
  getDataDir,
  loadApproverConfig,
  resolveRealPathForTarget,
} from '../adapters/config-loader.js';
import { FileSessionCache } from '../adapters/session-cache.js';
import { readTranscriptContext } from '../adapters/transcript-context.js';
import type {
  PreToolUseInput,
  PreToolUseOutput,
} from '../contracts/agy-hook.js';
import { ApprovalService } from '../services/approval-service.js';

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    process.stdin.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', (err) => {
      reject(err);
    });
  });
}

function getFallbackErrorOutput(): PreToolUseOutput {
  const mode = process.env.AGY_APPROVER_MODE?.trim();
  const decision = mode === 'nonblocking' ? 'deny' : 'ask';
  return {
    decision,
    reason:
      'agy-llm-approver internal error; falling back to safe policy decision.',
  };
}

function writeHookResponse(output: PreToolUseOutput): void {
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

let responded = false;

function respondOnce(output: PreToolUseOutput): void {
  if (responded) {
    return;
  }
  responded = true;
  writeHookResponse(output);
}

process.on('uncaughtException', () => {
  respondOnce(getFallbackErrorOutput());
  process.exit(0);
});

process.on('unhandledRejection', () => {
  respondOnce(getFallbackErrorOutput());
  process.exit(0);
});

async function main(): Promise<void> {
  const raw = await readStdin();
  const parsed: unknown = JSON.parse(raw);

  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    typeof (parsed as Partial<PreToolUseInput>).toolCall?.name !== 'string'
  ) {
    respondOnce(getFallbackErrorOutput());
    process.exit(0);
  }

  const input = parsed as PreToolUseInput;
  const loaded = loadApproverConfig({
    cwd: input.cwd,
    workspacePaths: input.workspacePaths,
  });
  const dataDir = getDataDir();
  const agyPermissions = loadAgyPermissions(input.workspacePaths, input.cwd);
  const recursionActive = process.env.AGY_LLM_APPROVER_ACTIVE === '1';

  const service = new ApprovalService({
    cache: new FileSessionCache(dataDir),
    auditLog: new AuditLogger(dataDir, loaded.config.audit.filePath),
    resolvePath: resolveRealPathForTarget,
    loadTranscriptContext: readTranscriptContext,
  });

  const { output } = await service.evaluate({
    input,
    config: loaded.config,
    recursionActive,
    agyPermissions,
  });

  respondOnce(output);
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch(() => {
    respondOnce(getFallbackErrorOutput());
    process.exit(0);
  });
