# BUG-2026-11-27T17-40-00Z: the attribution fixture trusts a 60 ms sleep, and the land gate caught it

**Story:** e03s03 — the attribution fixture's fixed sleeps.
**Status:** fixed-in-branch
**Found by:** `land-branch.sh` pre-land verification on e03s03 — `npm test` returned
`462 pass / 1 fail`, the failure in `tests/mediaAttributionContract.test.ts`, a suite this branch
does not touch.
**Component:** `tests/fixtures/attributionContract.entry.tsx` — `__e03s02Open()` / `__e03s02Swap()`
**Severity:** high for the test signal (a green-looking harness can report a blank sheet); no
production impact.
**Status:** fixed on `fix/e03s03-report-affordance-clarity`, three commits after the red gate.

## Symptom

```
✖ the badge credits the asset actually displayed on the lead-poster rung
  + actual   ''
  - expected 'CC BY-SA 4.0: Antikythera mechanism, image by E. Person'
```

Three local `npm test` runs before the land were green, and three after were green. The failure
appeared once, under the land script, and it pointed at an assertion about attribution while the
branch was about report copy.

## Root cause

`__e03s02Open()` drove the sheet with fixed sleeps:

```ts
info.click();
await tick(60);                       // hope the sheet has committed
const panel = findPanel(section);
const details = panel ? … : undefined; // undefined if the commit missed → never clicked
if (details) { details.click(); await tick(60); }  // hope the raw line painted
```

Clicking the sheet trigger and expanding *Details* are two React commits. If either has not landed
when the sleep ends, `panel` is `undefined` so the Details click is silently skipped — `if (details)`
swallows it — and `__e03s02Read()` then returns `raw: ''` because the second paragraph does not
exist. The `opened === 6` check could not see this: it counted `[data-attribution-run]` sections,
which are present whether or not a single sheet opened. So the harness reported success and the
failure surfaced four frames later as an empty string on a production-looking assertion.

The trigger on this machine was contention: 83 leaked headless-Chromium processes (11 profiles, the
oldest ~24 h) from earlier runs that were killed by a wall-clock `timeout` before their `after()`
hook could `killChrome()`, plus up to nine test files running in parallel on 10 cores. With those
reaped, the same runs are green repeatedly.

## Why it is real and not "flaky, ignore it"

Reproduced deterministically by removing the render the sleep is standing in for — patch the
fixture so the Details click never happens, and run both versions of the harness:

| Harness | Result |
|---|---|
| Before (fixed `tick(60)`) | `2 pass / 2 fail`, and the message is `actual: '' vs expected: 'CC BY-SA 4.0: …'` — the land-gate signature exactly |
| After (polling) | all four scenarios fail through the hook: `every mounted run should have its sheet open, Details expanded, and raw attribution painted`, after waiting the full budget (31.7 s) |

Same fault, different report. The old harness turned a broken *fixture* into a suspected product
defect; the new one says which.

## Fix

`tests/fixtures/attributionContract.entry.tsx` now polls for the state it is about to read — the
same `settle()` / `settleFor()` pattern `reportContract.entry.tsx` already used:

- open the sheet, then `settleFor(() => findPanel(section))`;
- find the Details toggle with `settleFor(…, 2000)` (bounded, because a run with no raw line has no
  toggle to wait for) and click it;
- `settle(() => sheetIsReadable(section))` before counting the run;
- `__e03s02Open()` returns the number of runs that reached a readable state, so `opened === 6`
  means what the test now says it means;
- `__e03s02Swap()` waits for the swapped credit to appear instead of sleeping 120 ms — which also
  cut that scenario from 122 ms to 28 ms.

## Residual, not fixed here

Interrupted browser suites still leak Chromium, because a SIGKILL'd harness never reaches `after()`.
`killChrome()` already kills the process *group* (`detached: true` + `process.kill(-pid)`), so a
killed *test* leaks only its own browser; the accumulating 11 profiles came from repeated killed
runs. A `pretest` sweep of stale `riffle-cdp-profile-*` would make the machine self-cleaning, but it
is environment hygiene rather than a defect in the suite, and it belongs to whoever next touches the
browser harness.
