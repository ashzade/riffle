# BUG-2026-12-08T19-56-16Z — CI has been red for six days on two a11y-harness failures

**Date:** 2026-12-08
**Severity:** high
**Priority:** P1
**Status:** open — logged from the e10s01 landing (story itself landed with a green local Preflight); investigation not started
**Scope:** `.github/workflows/ci.yml` (Accessibility audit step), `tests/a11yGate.test.ts`, `scripts/lib/a11y-contrast.mjs`, `scripts/lib/a11y-contrast-page.js` — the headless-browser harness family already touched by `BUG-2026-12-05T07-21-23Z` and `BUG-2026-12-07T21-05-47Z`
**Story:** fix (bug-fix story, one story); discovered while landing e10s01 (hook media parity)

## Symptom

Every CI run since 2026-12-02 has failed — 63 consecutive failures, 0 successes. Two distinct
failure signatures, both in the browser-harness family, neither reproducible locally (this tree is
715 pass / 0 fail twice on the landing machine):

1. **Accessibility audit step fails** (runs 47942432152, 48080464887): the audit harness reports
   `a11y: harness failure — the run did not produce a verdict for every viewport`, after
   `required control not measured: View full uncropped image: … — no probe row with this exact
   label on the pinned card page` at 390x844.
2. **Test-with-coverage-gate step fails** (runs 47911762220, 48144086703): the same 6 tests in
   `tests/a11yGate.test.ts` fail identically on both runs — gradient-ground grading (×2), flagship
   pixel measurement, the frozen animated layer, and the two zoom tests — with
   `the ink shot never showed the settled ink after 5 captures` and `0 box(es) measured` style
   output, i.e. the capture choreography is seeing an unrendered/empty page in the runner.

## Reproduce

- `gh run view 48144086703 --log-failed` (coverage-gate failures) and `gh run view 47942432152`
  (audit-step failure).
- Locally `npm test` is green on the same commits; the failures are runner-environment-dependent
  (GitHub-hosted Linux, software GL / font availability / timing), not tree-dependent.

## Isolate

- The identical 6-test failure set on runs 23h apart (47911762220 → 48144086703) across unrelated
  commits proves the failures are environmental, not caused by any single change.
- The e10s01 diff is entirely server-side (`server/contentPool.ts`, `server/deckPipeline/index.ts`)
  and does not import or touch the a11y harness; its land run reproduces the pre-existing failure
  set exactly.

## Fix

Not planned in this file. Next step per the fix-or-log ladder: `investigate-bug` on the runner
environment difference (likely the same settle/capture race the 12-05 and 12-07 bugs chased, now
manifesting more broadly on CI only), and until then treat `main` CI red as a known-broken gate
with this bug as its owner.

---

## Investigation Findings (investigate-bug, 2026-12-09)

The two-signature framing of the report was wrong: the failure decomposes into **three** causes with
different verification status and different owners. Only the first two keep *every* run red; the third is
intermittent.

### Timeline, read from the runner logs (not inferred)

| When | What |
|------|------|
| run 46677315817, 2026-12-01 | **Last green run.** |
| run 46890796774, commit `e39b96c`, 2026-12-02 | **First red run** — the very commit that *added* these tests. The four contrast-fixture failures are byte-for-byte identical to those six days later (`8.89:1`, `#333b32` on `#cfe7db`, `#8e9997`, `#5d6d63`). They have **never been green on CI**. |
| `5e159dd`, 2026-12-03 | The two zoom tests join the suite — and fail on CI from birth (Cause A). |
| runs 47942432152, 48080464887, 48149326789 | The **audit step** fails, three different ways (Cause C). Every other recent run passes it. |

The runner is **ubuntu-26.04, image 20261129.15.1**, and its logs carry a line the pre-12-02 runs do not:
`no Chrome/Chromium on the runner; installing Playwright Chromium` — the image stopped shipping Chrome, so
both the browser binary and the font stack changed under this harness between 12-01 and 12-02.

### Cause A (VERIFIED — reproduced locally on demand) — the zoom tests can never pass under CI

`tests/a11yZoom.test.ts` `requireBrowser` (lines 39–50) diverges from the rule it claims to copy
(`tests/a11yGate.test.ts` lines 33–39). The gate version probes `findChrome()`; the zoom version probes
*nothing* — under `GITHUB_ACTIONS=true` it falls straight through to `assert.ok(false, "…CI installs a
browser, so skipping there would hide the control")`. Its "synchronous capability probe" is a dead
placeholder (`void execFileAsync`).

Reproduced on macOS, no runner needed:

```bash
GITHUB_ACTIONS=true node --import tsx --test \
  --test-name-pattern="suppresses reader zoom|permits zoom" tests/a11yZoom.test.ts
# both tests fail at requireBrowser (a11yZoom.test.ts:47) — identical to CI
```

This is a code defect, not an environment defect: the tests fail on CI even when a browser exists and the
rest of the suite drives it fine.

### Cause B (mechanism verified; one sub-factor left to pin on a runner) — the pixel assertions are calibrated to the dev machine's rasterizer

The four contrast-fixture failures (tests 6, 7, 10, 15) are **not** a recurrence of the 12-05/12-07 timing
races. Four independent lines of evidence:

1. **Deterministic across days and commits.** `#333b32`, `#8e9997`, `#5d6d63`, `8.89:1` appear in every run
   from 12-02 through 12-08 on unrelated commits. A load race does not repeat to the hex digit.
2. **Size-dependent, not colorimetric.** In the *same* runner runs, the live feed's 15–18px text scores its
   declared ink exactly (`#10231a` at 15.07:1, `#5b6b61` at 5.10:1). A color-profile or screenshot-transport
   shift would move those pixels too. Only the **11px** fixture text fails — and all four failing fixtures
   set `font-size: 11px`.
3. **Coverage arithmetic.** Test 6/7's fixture declares opaque `#10231A` on ground `#cfe7db`. The runner
   measures `#333b32` — an **≈82%-covered glyph pixel**. The runner's rasterizer produced *no* pixel within
   the ±48 purity window of the declared ink, so `inkCommitted` correctly refuses to commit (the 12-07 fix
   working as designed) and `grade()` falls back to the core pixel. macOS produces fully-covered 11px
   pixels, so the same code passes here.
4. **Blend-fringe signature on the alpha fixture.** The oklab flagship fixture (explicit monospace, white
   card) measures 2.94 against an expected 3.02, pixel delta `(2,2,7)` — B-channel-dominant, the classic
   subpixel/LCD anti-aliasing fringe, compounded by coverage < 100% under Linux freetype rasterization.

**Verified statement:** on the runner's renderer, 11px text does not contain a fully-covered (or even ±48-close)
glyph pixel, so the fixtures' exact-pixel expectations and the ±48 ink-commitment window are rasterizer
assumptions, not renderer-independent facts. **Open sub-factor** (a fix-branch diagnostic pins it): font
fallback vs hinting vs LCD-text vs `headless_shell`-vs-`chrome` binary choice inside `findChrome()`'s bundle
probe.

Local control, re-run 2026-12-09: all four fixture tests **pass on macOS** (4/4, `tests/a11yGate.test.ts`).

### Cause C (SEPARATE — intermittent audit-step flakiness, needs its own runner-evidence pass)

The audit step failed on 3 of the last ~15 runs, in three *different* ways: a required-control label with no
probe row (`View full uncropped image: The Voynich Manuscript`), a `mobile-summary` contrast finding
(3.69:1, ink `#5b6b61` on ground `#cdd2cf` — a ground sampled from *behind* the card, though the baseline
records the `/70` dilution as removed from the product), and stale baseline rows (`nested-interactive` not
reported). Decisive: two commits minutes apart (`42798fd` green audit / `c16a9b7` red audit) **split** on the
same tree — the failure is run-dependent live-page measurement flakiness on the runner, a different defect
from A and B. **File it as its own BUG** so this story stays scoped; its fix needs runner-side evidence
(probe dumps) before a root cause can be claimed.

## Plan (TDD — for develop-tdd on a fix branch)

**Story:** fix Cause A + Cause B (the six persistent test-step failures). Cause C gets its own bug file.

**Cycle 1 — Cause A (RED already reproduced above):**
- RED: `GITHUB_ACTIONS=true` + a browser present → tests 48/49 fail at `requireBrowser` (shown above).
- GREEN: make `a11yZoom.test.ts` probe like `a11yGate.test.ts` — extract the probe rule into one shared test
  helper (named export, both files import it) so the copies cannot diverge again. Unit-pin the helper:
  present-browser+CI → true; absent-browser+CI → assert-fail; absent-browser+local → skip.
- GUARD: one import site is the guard — delete the local copy.

**Cycle 2 — Cause B (renderer-independent grading):**
- RECOMMENDED SHAPE: stop asserting exact measured ink where CSS already *declares* it. When the computed
  style yields an opaque `color`, grade `contrast(declared ink, measured ground)`; when the ink carries
  alpha, grade the blend of declared ink over the measured ground. Painted pixels remain the source of the
  **ground** (the oracle's whole point is isolating the ground under a gradient) — only the ink side stops
  depending on glyph coverage. Keep `inkCommitted`'s refusal for genuinely uncommitted regions, but score
  purity against the *declared* color instead of a ±48 pixel window.
- RED (locally reproducible, no Linux needed): a new test drives the page module's `grade()` over a
  synthetic shot pair with **no fully-covered ink pixel** (a solid `#333b32` box on `#cfe7db`) and asserts
  the reported ratio matches the declared ink's ratio, not the fringe's `8.89:1`. Today red; green on any
  rasterizer after the fix.
- Then re-point the four fixture tests' expectations at declared-vs-ground semantics; the fixtures keep
  proving "graded from painted pixels, not skipped" — the ground half is still measured.
- ALTERNATIVES REJECTED: pinning runner launch flags + fonts (shrinks variance, keeps exact-pixel tests
  brittle); widening tolerances (weakens the gate's teeth — the 12-07 lesson).
- VERIFY: full Preflight locally, then the runner itself — the four fixtures must go green on the next push
  to `main`. A fix that is only green on macOS has not fixed this bug.

**After landing:** file the Cause C bug (audit-step flakiness) with the runner-evidence plan, and watch one
full CI cycle. If CI stays red on the audit step, that is Cause C — not a failed fix of this one.

## Changelog

- 2026-12-08: logged during the e10s01 landing (fix-or-log ladder — defect discovered but out of
  the story's scope; evidence: run IDs above).
- 2026-12-09: investigate-bug pass. Split into three causes: A (zoom `requireBrowser` fails unconditionally
  under CI — verified locally), B (11px pixel assertions calibrated to the dev rasterizer; runner produces
  no covered glyph pixels — mechanism verified from runner logs + local 4/4 green control), C (intermittent
  audit-step flakiness — separate defect, needs its own bug + runner evidence). TDD plan attached.
- 2026-12-09: develop-tdd complete on `fix-ci-a11y-harness`. A: `tests/browserGate.ts` — one
  browser-capability probe, both suites import it; `GITHUB_ACTIONS=true` zoom run 2/2 green (was 0/2 on
  every CI run). B: `scripts/lib/a11y-contrast-page.js` grades from the declared paint — `resolvePaint()`
  solves any parseable CSS colour (oklab included) via black/white canvas composites; windows centre on
  the declared blend over each pixel's measured ground; `inkCommitted` verifies via the per-channel blend
  interval (opaque collapses to the exact old window). `tests/a11yOracleCoverage.test.ts` reproduces the
  runner's 8.92:1 defect with synthetic no-pure-pixel shots and pins renderer-independence; the four
  fixture tests pass with **unchanged** expectations — the proof. Preflight 726/0-fail. C: filed as
  BUG-2026-12-09T01-30-00Z. Post-land CI on this branch is the final proof for B.