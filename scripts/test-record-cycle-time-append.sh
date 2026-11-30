#!/usr/bin/env bash
# test-record-cycle-time-append.sh — a metrics append that wrote nothing still said "written"
#
# scripts/record-cycle-time.sh append emits its OKF bundle with `{ printf …; } >> "$file"`. A failing
# redirect inside a *block* is not caught by `set -e`, so on a tree where specs/metrics/ does not
# exist — every tree, until this branch — append printed "OKF bundle written for <story>" and created
# nothing. The same script's `report` reads git, not the ledger, so `report | grep -q <story>` passes
# on commit-trailer evidence alone: the story-verify directive e04s03 declares could go green while
# the per-story record it exists to produce was never written. That is a success line that cannot be
# false. The script resolves ROOT from `git rev-parse --show-toplevel`, so these assertions run
# against the repository HEAD (the only tree it can attribute) and point `--file` at a scratch path:
# what is under test is where and whether the ledger write lands, not the git-hours partition.
#
# Assertions:
#   1. append whose target directory is missing fails loudly instead of claiming success;
#   2. a successful append writes a bundle that parses as YAML and names the story;
#   3. a story with no attributed commit is refused rather than recorded as zero effort;
#   4. the ledger's directory is created when absent (the fresh-clone case).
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

# 1 + 4 — a missing parent directory must not end in a success line.
MISSING="$WS/nope/deeper/cycle-times.yaml"
OUT="$(bash "$SCRIPT" append --story "$STORY" --bcps 1 --file "$MISSING" 2>&1)"
RC=$?
if [ "$RC" -ne 0 ] && ! printf '%s' "$OUT" | grep -q "OKF bundle written"; then
  fail "append into a missing directory should succeed by creating it (exit $RC): $(printf '%s' "$OUT" | tail -1)"
elif [ -s "$MISSING" ]; then
  pass "append creates the missing ledger directory and writes into it"
else
  fail "append claimed success without writing a ledger file"
fi

# 2 — the bundle it writes parses and names the story.
GOOD="$WS/metrics/cycle-times.yaml"
PARSER="$WS/parse-frontmatter.py"
cat > "$PARSER" <<'PYEOF'
import sys, yaml
text = open(sys.argv[1]).read()
parts = [p for p in text.split("---") if p.strip().startswith("okf_kind")]
assert parts, "no frontmatter document"
doc = yaml.safe_load(parts[0])
assert doc.get("okf_kind") == "story-metrics", doc.get("okf_kind")
assert doc.get("source") == "measured", doc.get("source")
PYEOF
if bash "$SCRIPT" append --story "$STORY" --bcps 2 --file "$GOOD" >/dev/null 2>&1 && [ -s "$GOOD" ]; then
  if "$PYTHON" "$PARSER" "$GOOD" >/dev/null 2>&1; then
    pass "the bundle it writes parses as YAML frontmatter"
  else
    fail "the bundle it writes does not parse: $(head -3 "$GOOD" | tr '\n' ' ')"
  fi
  if grep -q "^id: $STORY$" "$GOOD"; then
    pass "the bundle names the story it was asked to record"
  else
    fail "the bundle does not carry id: $STORY"
  fi
  LO_HI="$(grep -m1 '^commit_range:' "$GOOD" | sed 's/.*: "//; s/"$//')"
  if [ "${LO_HI%%..*}" != "${LO_HI##*..}" ]; then
    pass "commit_range spans a range (lo..hi): $LO_HI"
  else
    fail "commit_range collapsed to a single commit: '${LO_HI:-<absent>}' — the range head is being dropped"
  fi
else
  fail "append into an existing directory did not produce a file"
fi

# 3 — an unattributable story is refused, not recorded as zero effort.
if bash "$SCRIPT" append --story e99s77 --bcps 1 --file "$GOOD" >/dev/null 2>&1; then
  fail "append recorded a story that has no attributed commit"
else
  pass "append refuses a story with no attributed commit"
fi

# 5 — the failure must be visible in the exit code of a pipeline, as story-verify runs it.
if bash -c 'bash "'"$SCRIPT"'" append --story e99s77 --bcps 1 --file "'"$GOOD"'" 2>/dev/null | grep -q "OKF bundle written"'; then
  fail "append's success line survives a pipeline for a story with no commits"
else
  pass "append produces no success line for a story with no commits"
fi

echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} cycle-time append — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} cycle-time append"
