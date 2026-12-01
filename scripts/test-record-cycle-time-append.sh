#!/usr/bin/env bash
# story: e04s03 — the ledger this story's verify directive writes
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
# Snapshot the tracked companion before any `append` can reach it. Assertion 6c must judge whether
# THIS SCRIPT dirtied specs/execution-status.yaml, which is a question about bytes the run wrote —
# not about whether the working tree was already dirty when it started. Reading `git status` instead
# made the gate fail for any edit a developer had in flight: slice-tasks on e05 legitimately updates
# that file, and the harness blamed its own append for the developer's change.
TRACKED_EXEC="$REPO_ROOT/specs/execution-status.yaml"
TRACKED_EXEC_BEFORE="$(cksum < "$TRACKED_EXEC" 2>/dev/null || echo missing)"
PARSER="$WS/parse.py"
cat > "$PARSER" <<'PYEOF'
import sys, yaml
doc = yaml.safe_load(open(sys.argv[1]))
assert isinstance(doc, dict), "the ledger is not one mapping document"
assert isinstance(doc.get("stories"), list), \
    "stories: must be a sequence — both readers iterate it, a map hands them bare key strings"
rec = [r for r in doc["stories"] if isinstance(r, dict) and r.get("id") == sys.argv[2]]
assert len(rec) == 1, "expected exactly one record for %s, found %d" % (sys.argv[2], len(rec))
rec = rec[0]
assert rec["source"] == "measured", rec.get("source")
# build-receipts.sh indexes e["bcps"]/e["cycle_minutes"]/e["end"]/e["source"] off the record itself;
# a ledger that only carries nested effort/dora blocks makes both readers sum nothing.
assert isinstance(rec["bcps"], int), type(rec["bcps"])
assert isinstance(rec["cycle_minutes"], float), type(rec["cycle_minutes"])
assert rec["end"], "no end timestamp for the readers"
assert isinstance(rec["effort"]["effort_hours"], float), rec["effort"]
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

# 2b — both readers of the ledger can parse it: PyYAML, and the fallback parser that stands in for
# it when PyYAML is absent. The fallback used to crash outright on a sequence of records, and where
# it did not crash it returned numeric fields as strings because it does not strip inline comments.
READERS="$WS/readers.py"
cat > "$READERS" <<'PYEOF'
import sys, os
sys.path.insert(0, os.path.join(sys.argv[3], "scripts", "lib"))
import simple_yaml

story = sys.argv[2]
fb = simple_yaml.parse_simple_yaml(open(sys.argv[1]).read())
recs = [r for r in (fb.get("stories") or []) if isinstance(r, dict) and r.get("id") == story]
assert len(recs) == 1, "fallback parser: %d records for %s" % (len(recs), story)
rec = recs[0]
assert isinstance(rec["bcps"], int), "fallback read bcps as %r" % (rec["bcps"],)
assert isinstance(rec["cycle_minutes"], float), "fallback read cycle_minutes as %r" % (rec["cycle_minutes"],)
try:
    import yaml
except ImportError:
    yaml = None
if yaml is not None:
    doc = yaml.safe_load(open(sys.argv[1]))
    assert [r["id"] for r in doc["stories"]] == [r["id"] for r in (fb.get("stories") or [])], \
        "PyYAML and the fallback parser disagree about the records"
PYEOF
if "$PYTHON" "$READERS" "$GOOD" "$STORY" "$REPO_ROOT" >/dev/null 2>&1; then
  pass "both ledger readers (PyYAML and the no-PyYAML fallback) parse the record"
else
  fail "a ledger reader cannot use the record: $("$PYTHON" "$READERS" "$GOOD" "$STORY" "$REPO_ROOT" 2>&1 | tail -1)"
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

# 6 — where the companion execution-status.yaml is written. Assertions 1–5 above pass --file a
#     scratch path; `append` used to resolve the companion from the repo root regardless, so the
#     harness itself rewrote the tracked execution-status.yaml on every gate run — a test that dirties
#     the tree it is testing. The companion must follow --file, or --exec-file when given.
printf 'stories: {}\n' > "$WS/exec-explicit.yaml"
# 6a — a ledger under …/specs/metrics/ resolves its companion to the sibling specs/execution-status.yaml.
PROD_DIR="$WS/prod/specs/metrics"
mkdir -p "$PROD_DIR"
printf 'stories:\n  %s:\n    effort_hours: null\n' "$STORY" > "$WS/prod/specs/execution-status.yaml"
if bash "$SCRIPT" append --story "$STORY" --bcps 1 --file "$PROD_DIR/cycle-times.yaml" \
     >/dev/null 2>&1 && grep -q "effort_hours: [0-9]" "$WS/prod/specs/execution-status.yaml"; then
  pass "append updates the execution-status sibling of a specs/metrics ledger"
else
  fail "append did not resolve execution-status.yaml from the ledger under specs/metrics"
fi
# 6b — any other ledger resolves next to itself, never to the repo this script happens to live in.
if bash "$SCRIPT" append --story "$STORY" --bcps 1 --file "$GOOD" \
     >/dev/null 2>&1 && grep -q "effort_hours: [0-9]" "$(dirname "$GOOD")/execution-status.yaml"; then
  pass "append writes the companion beside the ledger it was given"
else
  fail "append wrote its companion somewhere other than beside --file"
fi
if ! bash "$SCRIPT" append --story "$STORY" --bcps 1 --file "$GOOD" --exec-file "$WS/exec-explicit.yaml" \
     >/dev/null 2>&1; then
  fail "append with --exec-file refused"
elif ! grep -q "effort_hours: [0-9]" "$WS/exec-explicit.yaml"; then
  fail "--exec-file was ignored: the companion it names holds no cycle-time data"
else
  pass "append writes the companion it is explicitly told to write"
fi
TRACKED_EXEC_AFTER="$(cksum < "$TRACKED_EXEC" 2>/dev/null || echo missing)"
if [ "$TRACKED_EXEC_BEFORE" != "$TRACKED_EXEC_AFTER" ]; then
  fail "append --file rewrote the tracked specs/execution-status.yaml — the harness dirties the repo"
elif [ "$TRACKED_EXEC_AFTER" = "missing" ]; then
  fail "specs/execution-status.yaml vanished during the harness run"
else
  pass "the tracked execution-status.yaml is byte-identical after a harness run"
fi

echo
if [ "$FAILURES" -ne 0 ]; then

  echo -e "${RED}FAIL${NC} cycle-time ledger — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} cycle-time ledger"
