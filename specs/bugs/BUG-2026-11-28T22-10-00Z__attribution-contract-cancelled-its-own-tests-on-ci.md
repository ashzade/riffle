# BUG-2026-11-28T22-10-00Z — the attribution contract cancelled its own tests on CI

**Story:** e03s02 — the attribution contract cancelled in CI.
**Status:** fixed at 71f8a2f (main), CI run 46195902296 green
**Severity:** high — four assertions silently stopped running, and the file's previous fix caused it
**Related:** BUG-2026-11-28T19-05-00Z (a cancelled test was not a failure), BUG-2026-11-27T17-40-00Z (fixed sleeps)

## Symptom

CI run 46193479285 — a **docs-only** commit — failed `Test with coverage gate` with:

```
not ok 1 - attribution contract (e03s02)
  failureType: 'cancelledByParent'
  error: 'test did not finish before its parent and was cancelled'
tally guard: 4 test(s) were cancelled; their assertions never ran
```

Locally the same file passed with CI clocks forced on (`GITHUB_ACTIONS=true`), in ~1ms per test. Nothing
in the commit touched the test.

## Root cause

Two numbers in two files described the same budget, with nothing relating them:

- `tests/mediaAttributionContract.test.ts` passed `{ timeout: 45_000 + 4 * 30_000 }` — **165s** — to
  `describe`. That ceiling covers the `before` hook, four tests, *and* teardown, because node's suite
  timeout spans the parent's whole execution.
- `tests/fixtures/attributionContract.entry.tsx` polled six mounted runs against `SETTLE_MS = 30_000`
  and `DETAILS_MS = 10_000` under `?slow=1` — a worst case of **~420s** of waiting, plus mount.

`?slow=1` was added by the *previous* flake fix for this same file, which widened the fixture's clocks and
left the hand-summed 165s alone. So the fix for "the fixture times out on CI" produced "the suite is
cancelled before the fixture can time out." The runner's cancellation arrives before the fixture's own
diagnostic, which is why the report named no offending run.

The reason this was not caught earlier: a cancelled test counted as neither pass nor fail until the tally
guard shipped in this epic. The guard is what turned a silent non-run into a red build — the same
distinction that caught the original cancellation in BUG-2026-11-28T19-05-00Z.

## Fix

`tests/fixtures/attributionTimings.ts` is now the single source of both numbers:

- the fixture imports its per-run polls from it (`runSettleMs`, `detailsMs`) and clamps every wait in the
  open pass to one shared `openPassDeadlineMs`, so the pass is bounded by a constant instead of by
  `RUN_COUNT × every poll`;
- the harness computes its ceiling with `describeBudgetMs(clocks, testCount)` — a sum of the ceilings it
  must contain, plus slack;
- `tests/attributionBudget.test.ts` asserts the two relationships for both laptop and CI clock sets:
  the suite ceiling exceeds the work it contains, the open-pass deadline leaves room for one slow run to
  finish and report, and CI clocks are never tighter than laptop clocks.

Control 37 drops `openPassDeadlineMs` to 20s. It initially reported DOES-NOT-BITE, which was the first
version of the helper's own bug: it compared the deadline against the *sum of all six runs*, so a cap too
small for even one run still passed. The invariant is now that the cap sits **above one slow run**, and the
control bites.

## Evidence

| | Before | After |
|---|---|---|
| CI, attribution contract | `cancelledByParent` × 4, guard exits 1 | run 46195902296 green, `cancelled 0` |
| Suite ceiling | hand-summed 165s, unrelated to the fixture | `describeBudgetMs(CI_CLOCKS, 4)` = derived from the polls |
| Worst case for the open pass | `6 × (30s + 10s + 30s)` | one shared deadline, `openPassAllowsASlowRun()` pins it above one run |
| Drift detection | none | 3 assertions + control 37 (37/37 battery biting) |
| Local `npm test` | 497/493/0/4 | 500/496/0 fail/4 pre-existing skips, 0 cancelled |

## Third run, third cause — and the one that was actually cancelling it

CI run 46214106394 cancelled the same four subtests again after the derived budget landed. The reported
error this time was explicit: `CDP Runtime.evaluate timed out after 30000ms` at 33s, while the node suite
budget was 460s. A third budget existed that neither file mentioned: `makeCdp().send()` in
`scripts/lib/headless-browser.mjs` gave **every** CDP request one hard-coded 30s ceiling, and
`window.__e03s02Open()` is a single `Runtime.evaluate` whose expression polls six runs. So the transport
cancelled the fixture long before any test budget could matter, and widening the node ceiling or the
fixture's clocks could never fix it.

`send(method, params, timeoutMs = CDP_REQUEST_TIMEOUT_MS)` and `evaluate(cdp, expr, timeoutMs)` now let a
long expression carry its own ceiling; `ContractClocks.evaluateCeilingMs` is that value, asserted to sit
above `openPassDeadlineMs` and above the transport default, with control 40 restoring the omitted
argument. Both relationships are pinned in `tests/attributionBudget.test.ts`, including that the harness
actually passes the constant — a clock nobody hands to `evaluate()` is the same drift, relocated.

## Lesson

When two files must agree about a resource — here a timeout and the work it budgets — the agreement
belongs in one module that both import, plus an assertion over the relationship. A comment saying "keep
these in sync" is not a control: it cannot fail, and the suite stayed green across the exact commit that
broke it.
