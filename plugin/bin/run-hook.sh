#!/usr/bin/env sh
set -u

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT="${PLUGIN_ROOT:-$(dirname -- "$SCRIPT_DIR")}"
ENTRY="$ROOT/dist/hook.js"

fail_safe() {
  if [ "${AGY_APPROVER_MODE:-}" = "nonblocking" ]; then
    printf '{"decision":"deny","reason":"%s"}\n' "$1"
  else
    printf '{"decision":"ask","reason":"%s"}\n' "$1"
  fi
  exit 0
}

if [ ! -f "$ENTRY" ]; then
  fail_safe "agy-llm-approver build artifact missing (run bun run build)"
fi

RUNTIME=""
if command -v bun >/dev/null 2>&1; then
  RUNTIME=$(command -v bun)
elif [ -x "/opt/homebrew/bin/bun" ]; then
  RUNTIME="/opt/homebrew/bin/bun"
elif [ -x "$HOME/.bun/bin/bun" ]; then
  RUNTIME="$HOME/.bun/bin/bun"
elif command -v node >/dev/null 2>&1; then
  RUNTIME=$(command -v node)
elif [ -x "/opt/homebrew/bin/node" ]; then
  RUNTIME="/opt/homebrew/bin/node"
elif [ -x "/usr/local/bin/node" ]; then
  RUNTIME="/usr/local/bin/node"
fi

if [ -z "$RUNTIME" ]; then
  fail_safe "agy-llm-approver runtime (bun or node) not found"
fi

exec "$RUNTIME" "$ENTRY"
