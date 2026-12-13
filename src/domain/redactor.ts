const SECRET_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  replace: string | ((match: string, ...groups: string[]) => string);
}> = [
  {
    pattern: /\b(Bearer)\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replace: '$1 [REDACTED]',
  },
  {
    pattern: /\b(Authorization)\s*:\s*[^\r\n]+/gi,
    replace: '$1: [REDACTED]',
  },
  {
    pattern: /\bsk-(?:ant|proj|svcacct)?-[A-Za-z0-9\-_]{12,}/g,
    replace: '[REDACTED_KEY]',
  },
  {
    pattern: /\bAIza[0-9A-Za-z\-_]{20,}/g,
    replace: '[REDACTED_KEY]',
  },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
    replace: '[REDACTED_TOKEN]',
  },
  {
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}/g,
    replace: '[REDACTED_TOKEN]',
  },
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replace: '[REDACTED_AWS_KEY]',
  },
  {
    pattern:
      /"([A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd|authorization))"\s*:\s*"(?:[^"\\\r\n]|\\.)*"/gi,
    replace: '"$1": "[REDACTED]"',
  },
  {
    pattern:
      /'([A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd|authorization))'\s*:\s*'(?:[^'\\\r\n]|\\.)*'/gi,
    replace: "'$1': '[REDACTED]'",
  },
  {
    pattern:
      /\b([A-Za-z0-9_]*(?:api[_-]?key|token|secret|password|passwd|auth))\s*([:=])\s*"(?:[^"\\\r\n]|\\.)*"/gi,
    replace: '$1$2"[REDACTED]"',
  },
  {
    pattern:
      /\b([A-Za-z0-9_]*(?:api[_-]?key|token|secret|password|passwd|auth))\s*([:=])\s*'(?:[^'\\\r\n]|\\.)*'/gi,
    replace: "$1$2'[REDACTED]'",
  },
  {
    pattern:
      /\b([A-Za-z0-9_]*(?:api[_-]?key|token|secret|password|passwd|auth))\s*([:=])\s*([^\s'"&;]+)/gi,
    replace: '$1$2[REDACTED]',
  },
];

/**
 * Redacts common API keys, bearer tokens, and secret assignments from text.
 */
export function redactText(text: string): string {
  let result = text;
  for (const rule of SECRET_PATTERNS) {
    result =
      typeof rule.replace === 'string'
        ? result.replace(rule.pattern, rule.replace)
        : result.replace(rule.pattern, rule.replace);
  }
  return result;
}

/**
 * Recursively redacts strings inside an arbitrary JSON-like value.
 */
export function redactUnknown(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (
        /^(api[_-]?key|token|secret|password|passwd|authorization)$/i.test(key)
      ) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactUnknown(entry);
      }
    }
    return out;
  }
  return value;
}
