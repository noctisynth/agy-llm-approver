import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgyPermissionLists } from '../domain/fast-path.js';

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function readPermissionsFromFile(filePath: string): AgyPermissionLists {
  if (!existsSync(filePath)) {
    return { allow: [], ask: [], deny: [] };
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (parsed === null || typeof parsed !== 'object') {
      return { allow: [], ask: [], deny: [] };
    }
    const permissions = (parsed as Record<string, unknown>).permissions;
    if (permissions === null || typeof permissions !== 'object') {
      return { allow: [], ask: [], deny: [] };
    }
    const permsObj = permissions as Record<string, unknown>;
    return {
      allow: readStringArray(permsObj.allow),
      ask: readStringArray(permsObj.ask),
      deny: readStringArray(permsObj.deny),
    };
  } catch {
    return { allow: [], ask: [], deny: [] };
  }
}

/**
 * Best-effort reader for AGY CLI global and workspace permission lists.
 */
export function loadAgyPermissions(
  workspacePaths?: readonly string[],
  cwd?: string,
): AgyPermissionLists {
  const globalSettings = path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'settings.json',
  );
  const globalPerms = readPermissionsFromFile(globalSettings);

  const allow = [...globalPerms.allow];
  const ask = [...globalPerms.ask];
  const deny = [...globalPerms.deny];

  const candidateRoot = workspacePaths?.[0] || cwd;
  if (candidateRoot) {
    const workspacePerms = readPermissionsFromFile(
      path.join(candidateRoot, '.agents', 'settings.json'),
    );
    allow.push(...workspacePerms.allow);
    ask.push(...workspacePerms.ask);
    deny.push(...workspacePerms.deny);
  }

  return { allow, ask, deny };
}
