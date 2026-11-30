#!/usr/bin/env bash
# story: e04s03 — the land path this repository's delivery evidence runs through
# test-land-branch-cleanup.sh — a squash-landed branch must be collectable, and a branch with work
# main lacks must not be
#
# scripts/land-branch.sh integrates with `git merge --squash`. The land commit shares no ancestry with
# the branch and has a different patch-id, so git never considers that branch merged, and the cleanup
# step's `git branch -d` always failed: "Could not delete branch … (not fully merged?)". Five dead land
# branches piled up here carrying content main already had — and the rule that protects them ("never
# delete an unmerged branch") is exactly the rule that made the warning harmless to ignore.
#
# The land script now deletes only after squash_land_left_nothing_to_apply proves the default branch
# carries the branch's full content. This harness asserts both directions of that proof, that it fails
# closed on garbage input, and that a real land ends with the branch gone and no warning.
#
# Usage: bash scripts/test-land-branch-cleanup.sh

set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root

LAND="$REPO_ROOT/scripts/land-branch.sh"
STORY="e01s01"

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'
FAILURES=0
pass() { echo -e "${GREEN}PASS${NC} $1"; }
fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

[ -f "$LAND" ] || { echo "SKIP: $LAND missing"; exit 0; }
command -v git >/dev/null 2>&1 || { echo "SKIP: git required"; exit 0; }

# Extract the predicate so the unit cases below exercise the same code the land runs, without paying
# for a full land each time.
LIB="$(mktemp)"
sed -n '/^squash_land_left_nothing_to_apply()/,/^}/p' "$LAND" > "$LIB"
if [ "$(grep -c '^squash_land_left_nothing_to_apply()' "$LIB")" != "1" ]; then
  echo "FAIL: could not extract squash_land_left_nothing_to_apply from $LAND"
  rm -f "$LIB"
  exit 1
fi

new_repo() { # $1 = dir, seeds one commit on main
  local ws="$1"
  git init -q --bare "$ws/origin.git"
  git init -q "$ws/work"
  (
    cd "$ws/work" || exit 1
    git config user.email t@example.com
    git config user.name "Harness"
    git config commit.gpgsign false
    git remote add origin "$ws/origin.git"
    printf '{"name":"land-fixture","version":"0.0.0","scripts":{"test":"true"}}\n' > package.json
    mkdir -p specs scripts && printf 'workflow_mode: solo-git\n' > specs/state.yaml
    cp "$LAND" scripts/land-branch.sh
    cp -R "$REPO_ROOT/scripts/lib" scripts/lib
    echo one > tracked.txt
    git add -A && git commit -q -m "chore(fixture): seed main"
    git push -q -u origin main 2>/dev/null || git push -q -u origin master
  )
}

WS="$(mktemp -d)"
new_repo "$WS"
(
  cd "$WS/work" || exit 1
  source "$LIB"
  fails_closed=0

  # 1 — a branch whose patch git considers applied, with identical content, is deletable.
  git checkout -q -b landed main
  echo two > tracked.txt
  git commit -qam "fix(fixture): a change to be squashed"
  git checkout -q main
  git merge --squash -q landed
  git commit -qm "fix(fixture): squash the branch into main"
  squash_land_left_nothing_to_apply landed main || fails_closed=1

  # 2 — a branch carrying a change main never saw must survive. This is the case a false positive
  #     here would destroy: the deletion is forced, so only the proof can be trusted.
  git checkout -q -b ahead main
  echo three > unmerged.txt
  git add -A && git commit -qm "feat(fixture): work main does not have"
  if squash_land_left_nothing_to_apply ahead main; then fails_closed=2; fi

  # 3 — a branch name that does not exist is not "nothing to apply".
  if squash_land_left_nothing_to_apply no-such-branch main; then fails_closed=3; fi

  # 4 — an empty branch (no path touched since the merge base) has nothing to lose.
  git checkout -q -b empty main
  squash_land_left_nothing_to_apply empty main || fails_closed=4

  exit "$fails_closed"
)
case $? in
  0) pass "the predicate deletes only what main already carries, and fails closed otherwise" ;;
  1) fail "a squash-landed branch was reported as unmerged — the land will keep leaking dead branches" ;;
  2) fail "the predicate approved deleting a branch whose work main lacks" ;;
  3) fail "the predicate approved a branch that does not exist" ;;
  4) fail "the predicate refused a branch that touched no file at all" ;;
  *) fail "the predicate harness crashed" ;;
esac

# 5 — the real land. --skip-verify keeps this a fixture run rather than a second full preflight; the
#     gate under test is the cleanup at the end of the script, not the suite in the middle.
WS2="$(mktemp -d)"
new_repo "$WS2"
(
  cd "$WS2/work" || exit 1
  git checkout -q -b feature
  echo two > tracked.txt
  git commit -qam "fix(fixture): work that lands

Story: $STORY"
)
if GIT_BIGPOWERS_LAND=1 bash -c "cd '$WS2/work' && bash scripts/land-branch.sh feature 'fix(fixture): squash land with cleanup' --skip-verify" \
     >"$WS2/land.log" 2>&1; then
  if git -C "$WS2/work" show-ref --verify --quiet refs/heads/feature; then
    fail "the land left the branch behind: $(grep -c 'Could not delete' "$WS2/land.log") warning(s)"
  elif ! grep -q "Deleted feature (squash-landed" "$WS2/land.log"; then
    fail "the land deleted the branch without saying why it was safe: $(tail -3 "$WS2/land.log")"
  else
    pass "a squash land cleans up its own branch and states the grounds"
  fi
else
  fail "the land failed: $(tail -3 "$WS2/land.log")"
fi

rm -f "$LIB"
rm -rf "$WS" "$WS2"
echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} land branch cleanup — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} land branch cleanup"
