import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import type { TranscriptContextConfig } from '../contracts/config.js';
import type { ReviewTranscriptContext } from '../contracts/review.js';
import {
  type ParseTranscriptOptions,
  parseTranscriptTail,
} from '../domain/transcript-parser.js';

/**
 * Best-effort bounded tail reader for AGY session transcripts.
 * Only reads the last `config.maxTailBytes` bytes on the slow path so fast-path stays zero-overhead.
 */
export function readTranscriptContext(
  transcriptPath: string | undefined,
  config: TranscriptContextConfig,
  options: ParseTranscriptOptions = {},
): ReviewTranscriptContext | undefined {
  const maxBytes = Math.floor(config.maxTailBytes);
  if (
    !config.enabled ||
    maxBytes <= 0 ||
    !transcriptPath ||
    !existsSync(transcriptPath)
  ) {
    return undefined;
  }

  let fd: number | undefined;
  try {
    const stat = statSync(transcriptPath);
    if (!stat.isFile() || stat.size <= 0) {
      return undefined;
    }
    const bytesToRead = Math.min(stat.size, maxBytes);
    const startOffset = stat.size - bytesToRead;
    const probePrefixByte = startOffset > 0 ? 1 : 0;
    const buffer = Buffer.allocUnsafe(bytesToRead + probePrefixByte);

    fd = openSync(transcriptPath, 'r');
    const bytesRead = readSync(
      fd,
      buffer,
      0,
      bytesToRead + probePrefixByte,
      startOffset - probePrefixByte,
    );

    if (probePrefixByte === 1 && bytesRead > 0) {
      const startsAtLineBoundary = buffer[0] === 0x0a;
      const rawTail = buffer.subarray(1, bytesRead).toString('utf8');
      const parsed = parseTranscriptTail(
        rawTail,
        config,
        !startsAtLineBoundary,
        options,
      );
      return parsed ? { ...parsed, truncated: true } : undefined;
    }

    const rawTail = buffer.subarray(0, bytesRead).toString('utf8');
    return parseTranscriptTail(rawTail, config, false, options);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
  }
}
