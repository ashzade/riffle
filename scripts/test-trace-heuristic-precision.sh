#!/usr/bin/env bash
# test-trace-heuristic-precision.sh — Tier 2 links code, not prose, and not substring coincidences
#
# scripts/lib/trace-stories.py's file heuristic asked whether two words from a story title appeared
# anywhere inside a filename stem. Story titles are sentences, so the "words" included `and`, `the`
# and `red`, and substring matching lit up `l[and]ing` and `reti[red]`. The scan also ran over specs/
# and docs/, so a story's Tier-2 "implementation" was largely its own epic capsule and unrelated bug
# records. Observed on the real repo: 62 Tier-2 links, of which e05s01 alone contributed 15, naming
# RetiredLandingCard.tsx and eight bug records for a story about an accessibility gate. See
# BUG-2026-12-01T18-00-00Z.
#
# The bar of two was not merely imprecise, it was load-bearing: the strict gate tests
# `len(links) == 0` across all three tiers, so prose noise could satisfy the P0 coverage rule for a
# story with no tagged code at all.
#
# Assertions (each direction is required — a heuristic that links nothing passes a noise-only test):
#   1. a code file sharing two meaningful title tokens IS linked (the tier still does its job);
#   2. a code file whose name only *contains* title words as substrings is NOT linked;
#   3. a bug record under specs/ is NOT linked, whatever its filename says;
#   4. the fixture emitted at least one Tier-2 link, so 2 and 3 cannot pass by the tier being dead.
#
# Usage: bash scripts/test-trace-heuristic-precision.sh

set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'
FAILURES=0
pass() { echo -e "${GREEN}PASS${NC} $1"; }
fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

WS="$(mktemp -d)"
MATRIX="$WS/matrix.json"

mkdir -p "$WS/specs/epics/e99-fixture" "$WS/specs/bugs" "$WS/src/components" "$WS/tests"
cat > "$WS/specs/release-plan.yaml" <<'YAML'
epics:
  - id: e99
    title: Fixture epic
    wsjf: 1
    bcps: 1
    capsule_dir: epics/e99-fixture
YAML
printf 'current_iteration: 1\nphase: develop\nstories: {}\n' > "$WS/specs/execution-status.yaml"
# The title is the one that produced the observed false positives, kept verbatim so this test
# reproduces the real defect rather than a caricature of it.
cat > "$WS/specs/epics/e99-fixture/epic.yaml" <<'YAML'
stories:
  - id: e99s01
    title: The accessibility gate measures the rendered feed and can be proven red
    status: done
    description: fixture story
YAML
printf 'story_id: e99s01\nverification:\n  - %s\n' "'echo ok'" > "$WS/specs/epics/e99-fixture/e99s01-tasks.yaml"

# 1. Should link: shares the whole tokens `feed` and `gate`.
printf 'import testing\nconst gate = 1\n' > "$WS/tests/feedAuditGate.test.ts"
# 2. Should NOT link: `and` inside `landing`, `red` inside `retired`. No whole-token overlap.
printf 'export default function RetiredLandingCard() { return null }\n' > "$WS/src/components/RetiredLandingCard.tsx"
# 3. Should NOT link: prose about work is not implementation, despite naming the story's subject.
printf '# bug\n\nThe accessibility gate for the rendered feed never turns red.\n' \
  > "$WS/specs/bugs/BUG-fixture__accessibility-gate-never-turns-red.md"

if ! "$PYTHON" "$REPO_ROOT/scripts/lib/trace-stories.py" "$WS" "$MATRIX" "$WS/trace.md" "$WS/wiki" 0 dry >"$WS/run.log" 2>&1; then
  fail "trace engine exited non-zero on the fixture: $(tail -3 "$WS/run.log" | tr '\n' ' ')"
  echo; echo -e "${RED}FAIL${NC} trace heuristic precision"; rm -rf "$WS"; exit 1
fi

probe() { # $1 = story id, $2 = file suffix, $3 = "present"|"absent"
  "$PYTHON" - "$MATRIX" "$1" "$2" "$3" <<'PY'
import json, sys
matrix = json.load(open(sys.argv[1]))
sid, want, mode = sys.argv[2], sys.argv[3], sys.argv[4]
story = next((s for s in matrix["stories"] if s["id"] == sid), None)
if story is None:
    print("no-story"); sys.exit(2)
hits = [l for l in story["links"] if l["method"] == "file_heuristic" and l["file"].endswith(want)]
print("hit" if hits else "miss")
sys.exit(0 if bool(hits) == (mode == "present") else 1)
PY
}

if probe e99s01 "feedAuditGate.test.ts" present >/dev/null; then
  pass "a code file sharing two whole title tokens is linked"
else
  fail "tests/feedAuditGate.test.ts was not linked — Tier 2 may be dead, not precise"
fi

if probe e99s01 "RetiredLandingCard.tsx" absent >/dev/null; then
  pass "substring coincidences (and-in-landing, red-in-retired) are not links"
else
  fail "RetiredLandingCard.tsx was linked again — substring matching is back"
fi

if probe e99s01 "BUG-fixture__accessibility-gate-never-turns-red.md" absent >/dev/null; then
  pass "a bug record under specs/ is not counted as implementation"
else
  fail "a specs/ bug record was linked as implementation"
fi

TOTAL="$("$PYTHON" - "$MATRIX" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
print(sum(1 for s in m["stories"] for l in s["links"] if l["method"] == "file_heuristic"))
PY
)"
if [ "${TOTAL:-0}" -ge 1 ]; then
  pass "the fixture produced $TOTAL Tier-2 link(s), so the negative assertions can fail"
else
  fail "the fixture produced no Tier-2 links at all — the negatives above are vacuous"
fi

rm -rf "$WS"
if [ "$FAILURES" -gt 0 ]; then
  echo; echo -e "${RED}FAIL${NC} trace heuristic precision ($FAILURES failure(s))"; exit 1
fi
echo; echo -e "${GREEN}PASS${NC} trace heuristic precision"
