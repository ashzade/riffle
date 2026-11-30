# BUG-2026-11-30T01-10-00Z — the squash land erased the attribution the delivery ledger depends on

**Date:** 2026-11-30
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/land-branch.sh`, `scripts/record-cycle-time.sh`, `specs/metrics/cycle-times.yaml`
**Status:** fixed
**Story:** e04s03 (metrics baseline) — found the moment the closeout branch landed
**anchors:** `scripts/land-branch.sh` (the squash-then-commit path), `scripts/record-cycle-time.sh` (`cmd_append`'s attribution failure), `main` commits `f5ff15c`/`96cf889`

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

1. `scripts/land-branch.sh` collects the branch's trailers before committing: for every commit in
   the range it takes the trailer block alone (`git interpret-trailers --parse --only-trailers`),
   keeps the five keys this repo uses (Story/Bug/Ref/Depends-On/Cycle-Minutes), drops exact
   duplicates, and appends the result to the land message. Attribution survives the squash; the land
   commit still has one subject and no body noise.
2. `scripts/record-cycle-time.sh`'s refusal now names the actual cause when a story has no
   attributable commits, and points at `--range <feature-branch>` as the escape hatch. It still
   refuses: writing a `0`-commit record would poison the ledger that e04s03 exists to seed.
3. `scripts/test-land-story-trailers.sh` runs the **real** land inside a throwaway repository with a
   bare origin, and asserts four things: the squash commit carries the trailer, `append` attributes the
   story on the landed default branch, `report` shows the per-story row and not only `__TOTAL__`, and
   the pre-fix land shape (`merge --squash` + bare `commit -m`) is refused *with the cause named*. The
   fourth assertion is the one that keeps the harness from becoming a gate that cannot fail.
   Registered as the `land-story-trailers` gate in the golden suite.

## The fix had two defects of its own

The first version was merged as `f5ff15c`, and its own land exposed both problems.

**(a) It gathered trailers with a grep, not a parser.** `grep -E '^[A-Za-z][A-Za-z0-9-]*: '` over
concatenated commit bodies matches prose, repeats a story once per commit, and — because command
substitution strips the newline grep leaves behind — glued two keys from one commit into a single
unparseable line. On the branch it was written on, the landed trailer block was:

```
Story: e04s03
Bug: BUG-2026-11-30T01-10-00Z
Story: e04s03
Bug: BUG-2026-11-30T02-00-00Z
Story: e04s03
Bug: BUG-2026-11-30T01-10-00Z
```

`append` on that HEAD refuses today, and `report` renders a story id of `e04s03,e04s03`. Fixed by
parsing per commit and deduping; the harness now counts exact trailer lines instead of grepping for a
substring, and is red (6 assertions) against the first version.

**(b) A land never runs the code a branch changes.** `git merge --squash` executes the copy of
`scripts/land-branch.sh` sitting in the working tree, which at that moment is the default branch's
copy. The trailer fix therefore ran under main's *pre-fix* logic — which is how (a) reached main
untouched by any test. The script now compares its own blob with its `$DEFAULT_BRANCH` copy and warns
before it does anything else. The harness builds that shape deliberately: main is made to carry an
unchecked variant while the tree carries the checked one, so a warning in the log can only have come
from the code under test.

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
PASS the story trailer is carried exactly once for two commits that both declare it
PASS the other declared trailers (Cycle-Minutes) survive the land
PASS prose shaped like metadata stays in the message, out of the trailer block
PASS trailers from more than one commit are aggregated
PASS a trailer-less land is refused, and the refusal names the land as the cause
PASS no staleness warning when the script on disk is what main carries
PASS a land whose own copy is newer than main's warns that this run uses the pre-land code
PASS land story trailers
```

Against the first version of the fix (`f5ff15c`), the same harness:

```
FAIL append refused a landed branch: …no attributable commits in range 'HEAD'…
FAIL the landed commit carries 2 'Story: e01s01' lines (want exactly 1)
FAIL 1 prose line(s) were filed as trailers
FAIL the land failed on the stale-self scenario without warning (rc=1)
FAIL land story trailers — 6 assertion(s)
```

## Consequence for the already-landed branch

`9b89129` on `main` carries no trailer, so it is unattributable and stays that way. Rather than
smuggle a number in, the ledger records the honest position: the e04s03 row is derived from the branch
commits, the header states that squash-landed work cannot be re-derived from `main`, and the branch
ref (`chore/e01-capsule-archive`) is retained as the audit anchor. From the next land onward the
trailer survives, so every future row is reproducible on `main`.

The land commit that carried this fix (`c8f3b57`) was itself produced by main's pre-fix logic, so it
landed with the six-line mangled block quoted above. Its message has been rewritten as `96cf889`, which
parses as `Story: e04s03` once, and `origin/main` has been moved to it with `--force-with-lease`.

Verified after publishing: `append --story e04s03` on the landed `HEAD` attributes 2 commits instead of
refusing. The ledger still carries its branch-derived record (`7f3c1b8..1689d1b`, 5 commits, 75 min
lead), because re-appending on `main` measures only the post-fix commits and would re-date the lead — the
renderer now says why a record cites a branch range. One artefact remains and is deliberately not
chased: the rewritten commit's parent (`f5ff15c`) carries `Story:` twice, so `report` shows one
`e04s03` row and one `e04s03,e04s03` row. Removing it would mean rewriting published history deeper
than the tip for a duplicate of a row already present.

## A third defect, found while proving the second was fixed

Writing the companion-path assertion surfaced that `append` resolved `execution-status.yaml` from the
repo root no matter what `--file` named, and skipped the write when that file was absent. Two
consequences, both real:

- `test-record-cycle-time-append.sh` passed `--file` a scratch path and still rewrote the tracked
  `specs/execution-status.yaml` on every gate run — a test mutating the source of truth it exists to
  protect, and the reason the tree was dirty after a green suite.
- a ledger written outside `specs/` silently updated nothing, so the two metrics files could drift
  apart with no warning. `append` now resolves the companion from `--exec-file`, then from the ledger
  (`specs/execution-status.yaml` for a ledger under `…/specs/metrics/`, otherwise beside the ledger),
  and creates it if absent.

Separately, `specs/execution-status.yaml` carries `effort_hours: 1.7128 / lead_time_minutes: 65` for
e04s03 where the ledger records `1.4728 / 75`. G-12 compares story status and counts, not metrics, so
nothing gates that gap today; it predates this fix and is left recorded rather than quietly normalised.
