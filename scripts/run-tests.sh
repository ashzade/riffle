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
# Usage: run-tests.sh [extra node --test flags]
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

# One merged trap: a second `trap` assignment would REPLACE this one and leak $OUT.
trap 'rm -f "$OUT"; [ -n "$RUN_TMP" ] && rm -rf "$RUN_TMP"' EXIT

# Captured to a file, then replayed. Process substitution (`> >(tee …)`) was the first attempt and it
# races: the guard can read the file before tee has flushed, which turns a green suite into a
# "no tally line" failure. The whole point of this script is to stop inventing flaky controls.
DATA_DIR="$DATA_DIR" LOG_DIR="$LOG_DIR" node --import tsx --test "$@" tests/*.test.ts > "$OUT" 2>&1
code=$?
cat "$OUT"

node scripts/lib/tally-guard.mjs < "$OUT"
guard=$?

if [ "$code" -ne 0 ]; then
  exit "$code"
fi
exit "$guard"
