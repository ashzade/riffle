#!/usr/bin/env bash
# test-record-cycle-time-append.sh — the delivery ledger must exist, parse, and not lie
#
# scripts/record-cycle-time.sh append emitted its OKF bundle with `{ printf …; } >> "$file"`. A
# failing redirect inside a *block* is not caught by `set -e`, so on a tree where specs/metrics/ does
# not exist — every tree, since the directory has never been committed — append printed "OKF bundle
# written for <story>" and created nothing. The same script's `report` reads git, not the ledger, so
# `report | grep -q <story>` passes on commit-trailer evidence alone: the story-verify directive
# e04s03 declares could go green while the per-story record it exists to produce was never written.
# That is a success line that cannot be false.
#
# Two further defects the same command had, both found while writing this harness:
#   * the bundle closed its frontmatter with `---` and then concatenated a markdown body, so the
#     ledger was never one YAML document — and tests/specYamlParses.test.ts `safe_load`s every YAML
#     under specs/, so the first record was already unparseable ((src: kimmobrunfeldt/git-hours…));
#   * re-appending a story appended a second copy of its record instead of replacing it.
#
# The script resolves ROOT from `git rev-parse --show-toplevel`, so these assertions run against the
# repository HEAD (the only tree it can attribute) and point --file at scratch paths: under test is
# where and whether the ledger write lands, not the git-hours partition.
#
# Usage: bash scripts/test-record-cycle-time-append.sh

set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root
SCRIPT="$REPO_ROOT/scripts/record-cycle-time.sh"

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'
FAILURES=0
pass() { echo -e "${GREEN}PASS${NC} $1"; }
fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

# A story attributable on HEAD. The branch's own commits carry `Story: e04s03`; on a tree without
# that trailer the harness reports it rather than silently passing.
STORY="e04s03"
REPORT_OUT="$(bash "$SCRIPT" report 2>/dev/null)"
if ! printf '%s\n' "$REPORT_OUT" | grep -q "^$STORY"; then
  echo "SKIP: $SCRIPT attributes no commits to $STORY on this HEAD — run after the trailer lands"
  exit 0
fi

WS="$(mktemp -d)"
PARSER="$WS/parse.py"
cat > "$PARSER" <<'PYEOF'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
assert isinstance(doc, dict) and "stories" in doc, "no top-level stories: map"
rec = doc["stories"][sys.argv[2]]
assert rec["id"] == sys.argv[2], rec.get("id")
assert rec["source"] == "measured", rec.get("source")
assert isinstance(rec["effort"]["effort_hours"], float), rec["effort"]
lo, hi = rec["commit_range"].split("..")
assert lo and hi and lo != hi, f"commit_range collapsed to one commit: {rec['commit_range']}"
assert "%" in rec["notes"], "the notes scalar lost its % — a printf format string ate it"
PYEOF

records_in() { grep -c "^  # --- begin: " "$1" 2>/dev/null || echo 0; }

# 1 — a missing parent directory must not end in a success line (it must end in a file).
MISSING="$WS/nope/deeper/cycle-times.yaml"
OUT="$(bash "$SCRIPT" append --story "$STORY" --bcps 1 --file "$MISSING" 2>&1)"
RC=$?
if [ "$RC" -ne 0 ] && ! printf '%s' "$OUT" | grep -q "ledger record written\|OKF bundle written"; then
  fail "append into a missing directory should succeed by creating it (exit $RC): $(printf '%s' "$OUT" | tail -1)"
elif [ ! -s "$MISSING" ]; then
  fail "append claimed success without writing a ledger file"
else
  pass "append creates the missing ledger directory and writes into it"
fi

# 2 — the record it writes lives in a ledger that parses as one YAML document.
GOOD="$WS/metrics/cycle-times.yaml"
if bash "$SCRIPT" append --story "$STORY" --bcps 2 --file "$GOOD" >/dev/null 2>&1; then
  if "$PYTHON" "$PARSER" "$GOOD" "$STORY" >/dev/null 2>&1; then
    pass "the ledger parses as a single YAML document carrying the story's record"
  else
    fail "the ledger does not parse/shape-check: $("$PYTHON" "$PARSER" "$GOOD" "$STORY" 2>&1 | tail -1)"
  fi
else
  fail "append into an existing directory reported failure"
fi

# 3 — re-appending the same story replaces its record, it does not duplicate it.
bash "$SCRIPT" append --story "$STORY" --bcps 2 --file "$GOOD" >/dev/null 2>&1
if [ "$(records_in "$GOOD")" = "1" ]; then
  pass "re-appending a story replaces its record (1 record)"
else
  fail "re-appending a story duplicated it ($(records_in "$GOOD") records)"
fi

# 4 — a legacy ledger (old bundle, no sentinels) is re-derived rather than appended to.
LEGACY="$WS/legacy.yaml"
printf -- '---\nokf_kind: story-metrics\nid: %s\n---\n\n# Story metrics — %s\n\n(src: kimmobrunfeldt/git-hours, 120-min\n' "$STORY" "$STORY" > "$LEGACY"
if bash "$SCRIPT" append --story "$STORY" --bcps 1 --file "$LEGACY" >/dev/null 2>&1 \
   && "$PYTHON" "$PARSER" "$LEGACY" "$STORY" >/dev/null 2>&1; then
  pass "a legacy unparseable ledger is rebuilt into one that parses"
else
  fail "append left a legacy ledger unusable"
fi

# 5 — an unattributable story is refused, not recorded as zero effort, and its refusal
#     cannot be papered over by a success line surviving a pipeline.
if bash "$SCRIPT" append --story e99s77 --bcps 1 --file "$GOOD" >/dev/null 2>&1; then
  fail "append recorded a story that has no attributed commit"
elif bash -c "bash '$SCRIPT' append --story e99s77 --bcps 1 --file '$GOOD' 2>/dev/null | grep -q 'record written'"; then
  fail "append's success line survives a pipeline for a story with no commits"
else
  pass "append refuses a story with no attributed commit (exit code and stdout both)"
fi

echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} cycle-time ledger — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} cycle-time ledger"
