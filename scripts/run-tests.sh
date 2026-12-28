#!/usr/bin/env bash
# run-tests.sh — run the suite, then hold the reporter's tally to account.
#
# `node --test` exits 0 when a test is cancelled by its parent. A full run on 2026-11-28 lost four
# browser-contract tests that way and printed `ℹ fail 0` on the way out, which is the same defect
# this project keeps fixing in its other gates: a control that cannot see that it did not run. The
# tally lines are the reporter's own words, so they are captured and checked instead of eyeballed.
#
# Same-day repeat runs used to share /tmp/riffle-test-data, so a persisted Pixabay budget counter
# (DATA_DIR/pixabayQuota.json, ceiling 80/day) poisoned every later run the same day — see
# specs/bugs/BUG-2026-12-17T20-25-19Z__test-runs-share-a-state-dir-so-same-day-repeats-fail.md.
# Default DATA_DIR/LOG_DIR to a fresh mktemp dir per run; explicit overrides are still respected
# and never deleted. Only script-created dirs are removed on exit.
#
# A positional file argument scopes the run to exactly those files; with none, the whole
# `tests/*.test.ts` glob runs. An explicit --test-timeout wins; otherwise a 300s ceiling is
# injected so one hanging test cancels instead of holding the suite (and its tally guard)
# for the runner's mercy. 300s clears the slowest legitimate browser gate measured on main
# (an a11yGate viewport run at ~85s) while still bounding a dead run.
#
# Usage: run-tests.sh [extra node --test flags] [tests/<file>.test.ts ...]
set -uo pipefail
cd "$(dirname "$0")/.."

OUT="$(mktemp)"

# bash 3.2: one scalar sentinel, no arrays ("${arr[@]}" of an empty array trips set -u).
RUN_TMP=""
if [ -z "${DATA_DIR:-}" ] || [ -z "${LOG_DIR:-}" ]; then
  RUN_TMP="$(mktemp -d)"
  if [ -z "${DATA_DIR:-}" ]; then DATA_DIR="$RUN_TMP/data"; mkdir -p "$DATA_DIR"; fi
  if [ -z "${LOG_DIR:-}" ]; then LOG_DIR="$RUN_TMP/logs"; mkdir -p "$LOG_DIR"; fi
fi

# Never seed the isolated DATA_DIR from REPO_ROOT/data: a stale local snapshot
# (contentPool.json) leaks production state into tests and flips results
# depending on which checkout runs the suite.
RIFFLE_NO_SEED=1
export RIFFLE_NO_SEED

# One merged trap: a second `trap` assignment would REPLACE this one and leak $OUT.
trap 'rm -f "$OUT"; [ -n "$RUN_TMP" ] && rm -rf "$RUN_TMP"' EXIT

# Split flags from positional file arguments. A positional that is not an existing file is
# left for node --test to reject, rather than silently widening the run back to the glob.
FLAGS=""
FILES=""
HAS_TIMEOUT=0
for arg in "$@"; do
  case "$arg" in
    --test-timeout|--test-timeout=*) HAS_TIMEOUT=1; FLAGS="$FLAGS $arg" ;;
    -* ) FLAGS="$FLAGS $arg" ;;
    *.test.ts) FILES="$FILES $arg" ;;
    *) FLAGS="$FLAGS $arg" ;;
  esac
done
if [ "$HAS_TIMEOUT" -eq 0 ]; then
  FLAGS="--test-timeout=300000 $FLAGS"
fi
# mock.module (tests/shareDom.test.ts) needs this flag in Node 26; it only
# widens what tests may stub, never what the suite must pass.
FLAGS="--experimental-test-module-mocks $FLAGS"
if [ -z "$FILES" ]; then
  FILES="tests/*.test.ts"
fi

# Stream live through a real pipeline, then replay from the captured file for the guard. The
# shell waits for tee to reach EOF before the guard runs, so the file is fully flushed — unlike
# process substitution (`> >(tee …)`), whose race the previous capture-then-cat version avoided
# by not streaming at all. $code comes from PIPESTATUS[0] (the test process), not tee.
# shellcheck disable=SC2086
DATA_DIR="$DATA_DIR" LOG_DIR="$LOG_DIR" node --import tsx --test $FLAGS $FILES 2>&1 | tee "$OUT"
code=${PIPESTATUS[0]}

node scripts/lib/tally-guard.mjs < "$OUT"
guard=$?

if [ "$code" -ne 0 ]; then
  exit "$code"
fi
exit "$guard"
