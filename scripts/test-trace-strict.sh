#!/usr/bin/env bash
# test-trace-strict.sh — strict mode must not block unimplemented P0 stories
#
# Covers BUG-2026-07-06T205700:
#   - todo/planned/backlog P0 stories with 0 links do not fail --strict
#   - done P0 stories with 0 links still fail --strict
#
# The fixtures below deliberately keep story statuses under `stories:` (the real
# schema) and plant a decoy `development_status:` entry naming a story. The gate
# used to read `development_status:`, so every story resolved to "backlog", the
# done-dark case passed, and --strict certified nothing. The decoy makes that
# regression fail here instead of shipping.
#
# Usage: bash scripts/test-trace-strict.sh

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'

TRACE_ENGINE="$REPO_ROOT/scripts/lib/trace-stories.py"
FAILURES=0

trace_strict_pass() { echo -e "${GREEN}PASS${NC} $1"; }
trace_strict_fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

run_strict() {
  local root="$1"
  local matrix_json
  local trace_md
  local okf_dir
  matrix_json=$(mktemp)
  trace_md=$(mktemp)
  okf_dir=$(mktemp -d)
  set +e
  local output
  output=$($PYTHON "$TRACE_ENGINE" "$root" "$matrix_json" "$trace_md" "$okf_dir" 1 "" 2>&1)
  local exit_code=$?
  set -e
  rm -f "$matrix_json" "$trace_md"
  rm -rf "$okf_dir"
  printf '%s\n' "$output"
  return "$exit_code"
}

write_fixture() {
  local root="$1"
  local done_story="${2:-}"

  mkdir -p "$root/specs/epics/e99-test"
  cat >"$root/specs/release-plan.yaml" <<'EOF'
release:
  version: "1.0.0"
  codename: "Strict Test"
  status: "proposed"
epics:
  - id: e99
    title: "Strict Test Epic"
    wsjf: 5.0
    bcps: 51
    mode: capsule
    status: proposed
    capsule_dir: epics/e99-test
EOF

  {
    echo "stories:"
    for i in $(seq 1 51); do
      sid=$(printf 'e99s%02d' "$i")
      printf '  - id: %s\n    title: "Story %d"\n    bcp: 1\n' "$sid" "$i"
    done
  } >"$root/specs/epics/e99-test/epic.yaml"

  {
    echo "development_status:"
    echo "  current_iteration: 1"
    echo "  phase: build"
    echo "  audit_passed: false"
    # Decoy: phase metadata must never be read as a story status.
    echo "  e99s01: todo"
    echo "stories:"
    for i in $(seq 1 51); do
      sid=$(printf 'e99s%02d' "$i")
      if [[ -n "$done_story" && "$sid" == "$done_story" ]]; then
        echo "  $sid:"
        echo "    status: done"
      else
        echo "  $sid:"
        echo "    status: todo"
      fi
    done
  } >"$root/specs/execution-status.yaml"
}

echo "=== trace-strict: integration (real repo) ==="
set +e
bash "$REPO_ROOT/scripts/trace-stories.sh" --strict --json >/dev/null 2>&1
repo_exit=$?
set -e
if [[ $repo_exit -eq 0 ]]; then
  trace_strict_pass "trace-stories.sh --strict exits 0 on repo"
else
  trace_strict_fail "trace-stories.sh --strict exits $repo_exit on repo (expected 0)"
fi

# A gate that regenerates tracked files must leave the tree as it found it. These three artefacts
# carried a wall-clock `generated_at`, so every run of this very harness rewrote them: `git status`
# was dirty after any gate run, and no freshness check (`--check` style) could ever answer
# "current?" — the bytes move even when nothing changed. The stamp is now derived from the last
# commit that touched specs/, which is when the inputs could have changed.
echo ""
echo "=== trace-strict: regeneration is idempotent ==="
TRACE_ARTIFACTS=(specs/TRACEABILITY_LATEST.md specs/traceability-matrix.json specs/codebase-wiki/index.md)
# trace-stories.sh renders one page per archived story into this directory, so freshness has to cover the
# whole dir: the e39b96c drift moved e05s02.md as well, and a named-file list would have missed it again.
TRACE_OWNED_DIR=specs/codebase-wiki
before=$(cd "$REPO_ROOT" && git hash-object "${TRACE_ARTIFACTS[@]}")
# Freshness is measured from first principles rather than from timestamps: render the repo into scratch and
# compare the bytes. A check that only reads `git status` would pass on committed bytes compared with
# themselves the day the engine stopped writing the tracked paths, and an mtime test would ride on clock
# granularity — which is how the first version of this assertion misfired. Scratch output cannot go quietly
# missing: `diff` against an absent or empty file fails.
scratch_matrix=$(mktemp); scratch_trace=$(mktemp); scratch_wiki=$(mktemp -d)
set +e
$PYTHON "$TRACE_ENGINE" "$REPO_ROOT" "$scratch_matrix" "$scratch_trace" "$scratch_wiki" 1 "" >/dev/null 2>&1
scratch_exit=$?
set -e
if [[ $scratch_exit -ne 0 ]] || [[ ! -s "$scratch_matrix" ]]; then
  trace_strict_fail "the engine could not render the repo into scratch (exit $scratch_exit) — freshness is unmeasured"
fi
scratch_ok=1
for pair in "$scratch_matrix:specs/traceability-matrix.json" "$scratch_trace:specs/TRACEABILITY_LATEST.md" "$scratch_wiki/index.md:specs/codebase-wiki/index.md"; do
  gen=${pair%%:*}; tracked=${pair##*:}
  if ! diff -q "$gen" "$REPO_ROOT/$tracked" >/dev/null 2>&1; then
    trace_strict_fail "$tracked is not what the engine renders today — the committed artefact is stale"
    scratch_ok=0
  fi
done
if [[ $scratch_ok -eq 1 ]]; then
  trace_strict_pass "the tree holds exactly what the engine renders today (scratch render == working bytes)"
fi
set +e
bash "$REPO_ROOT/scripts/trace-stories.sh" --strict --json >/dev/null 2>&1
regen_exit=$?
set -e
if [[ $regen_exit -ne 0 ]]; then
  trace_strict_fail "the second in-tree regeneration exited $regen_exit; the idempotence check below is unmeasured"
fi
after=$(cd "$REPO_ROOT" && git hash-object "${TRACE_ARTIFACTS[@]}")
if [[ "$before" == "$after" ]]; then
  # Determinism only: a regeneration compared against itself. Whether the tree is left matching HEAD is the
  # freshness assertion below, so this message must not claim to cover it.
  trace_strict_pass "regenerating the matrix twice writes identical bytes (the stamp is content-derived)"
else
  trace_strict_fail "regenerating the matrix changed tracked bytes — the stamp is not content-derived:"
  # sed -n '1,6p', not `head -6`: an early-exit reader SIGPIPEs the producer, and under pipefail the
  # line meant to explain a failure becomes another failure. scripts/test-pipefail-pipe-race.sh (c)
  # scans the tree for exactly this shape.
  (cd "$REPO_ROOT" && diff <(git show ":${TRACE_ARTIFACTS[0]}") "${TRACE_ARTIFACTS[0]}") 2>&1 | sed -n '1,6p' || true
fi

# Idempotence is not freshness. The integration run above regenerated these files before `before` was
# captured, so before/after compares a regeneration against itself: it can catch a stamp that moves, but
# never a matrix that was already stale when it was committed. e39b96c set `e05s02: done` in
# execution-status.yaml and landed the old matrix beside it, so HEAD asserted a story state its own SoT
# contradicted; this gate printed PASS over the gap, and it surfaced only as a dirty tree when
# land-branch.sh refused to land. The working bytes must equal the committed ones.
head_dirty=$(cd "$REPO_ROOT" && git status --porcelain -- "${TRACE_ARTIFACTS[@]}" "$TRACE_OWNED_DIR" || true)
if [[ -n "$head_dirty" ]]; then
  drift_count=$(printf '%s\n' "$head_dirty" | sed -n '$=')
  # The two-column porcelain codes are printed verbatim: `M `/`D ` is a committed artefact that disagrees,
  # `??` is a stray file the gate owns. Collapsing them into one message hid which case an operator was in.
  trace_strict_fail "$drift_count tracked artefact(s) disagree with HEAD — the committed matrix is stale, so land-branch.sh will refuse this tree (codes are porcelain statuses): $(printf '%s\n' "$head_dirty" | sed -n '1,3p' | tr '\n' ' ')"
else
  trace_strict_pass "the committed artefacts are what the SoT generates (freshness, not just idempotence)"
fi

# `git status` cannot see a page that should no longer exist. The engine writes index.md plus one page per
# story and never prunes, so a story dropped or renamed in epic.yaml leaves its old page byte-identical once
# that page has been committed: the tree stays clean, this gate prints PASS, and HEAD still asserts a story
# its own SoT no longer names — stale-by-absence, the same PASS-over-drift class as e39b96c. The scratch wiki
# is exactly the page set the SoT generates today, so set-compare it against the owned directory.
gen_pages=$(cd "$scratch_wiki" && ls *.md 2>/dev/null | LC_ALL=C sort)
real_pages=$(cd "$REPO_ROOT/$TRACE_OWNED_DIR" && ls *.md 2>/dev/null | LC_ALL=C sort)
orphans=$(LC_ALL=C comm -13 <(printf '%s\n' "$gen_pages") <(printf '%s\n' "$real_pages") | tr '\n' ' ')
gaps=$(LC_ALL=C comm -23 <(printf '%s\n' "$gen_pages") <(printf '%s\n' "$real_pages") | tr '\n' ' ')
if [[ -n "$orphans" ]]; then
  trace_strict_fail "$TRACE_OWNED_DIR holds page(s) the SoT no longer generates — stale-by-absence, invisible to git status: $orphans"
elif [[ -n "$gaps" ]]; then
  trace_strict_fail "$TRACE_OWNED_DIR lacks page(s) the SoT generates today: $gaps"
else
  trace_strict_pass "the wiki page set is exactly the set the SoT generates (no orphan, no gap)"
fi
rm -rf "$scratch_matrix" "$scratch_trace" "$scratch_wiki"

echo ""
echo "=== trace-strict: fixture — all todo P0, 0 links ==="
FIXTURE_ROOT=$(mktemp -d)
trap 'rm -rf "$FIXTURE_ROOT"' EXIT
write_fixture "$FIXTURE_ROOT"
set +e
todo_output=$(run_strict "$FIXTURE_ROOT")
todo_exit=$?
set -e
if [[ $todo_exit -eq 0 ]]; then
  trace_strict_pass "strict passes when P0 stories are todo with 0 links"
else
  trace_strict_fail "strict exits $todo_exit on all-todo fixture (expected 0)"
  echo "$todo_output"
fi

echo ""
echo "=== trace-strict: fixture — done P0 with 0 links ==="
write_fixture "$FIXTURE_ROOT" "e99s01"
set +e
done_output=$(run_strict "$FIXTURE_ROOT")
done_exit=$?
set -e
if [[ $done_exit -eq 2 ]] && grep -q "P0 stories with 0% coverage" <<<"$done_output"; then
  trace_strict_pass "strict fails when a done P0 story has 0 links"
else
  trace_strict_fail "strict exits $done_exit on done-dark fixture (expected 2 with P0 message)"
  echo "$done_output"
fi

echo ""
if [[ $FAILURES -eq 0 ]]; then
  echo "test-trace-strict: PASS"
  exit 0
fi
echo "test-trace-strict: FAIL ($FAILURES failure(s))"
exit 1
