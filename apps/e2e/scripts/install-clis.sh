#!/bin/sh
# Installs Claude Code and Codex in the versions the runner image uses (ARG CLAUDE_CODE_VERSION / CODEX_VERSION in
# images/runner/Dockerfile) into apps/e2e/.clis. The tests put .clis/node_modules/.bin first in the agents' PATH, so the
# end-to-end tests run the same CLIs as the runner.
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
dockerfile="$here/../../images/runner/Dockerfile"
claude="$(sed -n 's/^ARG CLAUDE_CODE_VERSION=//p' "$dockerfile")"
codex="$(sed -n 's/^ARG CODEX_VERSION=//p' "$dockerfile")"
[ -n "$claude" ] && [ -n "$codex" ] || { echo "CLI versions not found in $dockerfile" >&2; exit 1; }
mkdir -p "$here/.clis"
cd "$here/.clis"
[ -f package.json ] || echo '{"private":true}' > package.json
npm install --no-audit --no-fund --loglevel=error "@anthropic-ai/claude-code@$claude" "@openai/codex@$codex"
./node_modules/.bin/claude --version
./node_modules/.bin/codex --version
