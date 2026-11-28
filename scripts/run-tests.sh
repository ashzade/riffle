#!/usr/bin/env bash
# run-tests.sh — run the suite, then hold the reporter's tally to account.
#
# `node --test` exits 0 when a test is cancelled by its parent. A full run on 2026-11-28 lost four
# browser-contract tests that way and printed `ℹ fail 0` on the way out, which is the same defect
# this project keeps fixing in its other gates: a control that cannot see that it did not run. The
# tally lines are the reporter's own words, so they are captured and checked instead of eyeballed.
#
# Usage: run-tests.sh [extra node --test flags]
set -uo pipefail
cd "$(dirname "$0")/.."

OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT

# Captured to a file, then replayed. Process substitution (`> >(tee …)`) was the first attempt and it
# races: the guard can read the file before tee has flushed, which turns a green suite into a
# "no tally line" failure. The whole point of this script is to stop inventing flaky controls.
DATA_DIR="${DATA_DIR:-/tmp/riffle-test-data}" LOG_DIR="${LOG_DIR:-/tmp/riffle-test-logs}" \
  node --import tsx --test "$@" tests/*.test.ts > "$OUT" 2>&1
code=$?
cat "$OUT"

node scripts/lib/tally-guard.mjs < "$OUT"
guard=$?

if [ "$code" -ne 0 ]; then
  exit "$code"
fi
exit "$guard"
