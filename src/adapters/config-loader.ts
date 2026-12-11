import { existsSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type ApproverConfig,
  DEFAULT_CONFIG,
  type PostureMode,
  type ReviewerErrorAction,
} from '../contracts/config.js';

export interface LoadedConfigResult {
  config: ApproverConfig;
  globalConfigPath: string;
  projectConfigPath?: string;
  loadedFiles: string[];
}

export function getDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const pluginData = env.PLUGIN_DATA?.trim();
  if (pluginData) {
    return pluginData;
  }
  return path.join(os.homedir(), '.gemini', 'config', 'agy-llm-approver');
}

export function getGlobalConfigPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = env.AGY_APPROVER_CONFIG?.trim();
  if (explicit) {
    return explicit;
  }
  const standardPath = path.join(
    os.homedir(),
    '.gemini',
    'config',
    'agy-llm-approver',
    'config.json',
  );
  if (existsSync(standardPath)) {
    return standardPath;
  }
  const pluginData = env.PLUGIN_DATA?.trim();
  if (pluginData) {
    const pluginDataConfig = path.join(pluginData, 'config.json');
    if (existsSync(pluginDataConfig)) {
      return pluginDataConfig;
    }
  }
  return standardPath;
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) {
    return undefined;
  }
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore invalid JSON config files; hook remains safe.
  }
  return undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) {
      continue;
    }
    const prev = out[key];
    if (isPlainObject(prev) && isPlainObject(value)) {
      out[key] = deepMerge(prev, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function interpolateEnvString(
  raw: string,
  env: NodeJS.ProcessEnv = process.env,
): { value: string; missingVars: string[] } {
  const missingVars: string[] = [];
  const value = raw.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (full, name: string) => {
      const resolved = env[name];
      if (resolved === undefined || resolved === '') {
        missingVars.push(name);
        return full;
      }
      return resolved;
    },
  );
  return { value, missingVars };
}

function isPostureMode(value: string | undefined): value is PostureMode {
  return value === 'nonblocking' || value === 'balanced' || value === 'strict';
}

function isReviewerErrorAction(
  value: string | undefined,
): value is ReviewerErrorAction {
  return value === 'deny' || value === 'ask' || value === 'force_ask';
}

function findProjectConfigPath(
  cwd?: string,
  workspacePaths?: readonly string[],
): string | undefined {
  const candidates = new Set<string>();
  if (workspacePaths?.[0]) {
    candidates.add(
      path.join(workspacePaths[0], '.agents', 'llm-approver.json'),
    );
  }
  if (cwd) {
    candidates.add(path.join(cwd, '.agents', 'llm-approver.json'));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Loads and merges DEFAULT_CONFIG <- global <- project <- environment overrides.
 */
export function loadApproverConfig(options?: {
  cwd?: string;
  workspacePaths?: readonly string[];
  env?: NodeJS.ProcessEnv;
}): LoadedConfigResult {
  const env = options?.env ?? process.env;
  const globalConfigPath = getGlobalConfigPath(env);
  const projectConfigPath = findProjectConfigPath(
    options?.cwd,
    options?.workspacePaths,
  );

  let merged: Record<string, unknown> = structuredClone(
    DEFAULT_CONFIG,
  ) as unknown as Record<string, unknown>;
  const loadedFiles: string[] = [];

  const globalObj = readJsonObject(globalConfigPath);
  if (globalObj) {
    merged = deepMerge(merged, globalObj);
    loadedFiles.push(globalConfigPath);
  }

  if (projectConfigPath) {
    const projectObj = readJsonObject(projectConfigPath);
    if (projectObj) {
      merged = deepMerge(merged, projectObj);
      loadedFiles.push(projectConfigPath);
    }
  }

  const config = merged as unknown as ApproverConfig;

  const envMode = env.AGY_APPROVER_MODE?.trim();
  if (isPostureMode(envMode)) {
    config.mode = envMode;
  }

  const envOnError = env.AGY_APPROVER_ON_ERROR?.trim();
  if (isReviewerErrorAction(envOnError)) {
    config.onReviewerError = envOnError;
  }

  return {
    config,
    globalConfigPath,
    projectConfigPath,
    loadedFiles,
  };
}

/**
 * Resolves symlinks on the nearest existing ancestor directory so non-existent
 * target files cannot escape workspace boundaries via a symlinked parent.
 */
export function resolveRealPathForTarget(
  targetPath: string,
  cwd?: string,
): string {
  const absolute = path.isAbsolute(targetPath)
    ? path.normalize(targetPath)
    : path.resolve(cwd || process.cwd(), targetPath);

  const pendingSegments: string[] = [];
  let cursor = absolute;

  while (true) {
    if (existsSync(cursor)) {
      try {
        const realBase = realpathSync(cursor);
        return pendingSegments.length === 0
          ? realBase
          : path.join(realBase, ...pendingSegments.reverse());
      } catch {
        return absolute;
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return absolute;
    }
    pendingSegments.push(path.basename(cursor));
    cursor = parent;
  }
}

export function resolveAllowedRoots(
  workspacePaths?: readonly string[],
  artifactDirectoryPath?: string,
  cwd?: string,
): string[] {
  const roots: string[] = [];
  for (const ws of workspacePaths ?? []) {
    if (ws) {
      roots.push(resolveRealPathForTarget(ws, cwd));
    }
  }
  if (artifactDirectoryPath) {
    roots.push(resolveRealPathForTarget(artifactDirectoryPath, cwd));
  }
  return roots;
}
