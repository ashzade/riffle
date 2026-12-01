# BUG-2026-12-01T18-00-00Z — the traceability file heuristic linked prose and substring coincidences

**Date:** 2026-12-01
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/lib/trace-stories.py` (`heuristic_match`), `specs/traceability-matrix.json`, `specs/codebase-wiki/`
**Status:** fixed — whole-token matching, stopword filter, prose paths excluded, precision asserted both ways
**Story:** e04s03 (traceability gate closeout — the tier this defect lives in)
**anchors:** `scripts/lib/trace-stories.py` (`heuristic_match`, `_tokens`, `_STOPWORDS`, `_PROSE_PREFIXES`), `scripts/test-trace-heuristic-precision.sh`

## Symptom

Slicing e05 gave the matrix two new stories. One of them, `e05s01`, came back with 17 links and an
`Implemented In` section listing 15 files, none of which implement it:

```
docs/v2/phases/phase_4_reader_experience_chapter_keep_reading_retired_landing.md
specs/bugs/BUG-2026-11-28T13-52-23Z__land-branch-commits-on-main-are-blocked-by-the-guard.md
specs/bugs/BUG-2026-12-01T01-02-42Z__feed-pins-zoom-off-and-no-obligation-owns-it.md
src/components/RetiredLandingCard.tsx
tests/feedAuditGate.test.ts
...
```

`e05s01` is "The accessibility gate measures the rendered feed and can be proven red". It has no code
yet — it is `planned`. `RetiredLandingCard.tsx` has nothing to do with an accessibility gate.

Across the whole matrix the tier produced **62 links, more than the explicit-tag tier's 46**, and for
12 of the 13 done stories every Tier-2 link was prose. `e03s02` — "The licence badge describes the
asset actually on screen", implemented in `RiffleMediaViewer.tsx` and tagged eight times — listed six
bug records and not one line of its implementation.

## Root cause

Three independent defects in one six-line function, each of which alone would have been survivable and
whose combination made the tier worse than useless:

```python
sig_words = [w for w in words if len(w) > 2]
if len(sig_words) < 2: sig_words = words
matches = sum(1 for w in sig_words if w in fname)     # 1. substring, not token
return matches >= min(2, len(sig_words))              # 2. fixed bar of two
```

1. **Substring matching.** `w in fname` tests characters, not words. `and` is in `l[and]ing`; `red` is
   in `reti[red]`. That single line accounts for `RetiredLandingCard.tsx` and for the `docs/v2/phases/`
   page, whose name ends `...keep_reading_retired_landing` — one substring coincidence each, two hits,
   linked.
2. **A fixed bar of two against sentence-length titles.** `e05s01`'s title yields 11 significant words.
   Two of eleven is a 18% threshold, and every filename in the repo is a candidate. Function words
   counted: length was the only filter, so `the`, `and`, `red`, `can` were as good evidence as `gate`
   or `feed`.
3. **No notion of what could implement a story.** The candidate set was every git-tracked path except a
   small exclusion list, which included `specs/` and `docs/`. Bug records carry long descriptive
   filenames made of the same vocabulary as story titles — `...legibility-floor-disagree-about-the-
   category-link.md` — so the tier systematically matched each story to unrelated incident reports
   about the same area of the product. A story's own epic capsule matched too, since the capsule title
   *is* the story title.

## Why it mattered, beyond ugly output

`scripts/run-gate-trace-verify.sh` and the strict path in `trace-stories.py` decide coverage with

```python
uncovered_p0 = [s["id"] for s in matrix_stories
    if s["wsjf"] >= p0_threshold and len(s["links"]) == 0 ...]
```

`len(links)` sums all three tiers. A story whose only links are six bug records is not counted as
uncovered. So the noise was **load-bearing**: the gate's anti-vacuity property — "a P0 story with no
implementation is a failure" — could be satisfied by prose. This is the same class of defect as
`BUG-2026-11-30T15-20-00Z`, where `coverage_status: covered` was derived from `link_count > 0` and so
asserted implementation for work that had none; that fix made the *label* honest, this one fixes the
*links* the label is built from.

## Fix

`heuristic_match` now:

- splits both title and filename stem on separators **and** camelCase boundaries, and compares whole
  tokens, so `and` cannot match `landing`. Dropping the camelCase split was the one wrong turn here:
  an earlier version of the fix tokenised only on separators, which left `deployImage` as one token and
  deleted every legitimate Tier-2 link, turning a precision fix into a recall collapse;
- filters a stopword list, because length alone does not separate `there` from `floor`;
- skips `specs/` and `docs/` entirely — prose about work is not implementation. Task YAMLs still reach
  the matrix as Tier 3, which is the honest tier for them: provenance, not code.

Result on the real repo: **62 Tier-2 links → 10**, every survivor a plausible code or test file.
`e05s01` 15 → 4 (`feedAuditGate` and its fixtures — the precedent this story's capsule cites); `e05s02`
4 → 0; `e04s03` keeps all five of its real CI-gate test files; no done story lost coverage, because all
13 remain covered through Tier-1 tags.

## Verification

`scripts/test-trace-heuristic-precision.sh`, registered in the golden suite as `trace-heuristic-precision`,
asserts both directions using e05s01's real title verbatim:

| assertion | fixed code | buggy code |
|---|---|---|
| code file sharing two whole tokens is linked | PASS | PASS |
| `RetiredLandingCard.tsx` is **not** linked | PASS | **FAIL** — "substring matching is back" |
| a `specs/` bug record is **not** linked | PASS | **FAIL** — "linked as implementation" |
| fixture produced ≥1 Tier-2 link (anti-vacuity) | PASS (1) | PASS (3) |

The old heuristic was restored in place to produce the right-hand column. The two negative assertions
fail only if the fix is absent, and the positive assertion holds in both, so the test cannot pass by
the tier being dead.

## Note on a dead duplicate

`scripts/lib/trace-matrix.py` carries a copy of the original `heuristic_match`. Nothing executes it —
the only reference is a display string in `scripts/build-receipts.sh:111`, and the live engine is
`scripts/lib/trace-stories.py`, invoked by `scripts/trace-stories.sh:72`. It is left unfixed and not
deleted here: deleting a file is a wider change than a bug fix, and the size test
(`test-trace-matrix-size.sh`) still counts it, so it is not obviously abandoned. If it is ever revived
it must be re-checked against this defect first.
