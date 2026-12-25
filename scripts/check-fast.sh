#!/usr/bin/env bash
# check:fast — Fast tier: typecheck + eslint on files changed vs the
# default branch. Deliberately does NOT run `npm test`. Screenshot /
# browser verification is a human pi-playwright step (see AGENTS.md
# Phase 5); there is no Playwright test dependency to invoke here.
set -uo pipefail
cd "$(dirname "$0")/.."
npm run typecheck || exit $?

default_branch() {
  local head
  head=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@' || true)
  if [ -n "$head" ]; then echo "$head"; return; fi
  git show-ref --verify --quiet refs/heads/main && echo main || echo master
}
DEFAULT_BRANCH=$(default_branch)
base=$(git merge-base HEAD "$DEFAULT_BRANCH" 2>/dev/null || echo "$DEFAULT_BRANCH")
changed=$(git diff --name-only --diff-filter=ACMRT "$base" -- 2>/dev/null | grep -E '\.(ts|tsx|js|jsx|mjs|cjs)$' || true)
[ -n "$changed" ] || { echo "check:fast: no JS/TS files changed vs $DEFAULT_BRANCH; typecheck only"; exit 0; }
# shellcheck disable=SC2086
npx eslint $changed
