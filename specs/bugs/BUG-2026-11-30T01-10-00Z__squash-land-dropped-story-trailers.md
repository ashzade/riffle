# BUG-2026-11-30T01-10-00Z — the squash land erased the attribution the delivery ledger depends on

**Date:** 2026-11-30
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/land-branch.sh`, `scripts/record-cycle-time.sh`, `specs/metrics/cycle-times.yaml`
**Status:** fixed
**Story:** e04s03 (metrics baseline) — found the moment the closeout branch landed
**anchors:** `scripts/land-branch.sh` (the squash-then-commit path), `scripts/record-cycle-time.sh` (`cmd_append`'s attribution failure)

## Symptom

`chore/e04-closeout` carried seven commits, each with a `Story:` trailer. On the branch:

```
$ bash scripts/record-cycle-time.sh append --story e04s03 --bcps 1
record-cycle-time: ledger record written for e04s03 → …/specs/metrics/cycle-times.yaml
                  (effort=1.4728 h, lead=75 min, commits=5)
```

Immediately after the land, on `main`, the same command:

```
$ bash scripts/record-cycle-time.sh append --story e04s03 --bcps 1
record-cycle-time: story 'e04s03' has no attributable commits in range 'HEAD' (check the 'Story: e04s03' trailer)
```

`report` on `main` shows a single `__TOTAL__` row and nothing else. `git log main --format=%b |
grep '^Story: '` returns nothing for any commit in the repository's entire history: **317+ landed
commits, zero attributable**.

## Root cause

`scripts/land-branch.sh` integrates with `git merge --squash` and then `git commit -m "$COMMIT_MSG"`.
A squash commit takes only the message the operator typed on the command line. Every commit body and
every trailer on the branch is dropped by design, and the land's own message is a single subject line
with no footers.

`scripts/record-cycle-time.sh` attributes effort purely from the commit trailer
(`%(trailers:key=Story,valueonly)` in `partition`, `git log --grep 'Story: <id>'` in `append`). The
two mechanisms are individually correct and jointly impossible: the trailer can only exist on a branch
commit, and no branch commit ever survives onto the default branch.

The failure was invisible rather than loud for two reasons:

1. `append` refuses — correctly — but its message points at the operator's trailer discipline, not at
   the land. Someone re-running it on `main` concludes the trailer is missing and goes looking in the
   wrong file.
2. The ledger *keeps* whatever the branch wrote. So `specs/metrics/cycle-times.yaml` and the e04s03
   `verify` directive (`record-cycle-time.sh report | grep -q 'e04s03'`) stay green after the land,
   while the mechanism that produced them is dead. A metric that records the state of a branch ref and
   is then never refreshed is exactly the class of number this epic was chartered to make trustworthy.

## Fix

1. `scripts/land-branch.sh` collects the branch's trailer lines before committing
   (`git log "$DEFAULT_BRANCH..$FEATURE_BRANCH" --format=%B | grep -E '^[A-Za-z][A-Za-z0-9-]*: '`),
   normalises them through `git interpret-trailers --no-divider`, and appends them to the land
   message. Attribution survives the squash; the land commit still has one subject and no body noise.
2. `scripts/record-cycle-time.sh`'s refusal now names the actual cause when a story has no
   attributable commits, and points at `--range <feature-branch>` as the escape hatch. It still
   refuses: writing a `0`-commit record would poison the ledger that e04s03 exists to seed.
3. `scripts/test-land-story-trailers.sh` runs the **real** land inside a throwaway repository with a
   bare origin, and asserts four things: the squash commit carries the trailer, `append` attributes the
   story on the landed default branch, `report` shows the per-story row and not only `__TOTAL__`, and
   the pre-fix land shape (`merge --squash` + bare `commit -m`) is refused *with the cause named*. The
   fourth assertion is the one that keeps the harness from becoming a gate that cannot fail.
   Registered as the `land-story-trailers` gate in the golden suite.

## Evidence

Before the fix — harness red, and the real `main` had nothing to attribute:

```
FAIL the squash land dropped the Story: trailer: []
FAIL append refused a landed branch: …no attributable commits in range 'HEAD'…
```

After the fix:

```
PASS the squash land carries the branch's Story: trailer
PASS record-cycle-time append attributes the story on the landed default branch
PASS report shows the attributed row on main, not only __TOTAL__
PASS a trailer-less land is refused, and the refusal names the land as the cause
PASS land story trailers
```

## Consequence for the already-landed branch

`9b89129` on `main` carries no trailer, so it is unattributable and stays that way. Rather than
smuggle a number in, the ledger records the honest position: the e04s03 row is derived from the branch
commits, the header states that squash-landed work cannot be re-derived from `main`, and the branch
ref (`chore/e01-capsule-archive`) is retained as the audit anchor. From the next land onward the
trailer survives, so every future row is reproducible on `main`.
