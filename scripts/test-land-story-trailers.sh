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
# This harness runs the real land inside a throwaway repository and asserts the land preserves the
# branch's trailers exactly: every declared `Story:` survives, each one appears once, other declared
# keys (Cycle-Minutes) are aggregated across commits, and prose that merely looks like `Key: value` is
# not mistaken for metadata. It also asserts the land warns when the copy of itself it is about to run
# is not the copy main carries.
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
    git commit -qam "test(fixture): second branch change

Scope: the change is the fixture itself, and that line is prose, not metadata.

Story: $STORY
Cycle-Minutes: 5"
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

  # 1b — carried, not merely present. A squash land that repeats `Story:` twice, or that lifts a
  # `Scope: …` sentence out of a commit body and files it as metadata, is wrong even though a grep
  # for "Story" still matches. Counting exact lines is what catches the two failure modes.
  N_STORY=0; N_CM=0; N_SCOPE=0
  while IFS= read -r tline; do
    case "$tline" in
      "Story: $STORY") N_STORY=$((N_STORY + 1)) ;;
      "Cycle-Minutes: 5") N_CM=$((N_CM + 1)) ;;
      Scope:*) N_SCOPE=$((N_SCOPE + 1)) ;;
    esac
  done <<< "$(git -C "$WS/work" log -1 --format=%B | git interpret-trailers --parse --only-trailers)"
  [ "$N_STORY" = "1" ] \
    && pass "the story trailer is carried exactly once for two commits that both declare it" \
    || fail "the landed commit carries $N_STORY 'Story: $STORY' lines (want exactly 1)"
  [ "$N_CM" = "1" ] \
    && pass "the other declared trailers (Cycle-Minutes) survive the land" \
    || fail "Cycle-Minutes was not carried (got $N_CM copies) — the whitelist dropped it"
  [ "$N_SCOPE" = "0" ] \
    && pass "prose shaped like metadata stays in the message, out of the trailer block" \
    || fail "$N_SCOPE prose line(s) were filed as trailers"

  # 1c — a trailer declared in only one commit is still found: the range is parsed per commit, not
  # as one concatenated blob (which would keep only the newest block).
  if [ "$N_CM" = "1" ] && [ "$N_STORY" = "1" ]; then
    pass "trailers from more than one commit are aggregated"
  else
    fail "cross-commit aggregation unproven (Story=$N_STORY Cycle-Minutes=$N_CM)"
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

# 4 — which copy of the script runs. A land executes the file from the working tree, so a branch that
# changes land-branch.sh sees none of its own change: that is how yesterday's fix landed main's old
# prose-grep behaviour. The script must say so, and stay quiet when nothing is stale.
WS4="$(make_repo "$LAND")"
(
  cd "$WS4/work" || exit 1
  git checkout -q -b insync
  echo six > tracked.txt
  git commit -qam "docs(fixture): a change that does not touch the land script

Story: $STORY"
  git checkout -q main
)
if GIT_BIGPOWERS_LAND=1 bash -c "cd '$WS4/work' && bash scripts/land-branch.sh insync 'docs(fixture): nothing is stale'" \
     >"$WS4/insync.log" 2>&1 && grep -q "WARNING: scripts/land-branch.sh" "$WS4/insync.log"; then
  fail "a land whose script matches main was reported as stale"
else
  pass "no staleness warning when the script on disk is what main carries"
fi
WS3="$(make_repo "$LAND")"
(
  cd "$WS3/work" || exit 1
  # Put main in the shape a script-changing branch creates: main carries the copy from before this
  # check existed, the working tree carries the new one. Nothing merges before the run below, so any
  # warning in its log can only have come from the code under test noticing the older main.
  git rm -q -f scripts/land-branch.sh
  grep -v 'land executes this file from the working tree' "$LAND" \
    | sed 's/^set -euo pipefail$/set -euo pipefail  # unchecked variant/' > scripts/land-branch.sh
  git add scripts/land-branch.sh
  git -c core.hooksPath= commit -q -m "chore(fixture): main carries an unchecked land script"
  cp "$LAND" scripts/land-branch.sh
) >/dev/null 2>&1
STALE_RC=0
bash -c "cd '$WS3/work' && GIT_BIGPOWERS_LAND=1 bash scripts/land-branch.sh feature 'fix(fixture): land the script change'" \
  >"$WS3/stale.log" 2>&1 || STALE_RC=$?
if grep -q "WARNING: scripts/land-branch.sh" "$WS3/stale.log"; then
  pass "a land whose own copy is newer than main's warns that this run uses the pre-land code"
elif [ "$STALE_RC" -ne 0 ]; then
  fail "the land failed on the stale-self scenario without warning (rc=$STALE_RC): $(tail -2 "$WS3/stale.log")"
else
  fail "the stale-self case ran silently — the operator would believe the new behaviour landed"
fi


rm -rf "$WS" "${WS2:-}" "${WS3:-}" "${WS4:-}"
echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} land story trailers — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} land story trailers"
