# Story e09.2 — The gate sees movement the reader cannot ask for, and can be failed on purpose

**type:** dev
**risk:** P2
**context:** infra
**bcps:** 1
**spec:** `e09s02-motion-gate.md`
**tasks:** `e09s02-tasks.yaml`
**epic:** e09 · **delta:** ADDED · **depends_on:** e09s01

## 1. Business narrative

Epic exit criterion 3 is "With reduced motion enabled, no surface in the reader path animates —
asserted against the rendered page, not inspected in source." e09s01 removes the mechanisms;
nothing yet *proves* the rendered page obeys. The defect class this epic exists to close is a gate
that cannot fail: three mechanisms asked the question, the two most prominent entrances answered
none of them, and no run ever noticed.

The instrument exists to be extended rather than built. `scripts/a11y-audit.sh` already launches a
real Chromium through `scripts/lib/headless-browser.mjs`, already grades probes beside axe
(contrast, hit-area), and e06s02 proved the wiring pattern — a probe-shaped finding that reaches
the verdict, the baseline, and the exit code. What is new is the emulation: CDP
`Emulation.setEmulatedMedia` with `prefers-reduced-motion: reduce`, which no current script calls
(`grep` finds no `emulate`/`setEmulatedMedia` anywhere in `scripts/`).

## 5. Scope discipline (the sequencing note)

The epic's `sequencing_note` binds this story: computed `animation-name`/`transition-property`
inspection under emulated reduce, **not** frame sampling. A story that needs real frames is
mis-scoped and splits out rather than being silently absorbed. Task 1's verify enforces this
mechanically: the probe file may not contain `requestAnimationFrame`.

## 6. Constraints and alternative flows

- Reuse `scan_viewport`'s resolver so the gate cannot check one browser path and launch another.
- The graded line comes from the probe's own return value, never from `A11Y_AUDIT_PASS_REPORT` —
  the e06s02 task 3 trap applies verbatim: a non-axe id fed through the axe reporter prints
  "0 node(s) in scope" and exits 0 while nothing was measured.
- If the emulation cannot be confirmed applied (re-read the media state in-page before grading),
  the run fails as harness failure, exit 1 — never a vacuous pass.
- Mutation proof runs through a new `A11Y_MOTION_MUTATION=1` env switch on `a11y-audit.sh`,
  mirroring e06s01's `A11Y_AUDIT_FAIL_IMAGE_URLS` pattern; `data/` is never hand-edited.
- No new dependency: axe-core, Chromium, and the CDP plumbing already exist.

## Requirements

- **R1 [ADDED].** Given `scripts/lib/motion-page.js`, then it enumerates every reader-path element
  whose computed `animation-name` is not `none` or `transition-property` is not `none`, reports each
  with its label chain, and returns the inspected count. No `requestAnimationFrame`.
- **R2 [ADDED].** Given the audit run with reduced motion emulated, then it prints one line in the
  shape `motion: N surface(s) inspected, X animating under reduce`, and the line's numbers come from
  the probe's return value.
- **R3 [ADDED].** Given e09s01's seam in place, then the run is green (exit 0) with the inspected
  count greater than zero. A gate that measured nothing exits 1.
- **R4 [ADDED].** Given the mutation fixture (one animated element with no convention class), then
  the run is red naming that surface — proven by executing `A11Y_MOTION_MUTATION=1 npm run
  a11y:audit` and asserting non-zero exit, in the task's verify, not in prose.
- **R5 [ADDED].** Given the emulation stripped, then the run fails as harness failure (exit 1),
  never as a vacuous pass.

## 17. Acceptance Criteria

AC1 is R1. AC2+AC3 are R2+R3 (task 2's verify chains the audit exit code with the graded-line
grep — a red audit cannot verify green). AC4 is R4 (task 3's verify executes the mutation run and
asserts the exit). AC5 is R5 (the harness-failure arm of task 3's evidence, per the e01s01
negative-test discipline).

## Implementation Steps

1. Write `scripts/lib/motion-page.js` beside `a11y-contrast-page.js` and
   `a11y-hit-targets-page.js`: enumerate reader-path elements with non-`none` computed
   `animation-name` or `transition-property`, label each with the hit-target probe's `label()`
   convention, return the count.
   → verify: `bash -c 'test -f scripts/lib/motion-page.js && grep -q "getComputedStyle" scripts/lib/motion-page.js && ! grep -q "requestAnimationFrame" scripts/lib/motion-page.js'`
2. Wire the probe into `scripts/a11y-audit.sh` under CDP `Emulation.setEmulatedMedia` (prefers-
   reduced-motion: reduce) for the motion pass, reusing `scan_viewport`'s resolver. Print the
   graded line from the probe's return value. Confirm the emulation applied in-page before
   grading; on failure exit 1.
   → verify: `bash -c 'npm run a11y:audit >/tmp/e09s02.wire.audit 2>&1 && grep -qE "motion: [1-9][0-9]* surface\\(s\\) inspected" /tmp/e09s02.wire.audit'`
3. Build `tests/fixtures/motionUnguarded.html` (one animated element, no convention class), add
   the `A11Y_MOTION_MUTATION=1` switch to `a11y-audit.sh`, and prove the gate bites: mutated run
   exits non-zero naming the surface; emulation-stripped run exits 1.
   → verify: `bash -c 'test -f tests/fixtures/motionUnguarded.html && grep -q "animation" tests/fixtures/motionUnguarded.html && { A11Y_MOTION_MUTATION=1 npm run a11y:audit >/tmp/e09s02.mutation.audit 2>&1; rc=$?; test $rc -ne 0 && grep -qi "motion" /tmp/e09s02.mutation.audit; }'`

## Verification Script (Step-by-Step)

1. With e09s01 landed, run `npm run a11y:audit`; confirm exit 0 and the graded line
   `motion: N surface(s) inspected, 0 animating under reduce` with N greater than zero.
2. Run `A11Y_MOTION_MUTATION=1 npm run a11y:audit`; confirm exit non-zero and the finding names
   the unguarded fixture surface.
3. Disable the emulation (temporarily comment the `setEmulatedMedia` call on a scratch copy);
   confirm exit 1 with a harness-failure message, not a pass.
4. `npm test` stays green; the new fixture does not require a dev server hand-edit.

## Out of scope

Frame sampling / animation-duration measurement, motion grading of surfaces outside the reader
path, and any change to the axe pass itself.

## Risks

- **The probe may see zero surfaces if the drive never mounts an animated component.** The
  inspected count is graded, not assumed: zero means exit 1. Detect early by running the probe
  against the built app before wiring the verdict.
- **Emulation may apply per-target, not per-page.** `Emulation.setEmulatedMedia` applies to the
  page's rendering; the in-page confirmation re-read (task 2) is the guard against a silent no-op.
- **The graded-line format is a contract.** The verify greps `motion: [1-9]…`; any format change
  in the acceptance prose versus the implementation must reconcile before the verify runs (the
  critic pass caught exactly this mismatch at slicing; the tasks file is now the single source).

## Status

- done: 2026-12-05 — all 3 tasks executed and green in the e45s06 ledger (evidence in
  e09s02-tasks.yaml). The gate inspects 378 surfaces at 390x844 and 481 at 1280x800
  under emulated reduce, 0 animating; the mutation fixture reddens the run (exit 2,
  naming the unguarded surface in both viewports); the emulation-stripped run fails
  as harness failure (exit 1), never as a vacuous pass. Exit criterion 3 of epic e09
  — "no surface in the reader path animates under reduced motion, asserted against
  the rendered page" — is now proven by the gate, not inspected in source.
- blocked by: e09s01 (the seam must exist before the gate can grade it) — satisfied