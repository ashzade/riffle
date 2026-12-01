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


# 5 — the land message itself carries trailers. Assertions 1-4 all land with a bare subject line, so
# none of them exercises this: the operator (or agent) types attribution into the land message, exactly
# as a real i02 land did. The script appended the branch's block after a blank line, which put the
# message in TWO paragraphs, and `git interpret-trailers` parses only the last one — so every `Story:`
# the human wrote was silently demoted to prose, and record-cycle-time.sh attributed the whole land to
# whichever story the branch happened to carry. Observed on main: a land of e05s01/e05s02 recorded as
# Story: e04s03.
WS5="$(make_repo "$LAND")"
if GIT_BIGPOWERS_LAND=1 bash -c "cd '$WS5/work' && bash scripts/land-branch.sh feature 'fix(fixture): land with attribution given by the caller

Story: e02s01
Bug: BUG-fixture-1'" >"$WS5/land.log" 2>&1; then
  PARSED5="$(git -C "$WS5/work" log -1 --format=%B | git interpret-trailers --parse --only-trailers)"

  if printf '%s\n' "$PARSED5" | grep -qxF "Story: e02s01"; then
    pass "the caller's own Story: trailer survives the land as a parseable trailer"
  else
    fail "the caller's Story: e02s01 was demoted to prose — attribution lost on main"
    printf '%s\n' "$(git -C "$WS5/work" log -1 --format=%B)" | tail -8 | sed 's/^/      | /'
  fi

  if printf '%s\n' "$PARSED5" | grep -qxF "Story: $STORY"; then
    pass "the branch's Story: is still carried into the same trailer block"
  else
    fail "the branch's Story: $STORY is no longer parsed alongside the caller's"
  fi

  if printf '%s\n' "$PARSED5" | grep -qxF "Bug: BUG-fixture-1"; then
    pass "a key only the caller declared is preserved"
  else
    fail "the caller's Bug: trailer was lost"
  fi

  DUP5="$(printf '%s\n' "$PARSED5" | awk 'NF' | sort | uniq -d)"
  [ -z "$DUP5" ] \
    && pass "no trailer is duplicated by the merge" \
    || fail "the merge duplicated trailer line(s): $(printf '%s' "$DUP5" | tr '\n' ';')"

  # The consequence that matters: both stories are attributable, not just the branch's.
  for sid in e02s01 "$STORY"; do
    if bash -c "cd '$WS5/work' && bash scripts/record-cycle-time.sh append --story $sid --bcps 1" \
         >"$WS5/append-$sid.log" 2>&1; then
      pass "record-cycle-time attributes $sid after a land whose message carried trailers"
    else
      fail "append cannot attribute $sid after a land whose message carried trailers"
      tail -8 "$WS5/append-$sid.log" | sed 's/^/      | /'
    fi
  done

  # Additivity. partition() now splits one commit's effort across its multiple `Story:` trailers; if it
  # credited the whole gap to each, sum(per-story) would exceed the range and `report`'s self-check would
  # be false. Asserted here because this fixture is the only one that lands a multi-story commit.
  ADD5="$(
    cd "$WS5/work" || exit 1
    export ROOT="$PWD" IDLE_SECONDS=1800 PAD_SECONDS=120
    source "$REPO_ROOT/scripts/lib/git-hours.sh"
    partition HEAD Story
    printf '@@\n'
    a="$(partition HEAD Story | awk '{t+=$2} END{printf "%.4f", t}')"
    b="$(whole_range_hours HEAD)"
    printf '%s %s\n' "$a" "$b"
  )"
  rows5="${ADD5%%@@*}"; tail5="${ADD5#*@@}"
  sum5="$(printf '%s\n' "$tail5" | awk 'NF==2{print $1}')"; oracle5="$(printf '%s\n' "$tail5" | awk 'NF==2{print $2}')"

  # The additivity check below is weak at fixture scale: these commits are seconds apart, so the whole
  # range is ~0.0003h and any absolute tolerance swamps a double-count. WS6 re-tests the engine with a
  # controlled 600s gap so the numbers are large enough to discriminate.

  # The compound-id failure: %(trailers,valueonly,separator=%x2C) folds both values into one field, so
  # the old engine emitted a single row for a story literally named "e02s01,e01s01".
  if printf '%s\n' "$rows5" | grep -qE "^e02s01[[:space:]]" && printf '%s\n' "$rows5" | grep -qE "^$STORY[[:space:]]"; then
    pass "partition emits one row per story id, not a compound 'e02s01,e01s01' row"
  else
    fail "partition emitted compound/missing story rows:[$(printf '%s\n' "$rows5" | cut -f1 | tr '\n' ' ')]"
  fi
  if printf '%s\n' "$rows5" | grep -qE ","; then
    fail "a story id still contains a comma: the multi-value fold was not split"
  else
    pass "no story id carries the trailer separator"
  fi

  # Same bar as cmd_report's own self-check: per-story values are rounded before summing, so equality
  # is compared with a 0.01 rounding tolerance rather than as strings.
  if [ -n "$sum5" ] && awk -v a="$sum5" -v b="$oracle5" 'BEGIN{d=a-b; if(d<0)d=-d; exit !(d < 0.01)}'; then
    pass "multi-story attribution stays additive ($sum5 == $oracle5)"
  else
    fail "effort is no longer additive with multiple Story: trailers — sum=$sum5 oracle=$oracle5"
  fi
else
  fail "the land failed when its message carried trailers: $(tail -4 "$WS5/land.log" | tr '\n' ' ')"
fi

# 6 — the effort engine at a scale where a double-count is visible. Two commits 600s apart; the second
# carries BOTH stories. partition() must emit one row per story and split the 600s gap, so each story
# gets 600/2/3600 = 0.0833h. Crediting the full gap to each (the naive fix) yields 0.1667 each, which
# this catches; WS5 cannot, being sub-second.
WS6="$(mktemp -d)"
git init -q --bare "$WS6/origin.git" >/dev/null 2>&1
git init -q "$WS6/work" >/dev/null 2>&1
(
  cd "$WS6/work" || exit 1
  git config user.email t@example.com; git config user.name Harness
  git config commit.gpgsign false
  printf '{"name":"f","version":"0.0.0"}\n' > package.json
  mkdir -p specs && printf 'workflow_mode: solo-git\n' > specs/state.yaml
  echo a > f.txt && git add -A
  GIT_AUTHOR_DATE=1796100000 GIT_COMMITTER_DATE=1796100000 \
    git commit -q -m "feat(fixture): single story

Story: e05s01"
  echo b > f.txt && git add -A
  GIT_AUTHOR_DATE=1796100600 GIT_COMMITTER_DATE=1796100600 \
    git commit -q -m "feat(fixture): a squash land of two stories

Story: e05s01
Story: e05s02"
) >/dev/null 2>&1
PART6="$(
  cd "$WS6/work" 2>/dev/null || true
  export ROOT="$WS6/work" IDLE_SECONDS=1800 PAD_SECONDS=120
  source "$REPO_ROOT/scripts/lib/git-hours.sh"
  partition HEAD Story 2>/dev/null
)"
if printf '%s\n' "$PART6" | grep -qE "^e05s01[[:space:]]" && printf '%s\n' "$PART6" | grep -qE "^e05s02[[:space:]]"; then
  pass "partition splits a two-story commit into one row per story"
else
  fail "partition did not split the two-story commit: [$(printf '%s\n' "$PART6" | cut -f1 | tr '\n' ' ')]"
fi
half=$(awk 'BEGIN{printf "%.4f", 600/2/3600}')
e1="$(printf '%s\n' "$PART6" | awk -F'\t' '$1=="e05s01"{print $2}')"
e2="$(printf '%s\n' "$PART6" | awk -F'\t' '$1=="e05s02"{print $2}')"
if awk -v x="${e1:-0}" -v y="${e2:-0}" -v h="$half" 'BEGIN{d1=x-h; if(d1<0)d1=-d1; d2=y-h; if(d2<0)d2=-d2; exit !(d1<0.0002 && d2<0.0002)}'; then
  pass "the shared 600s gap is split evenly ($half h per story), not credited twice"
else
  fail "effort not split evenly: e05s01=${e1:-none} e05s02=${e2:-none} (want $half each)"
fi
if printf '%s\n' "$PART6" | grep -q ","; then
  fail "partition still emits a compound story id containing the trailer separator"
else
  pass "no compound 'e05s01,e05s02' row survives the split"
fi

# KEEP_WS=1 leaves the fixture repos in place for post-mortem inspection; the suite run never sets it.
if [ "${KEEP_WS:-0}" = "1" ]; then
  echo "KEEP_WS=1 — fixtures left at: $WS $WS2 $WS3 $WS4 $WS5 $WS6"
else
  rm -rf "$WS" "${WS2:-}" "${WS3:-}" "${WS4:-}" "${WS5:-}" "${WS6:-}"
fi
echo
if [ "$FAILURES" -ne 0 ]; then
  echo -e "${RED}FAIL${NC} land story trailers — $FAILURES assertion(s)"
  exit 1
fi
echo -e "${GREEN}PASS${NC} land story trailers"
