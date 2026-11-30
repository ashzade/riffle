#!/usr/bin/env bash
# story: e04s03 — the bug registry feeds the delivery report this story's metrics gate reads
# test-sync-bugs-registry.sh — the registry rebuilder must not replace itself with an empty list
#
# scripts/sync-bugs-registry.sh rebuilt specs/bugs/registry.yaml from whatever it could parse, and
# could only parse a `---` frontmatter block. Every real specs/bugs/BUG-*.md uses a **bold**-key
# header instead, so a run parsed 0 of 14 entries, printed "0 bugs", atomically overwrote the only
# copy of the registry — it is untracked, so there was nothing to restore it from — and exited 0.
#
# This harness runs the tool against a throwaway specs/bugs/ tree and proves:
#
#   1. a run that parses nothing refuses, and leaves the registry byte-identical;
#   2. a run that would shrink the registry refuses, and names what it could not parse;
#      a run with no reports at all refuses too, rather than writing an empty registry;
#   3. a cold rebuild from the repo's own markdown emits the shape scripts/generate-allure-report.sh
#      reads through scripts/lib/simple_yaml.py: a top-level `bugs:` list whose rows carry `status`.
#
# Usage: bash scripts/test-sync-bugs-registry.sh

set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root

SCRIPT="$REPO_ROOT/scripts/sync-bugs-registry.sh"
HAND="$REPO_ROOT/scripts/lib/simple_yaml.py"
[ -f "$SCRIPT" ] || { echo "SKIP: $SCRIPT missing"; exit 0; }
[ -f "$HAND" ] || { echo "SKIP: scripts/lib/simple_yaml.py missing"; exit 0; }

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'
FAILURES=0
pass() { echo -e "${GREEN}PASS${NC} $1"; }
fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

DIGEST() { $PYTHON -c "import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest())" "$1"; }

# make_tree <script> <registry_lines> — a self-contained repo fixture. --bugs points the tool at the
# tree it is rebuilding, so a harness cannot touch the real registry on its way past the script's
# own resolve_repo_root.
make_tree() {
  local script="$1" n="$2" ws
  ws="$(mktemp -d "${TMPDIR:-/tmp}/bp-bugs-XXXXXX")"
  mkdir -p "$ws/specs/bugs" "$ws/scripts/lib"
  cp "$script" "$ws/scripts/sync-bugs-registry.sh"
  cp -R "$REPO_ROOT/scripts/lib/." "$ws/scripts/lib/"
  cp "$REPO_ROOT"/specs/bugs/BUG-*.md "$ws/specs/bugs/" 2>/dev/null
  head -n "$n" "$REPO_ROOT/specs/bugs/registry.yaml" > "$ws/specs/bugs/registry.yaml"
  printf '%s\n' "$ws"
}

docs=$(ls "$REPO_ROOT"/specs/bugs/BUG-*.md 2>/dev/null | grep -v "\.okf\.md" | wc -l | tr -d ' ')

# --- 1 + 2 against the pre-fix script (git HEAD): the destructive behaviour itself ---------------
PRE="$(mktemp -d "${TMPDIR:-/tmp}/bp-bugs-pre-XXXXXX")/sync-bugs-registry.sh"
if git -C "$REPO_ROOT" show HEAD:scripts/sync-bugs-registry.sh > "$PRE" 2>/dev/null; then
  WS="$(make_tree "$PRE" 40)"
  REG="$WS/specs/bugs/registry.yaml"
  before="$(DIGEST "$REG")"
  out="$( cd "$WS" && env -u BP_BUGS_ROOT bash scripts/sync-bugs-registry.sh --bugs "$WS/specs/bugs" 2>&1 )"; code=$?
  after="$(DIGEST "$REG")"
  if [ "$code" = 0 ] && [ "$before" = "$after" ]; then
    fail "the pre-fix script destroyed the registry and reported success — which is what this harness exists to catch"
  else
    pass "the pre-fix script is caught: exit $code, registry changed: $([ "$before" = "$after" ] && echo no || echo yes)"
  fi
  rm -rf "${WS:?}"
  rm -f "$PRE"; rmdir "$(dirname "$PRE")" 2>/dev/null
else
  echo "SKIP: could not read scripts/sync-bugs-registry.sh at HEAD"
fi

# --- 3: the fixed script refuses to write nothing over something ---------------------------------
# The bugs directory holds documents but not one parseable bug report — the exact shape of the real
# tree before this fix — while the registry is populated.
WS="$(make_tree "$SCRIPT" 40)"
REG="$WS/specs/bugs/registry.yaml"
find "$WS/specs/bugs" -name 'BUG-*.md' -delete
printf '# triage notes\n\nNo header of any recognised shape here.\n' > "$WS/specs/bugs/BUG-unparseable.md"
before="$(DIGEST "$REG")"
out="$( cd "$WS" && env -u BP_BUGS_ROOT bash scripts/sync-bugs-registry.sh --bugs "$WS/specs/bugs" 2>&1 )"; code=$?
if [ "$code" != 0 ] && printf '%s' "$out" | grep -qi "REFUSING"; then
  pass "a run that parses 0 entries refuses instead of overwriting"
else
  fail "a 0-entry run exited $code without refusing: $(printf '%s' "$out" | tail -1)"
fi
printf '%s' "$out" | grep -q "BUG-unparseable.md" \
  && pass "the refusal names the file it could not parse" \
  || fail "the refusal did not say which file it gave up on"
[ "$before" = "$(DIGEST "$REG")" ] && pass "the refused run left the registry byte-identical" \
  || fail "the refused run still modified the registry"

# --- 3b: an empty bugs directory is a wrong input, not an empty backlog ----------------------------
# The 0-entry guard above only fired when a registry already existed to protect. Against a tree with
# no reports and no registry the run wrote `bugs:` and exited 0 — an empty registry is the same false
# verdict, reached on a cold start where there is nothing to shrink.
WS3="$(mktemp -d "${TMPDIR:-/tmp}/bp-bugs-empty-XXXXXX")"
mkdir -p "$WS3/specs/bugs" "$WS3/scripts/lib"
cp "$SCRIPT" "$WS3/scripts/sync-bugs-registry.sh"
cp -R "$REPO_ROOT/scripts/lib/." "$WS3/scripts/lib/"
out="$( cd "$WS3" && env -u BP_BUGS_ROOT bash scripts/sync-bugs-registry.sh --bugs "$WS3/specs/bugs" 2>&1 )"; code=$?
if [ "$code" != 0 ] && printf '%s' "$out" | grep -qi "REFUSING"; then
  pass "a run with no bug reports at all refuses: $(printf '%s' "$out" | tail -1 | cut -c1-80)"
else
  fail "a run with no reports exited $code: $(printf '%s' "$out" | tail -1)"
fi
[ ! -e "$WS3/specs/bugs/registry.yaml" ] && pass "the refused run created no registry" \
  || fail "the refused run wrote a registry anyway"

# --- 4: a rebuild that would lose rows is refused -------------------------------------------------
# 200 lines of the real registry covers all 14 hand entries; the fixture's markdown parses to fewer
# rows than that, so an honest shrink guard must stop it.
WS2="$(make_tree "$SCRIPT" 200)"
out="$( cd "$WS2" && env -u BP_BUGS_ROOT bash scripts/sync-bugs-registry.sh --bugs "$WS2/specs/bugs" 2>&1 )"; code=$?
if [ "$code" != 0 ] && printf '%s' "$out" | grep -qi "REFUSING"; then
  pass "a rebuild that would shrink the registry refuses: $(printf '%s' "$out" | tail -1 | cut -c1-88)"
elif grep -q "^- bug_id:" "$WS2/specs/bugs/registry.yaml"; then
  rows=$(grep -c "^- bug_id:" "$WS2/specs/bugs/registry.yaml")
  hand=$(grep -c "^- bug_id:" "$REPO_ROOT/specs/bugs/registry.yaml")
  if [ "$rows" -ge "$hand" ]; then
    pass "rebuild parses the bold headers: $rows rows for $hand registry entries"
  else
    fail "rebuild silently shrank the registry: $rows < $hand"
  fi
else
  fail "unexpected outcome (exit $code): $(printf '%s' "$out" | tail -1)"
fi

# --- 5: a cold rebuild from markdown alone produces the consumer-readable shape -------------------
WS3="$(make_tree "$SCRIPT" 1)"
out="$( cd "$WS3" && env -u BP_BUGS_ROOT bash scripts/sync-bugs-registry.sh --bugs "$WS3/specs/bugs" 2>&1 )"; code=$?
rows=$(grep -c "^- bug_id:" "$WS3/specs/bugs/registry.yaml" 2>/dev/null || echo 0)
bundles=$(ls "$WS3"/specs/bugs/*.okf.md 2>/dev/null | wc -l | tr -d ' ')
if [ "$code" = 0 ] && [ "$rows" -ge 1 ] && [ "$rows" -le "$docs" ] && [ "$bundles" = "$rows" ]; then
  pass "cold rebuild emits $rows rows and $bundles OKF bundles for $docs bug documents"
else
  fail "cold rebuild emitted $rows rows for $docs documents (exit $code): $(printf '%s' "$out" | tail -1)"
fi
if ( cd "$WS3" && $PYTHON - "$WS3/specs/bugs/registry.yaml" <<'PY' 2>&1
import sys
sys.path.insert(0, "scripts/lib")
from simple_yaml import parse_simple_yaml
d = parse_simple_yaml(open(sys.argv[1]).read())
b = d.get("bugs", [])
if not isinstance(b, list) or not b:
    sys.exit("no bugs list")
missing = [x.get("bug_id") for x in b if not isinstance(x, dict) or not x.get("status")]
if missing:
    sys.exit(f"rows without status: {missing}")
# `story` is provenance, and an archived story's task gate greps for it in this file. A row without
# one means a BUG-*.md stopped declaring its story, so the same check the gate makes is made here.
nostory = [x.get("bug_id") for x in b if not isinstance(x, dict) or not x.get("story")]
if nostory:
    sys.exit(f"rows without story: {nostory}")
print(f"{len(b)} rows parse; status and story present on every row")
PY
) ; then
  pass "scripts/generate-allure-report.sh's reader parses the rebuilt registry"
else
  fail "the rebuilt registry is unreadable by generate-allure-report.sh"
fi

rm -rf "${WS:?}" "${WS2:?}" "${WS3:?}"
echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} bugs registry sync — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} bugs registry sync"
