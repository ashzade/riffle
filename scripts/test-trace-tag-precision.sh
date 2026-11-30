#!/usr/bin/env bash
# test-trace-tag-precision.sh — a story tag is a comment, not a YAML key
#
# scripts/lib/trace-stories.py matched `story:\s*eNNsNN` anywhere on a line. That reads ledger keys as
# Tier-1 code annotations: specs/state.yaml's `active_story: e04s03` counted as e04s03's explicit tag,
# so moving the ledger pointer forward deleted that story's only high-confidence link — which is how
# this repo's accessibility story lost its entry in the matrix while every gate stayed green. The
# pattern is now anchored at a comment marker (#, //, /* or the JSDoc `*` continuation).
#
# Assertions:
#   1. a `# story:` comment inside a task YAML is indexed as an explicit tag (the fix keeps real tags);
#   2. `story_id:` / `active_story:` keys are NOT (they were the false positives);
#   3. a YAML `story:` key inside a verification directive is NOT (key-shaped data, not an annotation);
#   4. a bare docstring opening line is NOT (the tag belongs in prose, not in the file's own summary);
#   5. the fixture emitted rows at all, so 1-4 cannot pass vacuously.
#
# Usage: bash scripts/test-trace-tag-precision.sh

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

mkdir -p "$WS/specs/epics/e99-fixture" "$WS/scripts" "$WS/tests"
cat > "$WS/specs/release-plan.yaml" <<'YAML'
epics:
  - id: e99
    title: Fixture epic
    wsjf: 1
    bcps: 1
    capsule_dir: epics/e99-fixture
YAML
printf 'current_iteration: 1\nphase: develop\nstories: {}\n' > "$WS/specs/execution-status.yaml"
cat > "$WS/specs/epics/e99-fixture/epic.yaml" <<'YAML'
stories:
  - id: e99s01
    title: One
    status: done
    description: first fixture story
  - id: e99s02
    title: Two
    status: done
    description: second fixture story
YAML
# Real tag: a comment inside the task file.
cat > "$WS/specs/epics/e99-fixture/e99s01-tasks.yaml" <<'YAML'
story_id: e99s01
# story: e99s01 — indexed as an explicit annotation
verification:
  - 'echo ok'
YAML
# Key-shaped text that must NOT become a tag.
cat > "$WS/specs/epics/e99-fixture/e99s02-tasks.yaml" <<'YAML'
story_id: e99s02
verification:
  - { story: e99s02, exit: 0 }
YAML
printf '#!/usr/bin/env bash\n# fixture\n' > "$WS/scripts/fixture.sh"
printf '"""story: e99s01 — module summary, not an annotation"""\n' > "$WS/tests/fixture_docstring.py"
printf 'active_story: e99s02\n' > "$WS/specs/state.yaml"

if ! "$PYTHON" "$REPO_ROOT/scripts/lib/trace-stories.py" "$WS" "$MATRIX" "$WS/trace.md" "$WS/wiki" 0 dry >"$WS/run.log" 2>&1; then
  fail "trace engine exited non-zero on the fixture: $(tail -3 "$WS/run.log" | tr '\n' ' ')"
  echo; echo -e "${RED}FAIL${NC} trace tag precision"; exit 1
fi

probe() { # $1 = story id, $2 = file that must be an explicit link, $3 = "present"|"absent"
  "$PYTHON" - "$MATRIX" "$1" "$2" "$3" <<'PY'
import json, sys
matrix = json.load(open(sys.argv[1]))
sid, want_file, mode = sys.argv[2], sys.argv[3], sys.argv[4]
story = next((s for s in matrix["stories"] if s["id"] == sid), None)
if story is None:
    print("no-story"); sys.exit(2)
explicit = [l for l in story["links"] if l["method"] == "explicit_tag" and l["file"].endswith(want_file)]
inv = [t for t in matrix.get("tag_inventory", []) if t["file"].endswith(want_file)]
hit = bool(explicit or inv)
print(("hit" if hit else "miss")); sys.exit(0 if hit == (mode == "present") else 1)
PY
}

if probe e99s01 "e99s01-tasks.yaml" present >/dev/null; then
  pass "a '# story:' comment inside a task file is indexed as an explicit tag"
else
  fail "the real tag inside e99s01-tasks.yaml was not indexed"
fi

if probe e99s02 "e99s02-tasks.yaml" absent >/dev/null; then
  pass "a 'story:' key inside a verification directive is not a tag"
else
  fail "the fixture's YAML key was indexed as an explicit tag"
fi

if probe e99s02 "state.yaml" absent >/dev/null; then
  pass "an 'active_story:' ledger key is not a tag"
else
  fail "active_story: was indexed as e99s02's explicit tag"
fi

if probe e99s01 "fixture_docstring.py" absent >/dev/null; then
  pass "a bare docstring opening line is not a tag"
else
  fail '"""story: ..." was indexed as an explicit tag'
fi

ROWS="$("$PYTHON" -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["stories"]))' "$MATRIX" 2>/dev/null)"
if [ "${ROWS:-0}" -eq 2 ]; then
  pass "the fixture resolved 2 stories — the assertions above had rows to check"
else
  fail "the fixture resolved ${ROWS:-0} stories; the harness would assert nothing"
fi

echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} trace tag precision — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} trace tag precision"
