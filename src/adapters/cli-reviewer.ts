import { spawn } from 'node:child_process';
import type { CliReviewerTarget } from '../contracts/config.js';

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('CLI reviewer did not output valid JSON');
  }
}

/**
 * Executes an external CLI reviewer command with anti-recursion env injection.
 */
export async function invokeCliReviewer(
  target: CliReviewerTarget,
  promptText: string,
  signal: AbortSignal,
): Promise<unknown> {
  const [bin, ...args] = target.command;
  if (!bin) {
    throw new Error('CLI reviewer command array is empty');
  }

  return await new Promise<unknown>((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...(target.env ?? {}),
        AGY_LLM_APPROVER_ACTIVE: '1',
      },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finishError = (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(err);
    };

    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore kill error if process already exited.
      }
      finishError(new Error('CLI reviewer aborted or timed out'));
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      finishError(err);
    });
    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener('abort', onAbort);
      if (code !== 0) {
        reject(
          new Error(
            `CLI reviewer exited with code ${code ?? 'unknown'}: ${stderr.slice(0, 300)}`,
          ),
        );
        return;
      }
      try {
        resolve(extractJsonObject(stdout));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    child.stdin.write(promptText);
    child.stdin.end();
  });
}
