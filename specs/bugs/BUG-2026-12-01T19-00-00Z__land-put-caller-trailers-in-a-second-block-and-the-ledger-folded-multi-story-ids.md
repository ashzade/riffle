# BUG-2026-12-01T19-00-00Z — the land orphaned the caller's trailers, and the ledger folded multi-story ids

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `scripts/land-branch.sh` (trailer carrying), `scripts/lib/git-hours.sh` (`partition`), `scripts/record-cycle-time.sh`
**Status:** fixed — trailers merged into one block, story lists split with effort divided evenly, both directions asserted
**Story:** e04s03 (cycle-time ledger — the consumer that mis-attributes), e05s01 (the land that exposed it)
**anchors:** `scripts/land-branch.sh` (`BRANCH_TRAILERS` merge), `scripts/lib/git-hours.sh` (`partition`), `scripts/test-land-story-trailers.sh`

## Symptom

Landing `docs/slice-e05-accessibility-gate` produced this commit body on `main`:

```
docs(e05): slice the accessibility gate into two provable stories

…prose…

Story: e05s01
Story: e05s02

Story: e04s03
Bug: BUG-2026-12-01T18-00-00Z
```

It looks correct. It is not. `git interpret-trailers` treats only the **final** paragraph as the trailer
block, so:

```
$ git log -1 --format=%B | git interpret-trailers --parse
Story: e04s03
Bug: BUG-2026-12-01T18-00-00Z
…
```

The two stories the operator actually typed were parsed as prose. `scripts/record-cycle-time.sh`, which
attributes effort solely by `Story:`, reported that the land of two e05 stories belonged to **e04s03** —
an epic that had already been archived. Every `append` for e05s01 or e05s02 would have refused.

Investigating the attribution path exposed a second, independent defect in the same data flow. A commit
that carries two `Story:` trailers reaches the effort engine as one folded field, because
`%(trailers:key=Story,valueonly,separator=%x2C)` joins the values with a comma:

```
$ … partition HEAD Story
e05s01,e05s01  0.0000  …      # a story literally named "e05s01,e05s02"
```

So even with the block fixed, a two-story land was unattributable to *either* story, and `append` failed
with "no attributable commits in range 'HEAD'".

## Root cause

**Defect 1 — `scripts/land-branch.sh`.** The trailer-carrying code built the land message by pasting the
branch's trailers *below* the caller's message:

```bash
COMMIT_MSG_WITH_TRAILERS="$(
  printf '%s\n\n' "$COMMIT_MSG"          # ← already ends with its own trailer block
  printf '%s\n' "$BRANCH_TRAILERS" | git interpret-trailers --no-divider
)"
```

The intervening blank line makes the branch block a separate paragraph. Git then reads only the last
paragraph as metadata, which silently demotes everything above it. The code assumed the caller's message
never carried trailers — an assumption no assertion tested.

**Defect 2 — `scripts/lib/git-hours.sh`.** `partition` modelled exactly one story per commit
(`story = $3`; the header comment says "credited to later commit's story"). Multi-story commits are
legitimate — a squash land is the normal way to produce one — and the comma-joined value was used as a
literal map key.

## Why the existing tests missed it

`scripts/test-land-story-trailers.sh` already had 9 assertions, all green across this whole sequence, and
this is the third time this file's area has been "fixed" (`96cf889`, `afbb037`, `f5ff15c`, `586ef58`).
Every fixture landed with a **bare subject line** — `'fix(fixture): land the branch'` — so the case where
the caller supplies trailers was never constructed. The suite proved the branch→land direction and left
the caller→land direction unexercised. Coverage of a data flow is not coverage of its boundary.

## Fix

1. **One block.** Feed the caller's message into `git interpret-trailers` as *input* with the branch's
   trailers as `--trailer` arguments. Git appends them into the existing trailer paragraph. Lines the
   caller already declared verbatim are skipped, because git will happily repeat an identical pair.
2. **Split, don't fold.** `partition` now splits the comma-joined value, emits one row per story id, and
   divides the commit's effort share by the number of stories. Dividing (rather than crediting the full
   gap to each) is required to keep `Σ(per-story) == whole_range_hours()`, the additivity self-check
   `record-cycle-time.sh report` enforces.
3. **Assertions in both directions**, at a scale that discriminates. WS5 lands a message that carries
   trailers and asserts each declared story is parseable and attributable. WS6 builds a two-commit fixture
   600 s apart whose second commit carries two stories, and asserts each story receives `600/2/3600` h.
   WS5's own additivity check is deliberately kept but documented as weak: its commits are sub-second
   apart, so a double-count is smaller than any absolute tolerance.

## Evidence

Before the fix, the new assertions fail on the real defect:

```
FAIL the caller's Story: e02s01 was demoted to prose — attribution lost on main
FAIL append cannot attribute e02s01: … no commit there carries a 'Story: e02s01' trailer
FAIL partition emitted compound/missing story rows:[e02s01,e01s01 unattributed]
FAIL partition did not split the two-story commit: [e05s01 e05s01,e05s02]
```

After the fix, all 15 assertions pass. Against the old `git-hours.sh` with the new land code, 7 fail —
which also proves the two defects are independent and both were real.

On the live repository the change preserves the invariant:

```
e03s02 0.0167 · e04s01 0.0167 · e04s03 1.5558 · unattributed 43.1397   → Σ = 44.7289
whole-range oracle                                                     →   44.7289
```

## Blast radius

`partition` is the single effort engine behind `record-cycle-time.sh` (`append`, `report`) and therefore
behind `specs/metrics/cycle-times.yaml`. No multi-story land had been recorded before this, so no existing
ledger row is wrong; the defect was latent, not corrupting. The archived e04 epic's own records predate it:
the one stored record, `e04s03`, cites `7f3c1b8..1689d1b`, which ends before `e9d474f` exists.

## The already-pushed land it cannot correct: e9d474f

`e9d474f` (the e05 slicing squash land) is on `origin/main` with its two-block body intact: its parseable
trailer is `Story: e04s03`, an archived epic, so `report` credits e04s03 with the e05 planning commit.
It stays that way on purpose. A commit object *is* its message, so the only alternative is `git commit
--amend` on `main` plus a force-push — a direct commit to `main` (CONVENTIONS.md §Commits and Branches)
and a rewrite of pushed history past the guard hooks (AGENTS.md "Never bypass permission guards").

**Do not try to recover the attribution from the branch.** `docs/slice-e05-accessibility-gate` looks like
the obvious `--range`, and is not: its commits carry no `Story:` trailer at all —

```
$ for c in $(git rev-list docs/slice-e05-accessibility-gate ^main~1); do \
      git log -1 --pretty='%h %(trailers:key=Story,valueonly)' $c; done
1019316 e04s03
bf14cfc e04s03
b163e2f
6da8630
3013855
```

The `Story: e05s01` / `Story: e05s02` lines existed **only** in the land message, which is precisely the
text defect 1 orphaned. There is no other copy of that attribution in the object database.

That is also why the mis-attribution costs the ledger nothing. e05s01 and e05s02 are `planned` and have no
record to write yet; `append` will measure them from the commits that *build* them, and per the rule in
BUG-2026-12-01T19-00-00Z those commits must carry their own `Story:` trailer. e05s01's first implementation
commit is where its attribution starts. The only lasting error is that `e9d474f` inflates e04s03's live
`report` figure by one planning commit; treat that as known, not as a row to fix.
