# BUG-2026-12-01T20-00-00Z — the contrast oracle measured an animation frame and called it ink

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `scripts/lib/a11y-contrast-page.js` (two-shot measurement), `scripts/lib/a11y-contrast.mjs` (choreography)
**Status:** fixed — the page is brought to a settled frame before either shot; both directions asserted by `tests/fixtures/a11yGate.animatedGround.html`
**Story:** e05s02 (found while fixing BUG-2026-12-01T16-00-00Z)
**Anchors:** `specs/adr/ADR-0001-accessibility-posture.md`, `specs/verifications/A11Y_BASELINE.md`

## Symptom

Once the drive phase actually reached below the fold on a phone (`BUG-2026-12-01T16-00-00Z`), the gate
reported two contrast violations that the reader does not have:

```
a11y: 390x844 — findings present: color-contrast (serious) — 2 node(s)
      .text-\[44px\] — measured 1.12:1 (floor 3:1) — ink #e7e9e0 on ground #f7f5ee across 3889 glyph pixel(s)
      .overflow-y-scroll > … > .mt-1\.5… — measured 1.13:1 (floor 4.5:1) — ink #e6e8df on ground #f7f5ee
```

Both "inks" are suspicious in the same way. `#10231A` is the declared colour of the `.text-[44px]` headline,
and `#e6e8df` is the *first stop of `.riffle-skeleton-shimmer`* (`src/index.css:126`) — a gradient stop, not
a colour any glyph in this product is ever painted with.

## Root cause

The oracle's whole method is a pair of screenshots around one DOM mutation: shoot, set the node's `color`
to `transparent`, shoot again, and treat the pixels that differ as the ink. That is only sound if nothing
else in the frame changed between the two captures. Two things were changing:

1. **A layer crossing the box.** The loading slide paints `.riffle-skeleton-shimmer` — `animation:
   riffleShimmer 1.4s linear infinite` — inside the same box as real text. Between the two shots the sweep
   has moved, so a band of pixels differs that has nothing to do with the glyphs, and the sampler picks the
   largest luminance difference in the region: the sweep's own edge.
2. **The node's own arrival transition.** Copy that fades in was sampled mid-fade. At ~12% opacity, ink
   `#5B6B61` over `#F7F5EE` composites to about `#E6E8DF`, which is exactly the ratio the gate printed. The
   settled text clears AA at 5.17:1.

Neither is a page defect. Both are the gate taking a measurement that depends on a wall clock, which means
the same commit grades differently on two runs — and a number that moves between runs cannot be compared
against a baseline row that records one.

## Fix

`window.__A11Y_ORACLE__.show()` calls `settle()` before it reads the box, so every measurement is taken on a
frame that will not move:

- finite animations and transitions are **finished** (`anim.finish()`) — contrast is a property of the state
  the reader settles into, not of the transition to it;
- infinite animations have no end state, so they are **paused** where they stand (`anim.pause()`), which is
  all the two-shot method needs: the pair now agrees with itself.

The refusal path is unchanged and stays honest: a node that cannot be measured is reported unresolved and
fails the run, rather than being assigned a ratio.

## Evidence

| Check | Result |
|-------|--------|
| Fixture, before the fix | arriving copy measured `ink #6a786e … 4.19:1` — a violation of text declared `#5B6B61` |
| Fixture, after the fix | `ink #10231a … 14.85:1` and `ink #5b6b61 … 5.10:1` |
| Repeat determinism | two consecutive runs printed identical ratios and identical ink for both surfaces |
| Live app, 390x844 | the two phantom violations are gone; `mobile-summary` measured `#5b6b61` at `5.17:1` |
| Gate suite | `tests/a11yGate.test.ts` — 24 pass, 0 fail |

`tests/fixtures/a11yGate.animatedGround.html` carries both halves — a sweep crossing a box, and copy that
animates its own opacity — and the test asserts the measured ink equals the declared colour, so a regression
here fails loudly instead of quietly inventing findings.

## Related

- BUG-2026-12-01T16-00-00Z — the mobile coverage gap that exposed this; this defect was invisible while
  nothing below the fold was ever measured.
