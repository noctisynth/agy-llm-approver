import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export interface SessionCacheEntry {
  reason: string;
  reviewerId: string;
  expiresAt: number;
}

interface CacheFileShape {
  version: 1;
  entries: Record<string, SessionCacheEntry>;
}

export class FileSessionCache {
  readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'cache.json');
  }

  private loadEntries(nowMs: number): Record<string, SessionCacheEntry> {
    if (!existsSync(this.filePath)) {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (parsed === null || typeof parsed !== 'object') {
        return {};
      }
      const rawEntries = (parsed as Partial<CacheFileShape>).entries;
      if (!rawEntries || typeof rawEntries !== 'object') {
        return {};
      }
      const valid: Record<string, SessionCacheEntry> = {};
      for (const [key, entry] of Object.entries(rawEntries)) {
        if (
          entry &&
          typeof entry.reason === 'string' &&
          typeof entry.reviewerId === 'string' &&
          typeof entry.expiresAt === 'number' &&
          entry.expiresAt > nowMs
        ) {
          valid[key] = entry;
        }
      }
      return valid;
    } catch {
      return {};
    }
  }

  get(key: string, nowMs: number): SessionCacheEntry | undefined {
    const entries = this.loadEntries(nowMs);
    return entries[key];
  }

  set(
    key: string,
    entry: Omit<SessionCacheEntry, 'expiresAt'>,
    ttlMs: number,
    maxEntries: number,
    nowMs: number,
  ): void {
    if (ttlMs <= 0 || maxEntries <= 0) {
      return;
    }
    try {
      const entries = this.loadEntries(nowMs);
      entries[key] = {
        ...entry,
        expiresAt: nowMs + ttlMs,
      };

      const keys = Object.keys(entries);
      if (keys.length > maxEntries) {
        const sorted = keys.sort(
          (a, b) => (entries[a]?.expiresAt ?? 0) - (entries[b]?.expiresAt ?? 0),
        );
        const dropCount = keys.length - maxEntries;
        for (const keyToDrop of sorted.slice(0, dropCount)) {
          delete entries[keyToDrop];
        }
      }

      const dir = path.dirname(this.filePath);
      mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${nowMs}.tmp`;
      const payload: CacheFileShape = { version: 1, entries };
      writeFileSync(tmpPath, `${JSON.stringify(payload)}\n`, 'utf8');
      renameSync(tmpPath, this.filePath);
    } catch {
      // Cache persistence is best-effort and must never fail the hook.
    }
  }

  clear(): void {
    try {
      rmSync(this.filePath, { force: true });
    } catch {
      // Ignore errors when clearing missing cache.
    }
  }
}
