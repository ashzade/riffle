# BUG-2026-12-02T16-31-00Z — story-verify killed the browser gate, and the browser outlived the kill

**Date:** 2026-12-02
**Severity:** high
**Priority:** P1
**Scope:** `scripts/run-story-verify.sh`, `scripts/lib/headless-browser.mjs`, `tests/a11yGate.test.ts`
**Status:** fixed — browser verifies get a budget they can finish in, and a signalled harness reaps its Chromium
**Fixed:** 2026-12-02
**Story:** found while landing the harness-graphs branch
**Anchors:** `scripts/lib/headless-browser.mjs` `launchHeadlessChrome`, `tests/a11yGate.test.ts`
**Related:** BUG-2026-11-30T02-45-00Z (the watchdog that outlived the run it was sent to kill), BUG-2026-12-01T16-05-00Z

## Symptom

Four story-verify directives report FAIL inside the golden suite and pass standalone, each after
almost exactly the budget:

```
FAIL: e05s01#5 [specs/epics/archive/e05-accessibility-conformance-gate/e05s01-tasks.yaml]
      … node --import tsx --test tests/a11yGate.test.ts …  (~119,914 ms)
FAIL: e05s02#3 … FAIL: e05s02#4 …  (~119,914 ms)

$ DATA_DIR=/tmp/x LOG_DIR=/tmp/x node --import tsx --test tests/a11yGate.test.ts
ℹ tests 25
ℹ pass 25
ℹ duration_ms 305124
```

Then an unrelated run, minutes later, fails for a reason that is no longer in the code it is testing:

```
harness failure: a browser we did not launch is already answering on CDP port 9553
```

and `ps` names a headless Chromium that started during the killed run and never exited.

## Cause

Two defects, and the second is the one that spreads.

`run-story-verify.sh` enforces `VERIFY_TIMEOUT_SECONDS=120` on every directive with
`timeout … bash -c "$1"`. That budget is right for unit tests and impossible for `a11yGate.test.ts`,
which boots a Chromium per case and needs 305s. So the gate killed a suite that was not hung.

The suite then leaves its browser behind. `launchHeadlessChrome` spawns Chromium `detached: true`,
which puts it in its own process group, so it survives the harness; `killChrome` is the only reaper,
and it is reached only by the harness's own teardown path. A default-`SIGTERM` Node process runs no
teardown — and no `process.on('SIGTERM')` handler existed anywhere in the harness:

```
$ grep -rn 'SIGTERM|SIGINT|process.on(' scripts/lib/headless-browser.mjs scripts/lib/a11y-audit-run.mjs scripts/a11y-audit.sh
(no output)
```

Every port in `tests/a11yGate.test.ts` is a literal (`9520`, `9524`, … `9552`), so the survivor sits on
a known port. The next run's refusal to grade an unknown browser is correct — it cannot prove the
browser belongs to its fixture — but one killed run therefore turns every later a11y gate red until a
human finds the PID.

## Fix

1. **Reap on the ways a harness can end.** `launchHeadlessChrome` now installs `exit` plus
   `SIGINT`/`SIGTERM`/`SIGHUP` handlers once per process; the signal handlers reap and then re-raise
   with the default disposition restored, so the exit status still names the signal that arrived.
   Children remove themselves from the reaping set on their own `exit`, so a recycled pid is never
   signalled.
2. **Give the class of command that needs it a budget it can finish in.** `verify_budget_for` returns
   `VERIFY_TIMEOUT_BROWSER_SECONDS` (default 600) for browser-bound verifies and keeps 120s for
   everything else, so a hung unit test still dies on schedule. The budget cannot be declared per
   directive: `e05` is under `specs/epics/archive/`, which is frozen by convention, and editing it
   would change a sealed story's definition of done after the fact.

## Evidence

`tests/a11yGate.test.ts` "a harness killed by a signal releases its CDP port" launches a real browser
through the harness, SIGTERMs the harness, and polls the port. Against HEAD's harness it fails;
against the fix it passes:

```
✖ a harness killed by a signal releases its CDP port (10371ms)
  AssertionError: a SIGTERM'd harness left Chromium on port 9700; the next run will report
  "a browser we did not launch"

✔ a harness killed by a signal releases its CDP port (1026ms)
```
