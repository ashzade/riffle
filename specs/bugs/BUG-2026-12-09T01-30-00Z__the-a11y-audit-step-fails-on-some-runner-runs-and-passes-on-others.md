# BUG-2026-12-09T01-30-00Z: the a11y audit step fails on some runner runs and passes on others, for no commit-visible reason

**Date:** 2026-12-09
**Severity:** medium (flaky gate; blocks landing only when it happens to fire)
**Priority:** P2
**Scope:** `.github/workflows/ci.yml` (Accessibility audit step), `scripts/lib/a11y-audit-run.mjs` — the live-feed audit drive; split from `BUG-2026-12-08T19-56-16Z` cause C
**Status:** fixed on `fix/a11y-hide-transition` — root cause verified by exact decode of the runner's own numbers; post-land CI on the audit step is the final proof
**Story:** fix
- **Split from:** `BUG-2026-12-08T19-56-16Z` (causes A and B fixed on `fix-ci-a11y-harness`; this is cause C)

## Observation

The "Accessibility audit" step of `.github/workflows/ci.yml` fails on some runs and passes on others,
each time differently, for no commit-visible reason:

- The headline shape: the `mobile-summary` surface measured **3.69:1** on ground `#cdd2cf` — the ground
  behind the hint was not the white card the baseline assumes (failing run `48230612679`).
- The flagship hint dilution this measured was **already fixed in the product** (the hint no longer renders
  diluted; see the e10 fix history), so the runner's number describes a transient, not current markup.
- **Same-tree split:** run `48149220499` passed the audit and run `48149326789` failed it on commits minutes
  apart with the same tree contents. A commit-dependent failure cannot do that. Run `48223721325` passed
  with no violation line for `mobile-summary` at all.

## Root cause (VERIFIED — decoded from the runner's own numbers)

**The failing ground hex is the failing ink, rendered mid-fade.** `#cdd2cf` = (205, 210, 207). Solving
α·(91, 107, 97) + (1−α)·(255, 255, 255) per channel yields α ≈ 0.30 for all three channels simultaneously
(0.304 → 205.1, 210.0, 207.0 — exact to the 1/255 rounding). The "ground" the audit graded against was the
hint's own ink `#5b6b61` at ~30% opacity over the card white: a frame captured **during** a colour fade,
not a backdrop, not a deck transition.

The chain, link by link:

1. `scripts/a11y-audit.sh:89` — the default target `mobile-summary@390x844=text:Key Takeaways` resolves by
   text to the SummaryCard source anchor (`src/components/cards/SummaryCard.tsx`), which declares
   `transition-colors`: a 150 ms colour transition.
2. `hide()` in `scripts/lib/a11y-contrast-page.js` sets `color: transparent !important` to ghost the glyph
   out of the ground shot. Because the anchor transitions colour, that mutation **animates** instead of
   committing — and `settle()` (finish animations on the timeline + wait two committed frames) ran only
   inside `show()`, never after `hide()`.
3. On a loaded runner the ground shot — two rAFs later — landed mid-fade. Every guard in
   `groundCommitted`/`grade` then passed *correctly*: a mid-fade glyph pixel is a valid ink-over-white
   blend (exactly what cause B's blend-centred window accepts for anti-aliased edges), the off-ink share
   stayed small because only glyph pixels moved, and the declared ink read exactly (`#5b6b61` — the same
   runs graded 15–18px live-feed text with pixel-exact declared ink).
4. `grade()` paired the declared ink with the transient ground → **3.69:1** → exit 2. On an idle machine
   the 150 ms fade finished before the first ground capture → ground = card white → 5.64:1 → pass. Same
   tree, same commit; the capture clock decided.

### The three logged hypotheses, resolved

1. **Settle race on the live feed (deck auto-advance)** — closest, but wrong actor: the mutation between
   the shots was real, yet it was the *harness's own* `hide()` transition, not the carousel. A deck
   transition moves the whole box and the off-ink share guard rejects it (that variant is already caught);
   this one changes only glyph pixels, partially, and slips through every guard.
2. **Font-loading race** — ruled out: the failing runs read declared ink *exactly*, so metrics and paint
   were settled; and the decode pins the ground to a specific alpha of the ink, which no font race produces.
3. **Dev-server / data-seed drift** — ruled out by the same decode: `#cdd2cf` is not "a different card
   behind the hint", it is *this* hint's ink at α ≈ 0.30. No seed drift renders the declared ink as its
   own 30% blend.

## Fix (develop-tdd, 2026-12-09)

`hide()` now commits its own mutation before returning, mirroring what `show()` already does: a
computed-style read forces the recalc that turns the inline change into its transition (a transition that
does not exist yet is invisible to `getAnimations()`), then `settle()` finishes it on the timeline — never
by cancelling with inline styles, per the freeze doctrine. After the fix a pair is either both-live or
both-ghost, never one of each, and `groundCommitted` can only accept a frame the mutation actually
produced. The fade is 150 ms in the product; committing makes the verdict independent of the capture clock.

The original fix sketch (reject a ground that is not card-white, re-capture with bounded retries) was
**not** implemented: it guards one symptom on white-ground surfaces only, while committing the mutation
fixes the class for every transitioning element. The guards stay as they are — they were never wrong;
they were fed a transient.

## Test (RED → GREEN)

- `tests/fixtures/a11yGate.fadingHint.html` — a hint declaring `#5b6b61` on white whose `hide()` fade is
  stretched to 3 s, so the race is deterministic on any machine and any load.
- `tests/a11yHideCommit.test.ts` — measures it through the real oracle (`measureUnresolvedContrast`).
  Unfixed code grades the ghost: **1.09:1** on ground `#617167` — the runner's mechanism at an earlier
  fade phase (ground ≈ the ink itself). Fixed code measures the true **5.64:1** with ground `#ffffff`.
  The expected ratio is derived from the same colour math the oracle performs, not hardcoded.
- Commits on `fix/a11y-hide-transition`: `test(a11y): red — pin the hide-transition ghost (BUG-12-09)`
  then `fix(a11y): commit hide() before the ground shot (BUG-12-09)` (carries the `Bug:` trailer the
  squash-land copies onto main).

## Changelog

- 2026-12-09: logged as cause C of `BUG-2026-12-08T19-56-16Z` during the six-day-red close-out;
  runner-evidence collection plan attached.
- 2026-12-09: investigate-bug complete. Root cause VERIFIED: the failing ground `#cdd2cf` decodes exactly
  as the failing ink `#5b6b61` at α ≈ 0.30 over white; mechanism pinned to `hide()`'s uncommitted
  `transition-colors` fade on the SummaryCard anchor, with every downstream guard passing correctly on a
  transient frame. Hypotheses 2 and 3 ruled out by the decode; hypothesis 1 resolved (right shape, wrong
  actor).
- 2026-12-09: develop-tdd complete on `fix/a11y-hide-transition` — red fixture + test first (deterministic
  ghost, 1.09:1), then the one-hunk fix (commit `hide()` on the timeline). RED re-verified on the rebased
  base after main moved. Post-land CI on the audit step is the final proof.
## Addendum — t_ae9ef923 (2026-12-27): the required-control pass probed only the landing slide

CI run 52121417246 (head `4cdc3052`) failed the Accessibility audit on the desktop viewport:
`required control not measured: View full uncropped image: The Voynich Manuscript — no probe row with
this exact label on the pinned card page`, `8 declared, 1 not measured`, `1 required surface(s) went
ungraded`. A fresh local reproduction (scratch `DATA_DIR`/`LOG_DIR`, `npx tsx server.ts`,
`A11Y_AUDIT_URL=http://127.0.0.1:3000/feed npm run a11y:audit`) confirmed the class locally and
showed the second half of it: at 390x844 the same run reported `Slide 1 of 8` … `Slide 5 of 8` not
measured, while desktop reported the media control measured — i.e. which declarations miss depends on
which slide the pinned deep link lands on, not on the viewport.

Two distinct root causes, both in the harness/declaration, not the product:

1. **The required-control probe read only the initial fold.** `checkRequiredControls` navigated to
   `feed?t=<pinned>&c=0` and polled `hitTargets()` in place. TopicRow virtualises (one slide either
   side of the active index) and the media pane is only on some slides, so a control that exists two
   presses away produced "no probe row" on one run and a measurement on the next — the signature seen
   across runs 52117309433 and 52121417246. Fix: accumulate measured rows across a real `driveFeed`
   traversal of the pinned card (the same accumulate-across-presses shape the degraded pass uses),
   then keep the bounded media-mount poll. A label still counts only from a `measured` probe row.
   A direct probe of the pinned page showed the second half of the mechanism: the hit-area probe
   returns no rows for the media control immediately after `waitForDeck` (the image has not loaded
   yet) and a `measured` row after ~3s at rest, so a traversal that starts before that settle scrolls
   the landing slide away first. The bounded poll therefore runs before the traversal as well as
   after it.
2. **Five declarations described removed UI.** The frozen set (00c2df45, 2026-12-04) declared
   `Slide 1..5 of 8` dot-tablist controls; commit 91753466 (2026-12-21) replaced that tablist with
   `FooterProgressHairline`, a non-operable `progressbar`. No probe row with those labels can exist
   on the shipped card. Fix: remove the five declarations from `A11Y_DEFAULT_REQUIRED_CONTROLS`
   (declaration-to-measured-reality, per the story decision; the media control and the arrow controls
   that the pinned card renders stay declared). Pinned by a new unit test in `tests/a11ySurface.test.ts`.

No gate weakening: no budget increase, no waiver, no deleted control the product still renders. The
press budget is untouched — the traversal reuses the existing `driveFeed` limits and only changes
*what is collected* while driving, not how far the drive goes.

## Addendum — t_ae9ef923 round 3 (2026-12-27): the drive itself discarded the measurement

After the round-2 fix landed (`2e68858e`), CI run 52193834150 was RED again with the identical
signature: desktop 1280x800, `required control not measured: View full uncropped image: The
Voynich Manuscript`. The round-2 traversal did collect across presses, but `collect()` only kept
rows with status `measured`. A media control seen mid-drive while its slide sits off-viewport is
reported `off-viewport`, so the row was discarded; by the post-drive poll the slide had been
virtualised away and `pollMissing` could no longer scroll it into view — it only ever acted on
elements present in the DOM at that moment.

Fix (this round, `scripts/lib/a11y-audit-run.mjs` only): during the drive, when a still-missing
declared label appears in the DOM but only as `off-viewport`/`unmeasurable`, scroll it into view
and re-probe immediately, while the slide is still mounted. Verified in fresh-clone conditions
(no `.env`, no `data/`, `npm ci`, fresh `DATA_DIR`/`LOG_DIR`): three consecutive full audits pass
(exit 0, 8 declared / 8 present at both 390x844 and 1280x800; audit 3 carried one baseline-named
finding in a single viewport but still exited 0 — baseline findings are waived by owner). Preflight
green: typecheck clean, lint 0 errors (2 pre-existing warnings), `npm test` 1634 run / 1631 pass /
0 fail / 3 skipped.
