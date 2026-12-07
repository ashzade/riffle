# BUG-2026-12-07T21-05-47Z — the a11y oracle measured whatever the compositor had committed, not the settled surface

**Date:** 2026-12-07
**Severity:** medium
**Priority:** P2
**Status:** fixed — every shot is now verified against the settled state it claims to describe before it is graded; 6/6 induced-load runs of the frozen-layer test and 31/31 of `a11yGate.test.ts` under load, green
**Scope:** `scripts/lib/a11y-contrast.mjs` (capture choreography), `scripts/lib/a11y-contrast-page.js` (oracle in-page module), surfaced by `tests/a11yGate.test.ts`
**Story:** fix (bug-fix story, one story); recurrence of `BUG-2026-12-05T07-21-23Z`
**anchors:** `scripts/lib/a11y-contrast.mjs:54` (`CAPTURE_ATTEMPTS`), `:61` (`captureVerified` re-capture loop), `:112`/`:122` (verified ink/ground capture), `scripts/lib/a11y-contrast-page.js:240` (`inkCommitted`), `:264` (`groundCommitted`), `:326` (purity-based core selection), `tests/a11yGate.test.ts:538` (the frozen-layer test), `tests/fixtures/a11yGate.animatedGround.html` (the 10s `arrive` fade under a sweep)

## Symptom

The frozen-layer test failed under induced CPU load with the exact signature that
`BUG-2026-12-05T07-21-23Z` was written to eliminate:

```
✖ an animated layer under the ink is frozen, so the pair of shots measures glyphs
  AssertionError: the fading copy was measured mid-transition, not settled:
  … .arriving measured 4.95:1 (floor 4.5:1), ink #5d6d63 on ground #f3f4ec
```

`#5d6d63` is a 98.6%-coverage anti-aliased pixel of the declared ink `#5b6b61` — not the settled glyph
pixel the test demands. The 12-05 fix (a double `requestAnimationFrame` wait before each
`Page.captureScreenshot`) is still in place and still not sufficient: under load the renderer commits
frames *after* rAF callbacks fire, so a two-rAF wait can still hand the shooter a pre-settle surface.
The failure is load-dependent, and the colour it produces is indistinguishable from the 12-05 bug —
which is why this bug is recorded as a recurrence rather than a variant.

## Isolate

Two independent defects, found by instrumenting the pixels of the frozen surface:

1. **The capture trusts the clock, not the surface.** `show() → settle()` mutates the timeline on the
   main thread; nothing observes whether the mutation reached the compositor before the screenshot.
   `Page.captureScreenshot` captures the last committed surface, and under contention that surface can
   predate the settle. A wait-based fix cannot close this: rAF fires on frame *start*, commit happens
   after, and the gap widens with CPU contention.

2. **`grade()`'s core selection could prefer an AA fringe pixel.** The core was "the changed pixel
   furthest from its own ground". Under load the paused sweep freezes at a different phase per run, so
   the ground under the glyph is not uniform. A 98.6%-coverage fringe pixel over the gradient's bright
   stop has a larger luminance distance to its ground than a fully covered glyph pixel over the dark
   stop, and wins the max — reporting `#5d6d63` where the settled ink exists in the same box. This
   defect predates the recurrence and was reproducible on `main` without induced load.

An intermediate attempt — freezing animations by pinning inline `!important` styles and cancelling the
animations — was tried and **rejected**: compositing order follows the animation. The fixture's fading
paragraph animates opacity, so Chromium paints it in a composited layer *above* the opaque
absolutely-positioned sweep; cancelling the animation drops it back to in-flow painting *below* the
sweep, and the settled ink disappears from the shot entirely (`inkCommitted` found 0 matching pixels
where the timeline-freeze found 112). A freeze that changes what the reader sees is worse than no
freeze. The fix verifies shots instead of forcing them.

## Fix

The oracle now treats a screenshot as a claim, not a fact:

- **Post-capture verification with bounded re-capture** (`a11y-contrast.mjs`): every shot is checked
  against the state it must describe before it is used, and re-taken (bounded by
  `CAPTURE_ATTEMPTS = 5`, each attempt re-waiting for committed frames) when it is stale. The ink shot
  must contain the settled ink (`inkCommitted`); the ground shot must show the ink gone
  (`groundCommitted`). A shot that never verifies fails the node with a reason — the instrument abstains
  rather than guessing, per its charter.
- **Tolerance parity** (`INK_COMMIT_MAX = INK_DECLARED_MAX`): the verification accepts exactly the
  pixels `grade()` would grade. A stricter bound refused shots the grader could have graded — ink
  painted at partial alpha (70% of `#5B6B61` over a light ground sits ≈37/channel from the declared
  colour) never "commits" under a ±12 bound, and the node was reported unmeasured.
- **Purity-based core selection** (`grade()`): when the declared colour is known, the core is the
  changed pixel *closest* to it (luminance distance breaks ties) — the purest committed ink, not the
  pixel whose local ground happens to be brightest. Without a declared colour the furthest-from-ground
  fallback stands.
- **The freeze stays on the timeline** (`settle()`): pause()/finish() semantics unchanged, including the
  compositing order they produce. The verification loop — not a forced style — is what makes the pair
  of shots describe the settled surface.

## Verify

- 6/6 isolated runs of the frozen-layer test under induced load (four `yes` processes competing for
  CPU): `node --import tsx --test --test-name-pattern="an animated layer under the ink is frozen"
  tests/a11yGate.test.ts`
- 31/31 of `tests/a11yGate.test.ts` under the same load.
- Preflight green: typecheck, lint (0 errors), `npm test` — 705 pass / 0 fail.

## Follow-ups

- None required. The recurrence pattern is worth remembering: any oracle that reads a screenshot must
  verify the surface it reads, because frame commitment is scheduler-dependent and no clock-based wait
  is a proof.