# BUG-2026-12-12T17-22-45Z — `// story:` comments render as visible text on every Key Takeaways card

**Date:** 2026-12-12
**Severity:** high
**Priority:** P2
**Scope:** `src/components/cards/SummaryCard.tsx` (`renderSourceCategoryRow`, the Key Takeaways header row)
**Status:** fixed — 2026-12-12, branch fix/summarycard-story-comment-leak
**Story:** e06s02

## Symptom

Every Key Takeaways card rendered the text `// story: e06s02 — …` as
visible prose at the top of the card header, above the "KEY TAKEAWAYS"
label and the save/more button pair. The leak appears in both the wide and
mobile layouts because both share `renderSourceCategoryRow`; the share-image
surface is unaffected.

No console error accompanies it — JSX renders the text silently, which is
why the regression shipped in a release and survived until a reader
sighted it.

## Root cause

One sentence: **two `// story: e06s02 …` note blocks were written in JSX
children position, where `//` is not a comment — it is literal text.**

Mechanism (`src/components/cards/SummaryCard.tsx`):

- Block A sat as a direct child of the header-row
  `<div className="flex items-center justify-between shrink-0 mb-4 …">`.
- Block B sat between the header row's inner closing `</div>` and the
  save/more `<div>`.

In JavaScript/TypeScript source, `//` starts a line comment; inside JSX
children it does not. Only `{/* … */}` (or `{…}` expression containers) are
treated as JSX comments. React therefore compiled both note blocks into
string literals and rendered them at the top of every card produced by
`renderSourceCategoryRow` — all topics, every deck.

## Origin

Commit 9b31f093 (2026-12-03, story e06s02 a11y fix) added the two note
blocks to record the measured rationale for the header-row layout
(`shrink-0` restoring the 115px label; the 16px save/more gap). The author
wrapped the notes in `//` line comments — correct in TS/JS statement
position, invalid in JSX children. First shipped in v1.7.4; still present on
main at 5663314.

## Data-layer exoneration

A read-only prod-DB probe (topics / topic_cards / cards / chapters /
metadata) found **zero** `//story` matches in stored data. The strings exist
only as compiled bundle literals from the JSX source — there is nothing to
strip at runtime, and no sanitizer, normalizer, or backfill is warranted.
(Verified 2026-12-12 as part of the fix card t_ab5fd306.)

## Fix

Convert BOTH blocks to JSX comments `{/* … */}`, note text preserved
verbatim (neither block contains a `*/` sequence, so one wrapping comment
per block is safe; the inner `//` lines are kept as-is so the recorded
rationale reads exactly as written). Nothing else in the file changes — no
className, no layout, no behavior. The diff touches only these two blocks.

```diff
-      // story: e06s02 — this row was `min-w-0` with the default flex-shrink, …
+      {/* story: e06s02 — this row was `min-w-0` with the default flex-shrink, …
       …
-      //   label to its measured 115px and leaves 181px between it and the save/more pair.
+      //   label to its measured 115px and leaves 181px between it and the save/more pair. */}
```

(and the same transformation for the save/more-gap block further down.)

## Verification (RED/GREEN)

- **RED (pre-edit, main 5663314):** `npm run build && grep -o "story: e06s02" dist/assets/*.js | wc -l` → **2** (the two leaked string literals).
- **GREEN (post-edit):** same command → **0** (JSX comments are stripped at compile time and never enter the bundle).
- Targeted render test: `tests/feedDeckSurfaceRender.test.ts` green with isolated DATA_DIR/LOG_DIR.
- Typecheck clean; lint unchanged (0 new findings).
- Regression coverage (a build-artifact or render assertion pinning "no
  `// story` text in Key Takeaways") is deliberately deferred to its own
  card (t_01339a53) — bundling it here would widen this diff beyond the
  comment-only fix. (Coverage landed in t_01339a53: tests/feedDeckSurfaceRender.test.ts —
  no-// metadata render assertions for both layouts, RED-verified against 5663314.)

## Notes

- Baseline lint on main reports 144 errors, all from the untracked
  `.worktrees/backfill-intro-videos/` working-copy tree that `eslint .`
  picks up (`.worktrees/` is not in `.gitignore`). The tracked tree has 0
  lint errors; classification: environmental, untouched by this diff.