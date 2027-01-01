#!/usr/bin/env bash
# bun run check needs pnpm because generated pnpm projects install and run check.
# Do not install pnpm automatically.
set -euo pipefail

if command -v pnpm >/dev/null 2>&1; then
  exit 0
fi

printf '%s\n' \
  'bun run check needs pnpm on PATH.' \
  'Install pnpm 10.11.0, then rerun bun run check:' \
  '  npm install -g pnpm@10.11.0' >&2
exit 1
