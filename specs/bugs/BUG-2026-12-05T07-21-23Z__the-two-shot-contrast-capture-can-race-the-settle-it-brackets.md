# BUG-2026-12-05T07-21-23Z — the two-shot contrast capture can race the settle it brackets

**Date:** 2026-12-05
**Severity:** medium
**Priority:** P2
**Status:** fixed — `capture` waits for a committed frame before each screenshot; 6/6 induced-load runs and 31/31 of `a11yGate.test.ts` under load, green
**Scope:** `scripts/lib/a11y-contrast.mjs` (the oracle choreography), surfaced by `tests/a11yGate.test.ts`
**Story:** e05s02 (the contrast oracle, `e39b96c`); discovered during e07 slice preflight
**anchors:** `scripts/lib/a11y-contrast.mjs:29` (`capture`), `:73-80` (show → ink shot → hide → ground shot), `scripts/lib/a11y-contrast-page.js:130-146` (`settle`), `scripts/lib/headless-browser.mjs:383-386` (`evaluate`, `awaitPromise: true`), `tests/a11yGate.test.ts:532-558` (the frozen-layer test), `tests/fixtures/a11yGate.animatedGround.html` (the 10s `arrive` fade)

## Symptom

Preflight for the e07 keyboard-parity slice (specs-only branch `docs/slice-e07-keyboard-parity`,
commits `ab2dc6a`+`0d0e0ed`) went red in `land-branch.sh`'s verification suite: 602 tests, 597 pass,
**1 fail** —

```
✖ an animated layer under the ink is frozen, so the pair of shots measures glyphs (9302.382ms)
  AssertionError: the fading copy was measured mid-transition, not settled:
  … .arriving measured 4.95:1 (floor 4.5:1), ink #5d6d63 on ground #f3f4ec
```

The test asserts the frozen fade settles to its declared ink `#5b6b61`; the sweep reported `#5d6d63`
instead. The suite duration was 731s (serial, `--test-concurrency=0`) on a machine also running the
dev server — heavy CPU contention.

## Reproduce

Not deterministic in isolation; load-dependent. Observed rates:

- isolated single-test runs (`--test-name-pattern`): 1 fail in 8 runs (≈12%)
- full serial suite under load (the preflight above): 1 fail in 1 run

```
DATA_DIR=/tmp/riffle-test-data LOG_DIR=/tmp/riffle-test-logs \
  node --import tsx --test --test-name-pattern="an animated layer under the ink is frozen" \
  tests/a11yGate.test.ts
```

## Isolate

The oracle's method is a pair of screenshots bracketing one DOM mutation
(`show → capture → hide → capture`). `show()` calls `settle()`
(`a11y-contrast-page.js:130-146`), which finishes finite animations and pauses infinite ones **on the
main thread**, then returns the box. The runner immediately issues `Page.captureScreenshot`.

Nothing guarantees a compositor frame is committed between the mutation and the shot:

- `finish()` updates the animation timeline; the surface updates on the next composite.
- `Page.captureScreenshot` captures the last committed surface — it does not wait for the mutation
  to be painted.
- Under CPU contention the renderer's frame production and rasterization lag the main thread, so the
  shot can capture a frame that predates the settle — the glyph at whatever opacity the fade had
  reached at that instant.

The measured colour confirms it: `#5d6d63` over `#f3f4ec` solves to ≈98.6% opacity of `#5b6b61`
(per-channel α ≈ 0.985–0.987) — a fade frame taken near the end of the 10s `arrive` animation, i.e.
the ink shot described a pre-settle (or partially rasterized) frame, not the settled state the test
exists to demand. The gate's own verdict was still `clean` (4.95:1 clears the 4.5 floor); only the
test's exact-settled-colour assertion caught it — which is the assertion's job: a mid-transition
measurement is precisely the defect class the freeze was written for (BUG-2026-12-01T16-00-00Z).

The same race brackets the **ground** shot: `hide()` mutates, then `capture` runs with no frame
guarantee. A pre-hide ground frame would collapse the delta and misfile the pair as "nothing
changed" — a different failure shape, same cause.

## Hypothesis and verification plan

**Hypothesis:** awaiting one committed compositor frame between each mutation and its capture
removes the race; the settled ink is then measured deterministically.

**Verification:**

1. With the fix, run the single test N times **under induced load** (parallel CPU burners to mimic
   the serial-suite contention) — expect 0 failures; without the fix the same protocol produced the
   failures above.
2. Full `tests/a11yGate.test.ts` green (the other nine tests ride the same `capture` path).
3. `npm run typecheck`, `npm run lint`, and the full suite via `land-branch.sh` preflight.

## Fix approach

In `scripts/lib/a11y-contrast.mjs`, make `capture` wait for two animation frames before
`Page.captureScreenshot`: the first rAF schedules after the mutation, the second resolves after one
full committed paint of it. `mod.evaluate` already uses `awaitPromise: true`
(`headless-browser.mjs:386`), so a page-side promise resolves without transport changes. The wait
covers both shots because both go through the same `capture` wrapper. A page that never paints fails
loudly through the existing 60s `evaluate` ceiling and the `unresolved` shape — never silently.

## Fix

`scripts/lib/a11y-contrast.mjs`: `capture(mod, cdp)` now awaits `frame(mod, cdp)` — a page-side
`requestAnimationFrame` nested once — before `Page.captureScreenshot`, for both the ink and the ground
shot. Two rAFs guarantee one full committed paint of the mutation the shot brackets. `mod.evaluate`
already awaits promises (`awaitPromise: true`), so no transport change was needed. Verified:
6/6 induced-load single-test runs (4 CPU burners; control protocol flaked ≈12% and failed the
preflight without the fix) and 31/31 of the full `a11yGate.test.ts` under the same load.