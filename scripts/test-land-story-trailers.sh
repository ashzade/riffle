#!/usr/bin/env bash
# story: e04s03 — the ledger this story's record depends on the land preserving attribution
# test-land-story-trailers.sh — a squash land must not erase the story attribution
#
# scripts/land-branch.sh integrates with `git merge --squash` and then
# `git commit -m "$COMMIT_MSG"`. Squash discards every commit body and trailer on the branch, and
# scripts/record-cycle-time.sh attributes effort purely by the `Story: <id>` trailer. So on main the
# first attributed row never appears: `append` refuses ("no attributable commits in range 'HEAD'")
# and `report` shows one __TOTAL__ row, which is exactly the state e04s03's task 2 exists to end —
# the story was green on a branch ref, and dark again the moment it landed.
#
# This harness runs the real land inside a throwaway repository and asserts three things: the land
# commit carries the branch's trailers, `record-cycle-time.sh append` therefore attributes the story
# on main, and a trailer-less land (the pre-fix behaviour) is refused loudly rather than quietly
# leaving the ledger stale.
#
# Usage: bash scripts/test-land-story-trailers.sh

set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root

LAND="$REPO_ROOT/scripts/land-branch.sh"
RECORDER="$REPO_ROOT/scripts/record-cycle-time.sh"
STORY="e01s01"

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'
FAILURES=0
pass() { echo -e "${GREEN}PASS${NC} $1"; }
fail() { echo -e "${RED}FAIL${NC} $1"; FAILURES=$((FAILURES + 1)); }

for f in "$LAND" "$RECORDER"; do
  [ -f "$f" ] || { echo "SKIP: $f missing"; exit 0; }
done
command -v git >/dev/null 2>&1 || { echo "SKIP: git required"; exit 0; }

make_repo() { # $1 = land script to exercise
  local ws land="$1"
  ws="$(mktemp -d)"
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
    cp "$land" scripts/land-branch.sh
    cp "$RECORDER" scripts/record-cycle-time.sh
    # The land and the recorder each source several helpers from scripts/lib; ship the whole directory
    # so the fixture cannot drift from what the scripts actually require.
    mkdir -p scripts
    cp -R "$REPO_ROOT/scripts/lib" scripts/lib
    echo one > tracked.txt
    git add -A && git commit -q -m "chore(fixture): seed main"
    git push -q -u origin main 2>/dev/null || git push -q -u origin master
    git checkout -q -b feature
    echo two > tracked.txt
    git commit -qam "fix(fixture): first branch change

$STORY is what this commit is for.

Story: $STORY"
    echo three > tracked.txt
    git commit -qam "test(fixture): second branch change"
    git checkout -q main
  )
  printf '%s\n' "$ws"
}

trailer_values() { # $1 = repo dir
  git -C "$1" log -1 --format=%B | grep -oE "^Story: .*" | tr -d ' ' | sort | uniq -c | tr -s ' '
}

# 1 — the land the repo ships preserves the trailer on the squash commit.
WS="$(make_repo "$LAND")" || { echo "SKIP: could not build the fixture repo"; exit 0; }
if ! GIT_BIGPOWERS_LAND=1 bash -c "cd '$WS/work' && bash scripts/land-branch.sh feature 'fix(fixture): land the branch'" \
     >"$WS/land.log" 2>&1; then
  fail "the land failed in the fixture; see below"
  tail -12 "$WS/land.log" | sed 's/^/    | /'
else
  case "$(trailer_values "$WS/work")" in
    *"$STORY"*) pass "the squash land carries the branch's Story: trailer" ;;
    *) fail "the squash land dropped the Story: trailer: [$(trailer_values "$WS/work")]" ;;
  esac

  # 2 — the consequence that matters: the recorder can attribute the story on main afterwards.
  if bash -c "cd '$WS/work' && bash scripts/record-cycle-time.sh append --story $STORY --bcps 1" \
       >"$WS/append.log" 2>&1; then
    pass "record-cycle-time append attributes the story on the landed default branch"
  else
    fail "append refused a landed branch: $(tail -1 "$WS/append.log")"
  fi
  # `report` writes the per-story rows and the additivity self-check to stdout *and* stderr
  # respectively (process-substitution ordering), so the assertion takes both streams.
  REPORT="$(bash -c "cd '$WS/work' && bash scripts/record-cycle-time.sh report" 2>&1)"
  if printf '%s\n' "$REPORT" | grep -q "^$STORY[[:space:]]"; then
    pass "report shows the attributed row on main, not only __TOTAL__"
  else
    fail "report on main has no $STORY row — e04s03 task 2's acceptance would silently un-happen"
    echo "    main log:"
    git -C "$WS/work" log --format='      %h|%b' | sed -n '1,14p' | sed 's/$/|/'
    echo "    report output:"
    printf '%s\n' "$REPORT" | sed 's/^/      /' | head -8
  fi
fi

# 3 — the pre-fix land behaviour, reproduced rather than assumed: `git merge --squash` followed by a
# bare `git commit -m "<subject>"` is exactly what the vendored script did. It must leave the recorder
# refusing rather than silently keeping a stale ledger.
WS2="$(make_repo "$LAND")"
(
  cd "$WS2/work" || exit 1
  git merge --squash -q feature 2>/dev/null
  git commit -q -m "fix(fixture): the land shape before this fix"
)
if [ -n "$(git -C "$WS2/work" log -1 --format=%B | grep -E '^Story: ' || true)" ]; then
  fail "the reproduced pre-fix land unexpectedly kept trailers — this harness proves nothing"
elif bash -c "cd '$WS2/work' && bash scripts/record-cycle-time.sh append --story $STORY --bcps 1" \
     >"$WS2/old-append.log" 2>&1; then
  fail "append claimed success on a trailer-less HEAD"
elif grep -q "squash-merged" "$WS2/old-append.log"; then
  pass "a trailer-less land is refused, and the refusal names the land as the cause"
else
  fail "append refused without explaining why: $(tail -1 "$WS2/old-append.log")"
fi

rm -rf "$WS" "${WS2:-}"
echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} land story trailers — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} land story trailers"
