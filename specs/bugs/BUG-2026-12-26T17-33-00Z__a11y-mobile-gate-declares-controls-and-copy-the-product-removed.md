# BUG-2026-12-26T17-33-00Z — A11y mobile gate declares controls and copy the product removed; contrast and zoom arms measured the wrong thing

**Date:** 2026-12-26
**Severity:** high
**Priority:** P1
**Scope:** `scripts/a11y-audit.sh` (required controls / surface targets), `scripts/lib/a11y-contrast-page.js`, `scripts/lib/a11y-contrast.mjs`, `scripts/lib/a11y-audit-run.mjs`, `scripts/lib/a11y-drive.mjs`, `riffle-pipeline/src/riffle/deck/validate.py`
**Status:** fixed — 2026-12-27 (Story: t_ae9ef923)
**Story:** t_ae9ef923

## Symptom

CI on `main` was red in two independent ways:

1. The a11y audit failed at 390×844: required controls that no longer
   exist were demanded, a surface target anchored on copy the product
   removed could never resolve, nine intro contrast nodes were
   "unresolved", and the zoom arm reported hit-area floor losses on a
   page whose floors never moved.
2. `ruff check` in `riffle-pipeline` failed on over-long lines in
   `src/riffle/deck/validate.py`.

## Root cause

Stale declarations (gate outlived the product):

- The required-control set still declared `Slide 1 of 8` … `Slide 5 of
  8` dot labels. `FooterProgressHairline` replaced the dot row and
  slide counter, so no probe row can ever carry those labels.
- The `mobile-summary` surface targeted `text:Key Takeaways`. The
  SummaryCard rewrite (3b88a9f6) dropped the takeaways list for the
  next-topic hero, so the anchor could never resolve.

Measurement defects (gate graded the wrong thing):

- The landing scan measured intro contrast before
  `dismissOnboarding` ran, so ink was photographed underneath the
  onboarding overlay.
- `show()` recorded a box before the snap column's smooth scroll
  landed; screenshots photographed the pre-scroll frame.
- The zoom arm compared hit floors across different page populations:
  a driven-end population at 100% against a head-of-feed population at
  200%, text read over the re-triggered onboarding overlay, and hit
  floors read after a travel drive had virtualised the graded slides
  away.

## Fix

- `scripts/a11y-audit.sh`: dropped the five `Slide N of 8` required
  controls; re-anchored `mobile-summary` on the summary card's
  `Up next:` hero button (`[aria-label^='Up next:']`).
- `scripts/lib/a11y-contrast-page.js` / `a11y-contrast.mjs`: added a
  `reveal()` re-scroll + re-settle before every capture attempt, and a
  covered-node check in `show()` that skips (not fails) ink under an
  overlay. The hit test runs before `settle()`: a hit test after
  `settle()` un-finishes finished animations in headless Chrome
  (bisected on the animated-ground fixture), so `settle()` stays the
  last operation before a screenshot.
- `scripts/lib/a11y-audit-run.mjs`: `gradeZoom` now parks at the head
  at 100%, waits for rest, dismisses the re-triggered onboarding
  overlay, and reads text and hit floors before any travel drive; floor
  losses are compared per control label/kind between the two scales at
  the same position.
- `riffle-pipeline/src/riffle/deck/validate.py`: line wraps only.

## Verification

- `npm run a11y:audit` on a fresh server: exit 0 at 390×844 and
  1280×800; all 8 required controls measured at both viewports; intro
  contrast graded from pixels; zoom 200% reports hit-area floors held.
- `tests/a11yGate.test.ts` animated-layer test: 3/3.
- `npm test`: 1275 pass, 1 fail — `tests/feedAuditGate.test.ts`
  "a cited line holds the string the row names", reproduced identically
  on clean base `271992b3`; pre-existing and unrelated to this change.
- `npm run typecheck` clean; `npm run lint` 1 pre-existing warning;
  `uv run --frozen ruff check .` clean.

## Addendum — 2026-12-26 (CI run 52039367319, follow-up)

The land `cc1a18ac` was byte-identical, but CI still failed both jobs:
the deck-pipeline pytest suite had 8 failures masked on the first
attempt by the lint failure, and the mobile contrast oracle still
rejected the `Up next:` ground shot on CI.

### Root causes

- **Deck pytest (8 failures, all pre-existing on base `271992b3`).**
  Four expectations were stale against shipped behavior, verified
  against source before changing any test: `doctor`'s "deck shape
  matches the app" message (`cli.py:197`); the app's card interface
  mirrors all 15 `CARDS` fields exactly (`src/riffle/deck/labels.py`,
  15/15); an emptied chapter falls back to the chapter title
  (`output.py:172`, `repair.py:196-198`); `insert_lookback_sentences`
  is a distinct documented config from `insert_intro_lookback_sentences`
  (`config/default.yaml:33-37`), so a test asserting "nothing invented"
  must zero both. Two fixtures were unrepresentative: the "long card"
  fixture produced 39 words, below the 60-word soft budget
  (`validate.py:593-596`), and the planner-prompt version test pinned
  a substring that `planner.v4.md` wraps across lines.
- **Mobile Up next contrast.** The surface matches the whole hero
  button, but the ink lives in nested spans carrying their own
  `text-white` declarations. `hide()` set `color: transparent` only on
  the matched node; a child's own colour declaration beats an
  inherited value regardless of the parent's `!important`, so every
  ground capture still photographed the ink standing.

### Fix

- `riffle-pipeline/tests/{test_cli,test_output,test_plan,test_repair,
  test_validate}.py`: expectations/fixtures updated to the shipped
  behavior above; no assertion weakened or deleted.
- `riffle-pipeline/src/riffle/prompts/planner.v4.md`: rejection-list
  sentence kept on one line (the only prompt change; behaviour-neutral).
- `scripts/lib/a11y-contrast-page.js`: `hide()`/`restore()` now hide
  and restore the matched element and every descendant, saving each
  inline colour.
- `scripts/lib/a11y-audit-run.mjs`: the required-controls poll scrolls
  missing controls (by exact accessible name) into view before
  re-probing; the hit probe grades the fold only, so polling without
  scrolling could never measure a below-fold pinned-card control
  (pre-existing intermittent miss at 1280×800).

### Verification (follow-up)

- `uv run --frozen pytest -q` (riffle-pipeline/): **568 passed, 1
  skipped**. `ruff check src tests`: clean.
- `npm run a11y:audit` on a fresh server: **exit 0** — 390×844 and
  1280×800, all 8 required controls present, no Up next contrast
  finding, zoom 200% floors held.
