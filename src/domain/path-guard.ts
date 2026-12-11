import path from 'node:path';

/**
 * Checks whether a resolved target path stays inside at least one resolved root.
 * Both inputs should already be normalized/resolved (including symlink resolution).
 */
export function isPathWithinRoots(
  resolvedTargetPath: string,
  resolvedRoots: readonly string[],
): boolean {
  if (!resolvedTargetPath || resolvedRoots.length === 0) {
    return false;
  }

  const target = path.normalize(resolvedTargetPath);
  for (const rawRoot of resolvedRoots) {
    if (!rawRoot) {
      continue;
    }
    const root = path.normalize(rawRoot);
    if (target === root) {
      return true;
    }
    const rel = path.relative(root, target);
    if (rel === '') {
      return true;
    }
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return true;
    }
  }
  return false;
}
