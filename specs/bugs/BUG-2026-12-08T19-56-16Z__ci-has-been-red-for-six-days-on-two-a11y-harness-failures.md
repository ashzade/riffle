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

## Changelog

- 2026-12-08: logged during the e10s01 landing (fix-or-log ladder — defect discovered but out of
  the story's scope; evidence: run IDs above).