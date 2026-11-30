# BUG-2026-12-01T11-00-00Z — the attribution contract's first click was lost, and it starved the runs behind it

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `tests/fixtures/attributionContract.entry.tsx`, `tests/fixtures/attributionTimings.ts`
**Status:** fixed — readiness is published after commit, and each run gets its own slice of the pass
**Story:** e03s02 (attribution contract)
**anchors:** `tests/fixtures/attributionContract.entry.tsx` (`Mounted`, `left()`), `tests/fixtures/attributionTimings.ts` (`perRunPassBudgetMs`, `openPassAllowsASlowRun`), `tests/attributionReadinessRace.test.ts`

## Symptom

`main` was intermittently red — 4 of the last 12 runs — and the failure moved between suites, which is
why it had been recorded as a flake:

```
not ok - attribution contract (e03s02)
  AssertionError [ERR_ASSERTION]: 6 runs must reach readable state, got 5
  failures: [ { run: 'lead-poster', panel: false, details: false, paragraphs: 0, ms: 150007 } ]
```

Two properties were constant across every red run and neither had been explained. The failing run was
always `lead-poster` — the *first* entry in `RUNS`. And its `ms` was always the whole pass deadline
(150 007 ms), while the other five reported instantly. The previous session had widened every timeout,
which changed nothing: the toggle never stayed closed because of time, it never opened.

## Root cause

Two defects, stacked.

**1. Readiness meant "module evaluated", not "tree committed".** The fixture published
`window.__e03s02Ready = true` as a top-level statement right after calling `root.render()`.
`createRoot().render()` only *schedules* a concurrent render; the commit — and with it React's listener
attachment — happens later. The driver polls that flag and immediately dispatches `info.click()`, so the
click could land on a DOM node React had no listener for. It was silently dropped.

The race is invisible on a warm laptop, where the commit lands inside the CDP round-trip between the
poll and the click, and routine on CI, where the same page waits on Vite's cold transform graph. That is
the whole reason it read as flaky.

**2. One deadline was shared by all six runs.** `left()` returned `passDeadline - Date.now()`, the
remaining budget of the *whole* pass, so a single run that never opened polled until the pass expired.
Runs 2–6 were then polled with about a millisecond each. Only run 1's click had been lost — the others
opened synchronously — so they cleared by luck and `lead-poster` absorbed the blame.

The consequence is the reason the diagnosis was hard: the assertion reported a *count* mismatch (`5 !== 6`)
attributed to one run, rather than naming the failure as a lost click.

## Fix

1. Readiness is published by a passive effect inside the committed tree (a `Mounted` component). A
   passive effect runs after commit and after listeners are attached, so the flag now means the driver's
   click can be received.
2. Each run is bounded by its own slice — `perRunPassBudgetMs()` — still capped by the pass deadline. One
   bad run now costs its own slice and the others report their own state.
3. The CI clocks stopped being guesses. `openPassDeadlineMs` must cover a ceiling per mounted run, and
   `runSettleMs` came down from 30 s to 12 s now that the pass is sliced instead of shared: the wide number
   existed to absorb the starvation, not to describe paint time.

`openPassAllowsASlowRun()` now requires both `openPassDeadlineMs >= oneRunCeilingMs × RUN_COUNT` and
`perRunPassBudgetMs >= oneRunCeilingMs`. Every field stays a *declared* constant: deriving the pass
deadline from the per-run ceiling would make the guard true by construction, and a guard that cannot fail
guards nothing.

## Verification

The race cannot be made to lose on command in a warm browser, so `tests/attributionReadinessRace.test.ts`
observes the moment of publication instead: `Page.addScriptToEvaluateOnNewDocument` installs an accessor
on `__e03s02Ready` that records how many runs were committed when the write happened.

```
$ # fixture reverted to module-scope publication
  ✖ readiness was published with 0 of 6 runs committed to the DOM
$ # fixture as landed
  ✔ attribution readiness is published after commit
```

An earlier attempt throttled the page CPU 20× to widen the gap. It passed against both the broken and the
fixed fixture — throttling delays the commit *and* the driver's polls together, so it cannot open the gap
the race needs. Recorded here because a test that cannot fail is not evidence, whatever it looks like.

```
$ GITHUB_ACTIONS=true node --import tsx --test --test-concurrency=6 \
    tests/mediaAttributionContract.test.ts tests/attributionBudget.test.ts \
    tests/attributionFixtureReady.test.ts tests/attributionReadinessRace.test.ts …
  tests 37  pass 37  fail 0  cancelled 0
$ npm run test:coverage
  tally guard: tests=526 pass=522 fail=0 skipped=4 cancelled=0
$ npm run feed:audit:battery
  Controls: 44  biting: 44  broken: 0        # 42 and 44 are this bug
```

Controls 42 and 44 were checked against the mutation battery's own failure modes: control 42's first draft
re-indented the assignment instead of un-indenting it, and the shape check accepts any indentation — it
reported BITES while mutating nothing.
