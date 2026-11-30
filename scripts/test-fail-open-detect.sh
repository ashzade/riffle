#!/usr/bin/env bash
# test-fail-open-detect.sh — the verify-directive detector must not misclassify negation as prose
#
# Covers BUG-2026-11-29T23-05-00Z. `is_executable_verify` admitted a directive only when its first
# character was a letter or `[`. A leading `! ` is the shell's negation operator, so every story
# gate of the form `! grep -q <forbidden thing> …` — the standard way to assert an absence — was
# reported as "verify is prose, not a runnable command" and never executed. A directive that cannot
# run is a gate that cannot fail, which is the same class as BUG-2026-07-26-story-verify-never-executed.
#
# Each case is one assertion. Positive cases prove real prose is still caught; if both families
# passed everything, this harness would assert nothing.
#
# Usage: bash scripts/test-fail-open-detect.sh

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root
# shellcheck source=lib/fail-open-detect.sh
source "$REPO_ROOT/scripts/lib/fail-open-detect.sh"

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'
FAILURES=0
pass() { echo -e "${GREEN}PASS${NC} $1"; }
fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

want_executable() {
  if is_executable_verify "$2"; then pass "executable: $1"; else fail "executable: $1 — reported as prose"; fi
}
want_prose() {
  if is_executable_verify "$2"; then fail "prose: $1 — accepted as a command"; else pass "prose: $1"; fi
}
want_fail_open() {
  if is_fail_open_directive "$2"; then pass "fail-open: $1"; else fail "fail-open: $1 — accepted as an assertion"; fi
}

# The class the bug denied.
want_executable 'negated grep' '! grep -q "text-[10px]" src/components/'
want_executable 'negated pipeline' '! bash scripts/feed-audit.sh 2>&1 | grep -q text-occlusion'
want_executable 'negation inside a chain' 'npm test && ! grep -q TODO dist/bundle.js'
# Prose must stay prose, negated or not.
want_prose 'parenthetical docs' 'node bin/bigpowers.js setup (interactive in TTY)'
want_prose 'negated parenthetical docs' '! run the gate (interactive in TTY)'
want_prose 'negation with nothing to negate' '!'
# Documented limit, not a fix: a sentence made only of plain words is a syntactically valid
# invocation of the first word, so `bash -n` cannot separate it from a command. Prose that
# punctuates itself — parentheses, as the real e60s01 offender did — is what the detector catches.
want_executable 'bare words look like a command (limit)' 'make sure the audit passes'

# Negation must not launder a fail-open directive into an assertion.
want_fail_open 'negated swallow' '! npm test || true'

echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} fail-open detection — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} fail-open detection"
