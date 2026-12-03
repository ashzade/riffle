# BUG-2026-12-03T01-25-43Z — a browser orphaned by a killed run poisons every later browser verify

**Date:** 2026-12-03
**Severity:** high
**Priority:** P2
**Scope:** `scripts/lib/headless-browser.mjs` (reap registry), consumed by `scripts/lib/a11y-audit-run.mjs` and `scripts/feed-audit.sh`
**Status:** open
**Story:** closeout
**anchors:** `scripts/lib/headless-browser.mjs:117-139` (`launched`, `reapAll`, `installReapHandlersOnce`), `scripts/lib/headless-browser.mjs:151-179` (`launchHeadlessChrome`), `tests/a11yGate.test.ts:856`

## Symptom

A full-suite run fails at `tests/a11yGate.test.ts:856` — the case that expects the a11y gate to exit 0
when the baseline records the ratio actually measured — and reports status `1` instead:

```
AssertionError [ERR_ASSERTION]: the recorded ratio should waive its own defect
  actual: 1, expected: 0
      at TestContext.<anonymous> (tests/a11yGate.test.ts:856:12)
```

The failure is not in the gate's logic. Reaping one stray process and re-running the same suite on the same
commit passes:

```
$ pgrep -fl 'Chrome for Testing'
34083 … --headless=new --remote-debugging-port=9625 --user-data-dir=$TMPDIR/riffle-cdp-profile-hxIiDL …
$ pkill -f 'riffle-cdp-profile'
$ timeout 500 npm test          # tests 566  pass 562  fail 0  skipped 4
```

## How it was produced, and why it recurs

Any wrapper that kills the harness with a signal the handlers do not cover — `SIGKILL` is the common one,
including the second `timeout` escalation, and an outer runner that SIGKILLs a hung `npm test` — leaves the
detached Chromium alive and reparented. `launchHeadlessChrome` spawns with `detached: true` so the browser
outlives the harness unless `killChrome` runs, and the reap path only fires on `exit`, `SIGINT`, `SIGTERM`,
`SIGHUP` (`headless-browser.mjs:125-139`).

The file's own comment names the consequence: "therefore turns every later a11y gate red until someone hunts
the PID by hand" (`:112`). What is missing is the second half of that sentence's remedy: nothing reaps the
leftover. The registry that `reapAll` walks is `const launched = new Set()` — process-local memory, empty in
the next run. So the orphan from run N is invisible to run N+1, which then finds its CDP port answered by a
browser it did not launch.

This is the third sighting of the same hazard in two sessions, and `fix(a11y): reap a killed browser harness`
(`#314`) closed only the same-process signal path. The prior land of this very branch aborted on it.

## Impact

- Browser-driven verifies and the a11y gate fail for a reason unrelated to the code under test, and the
  assertion text points at the baseline rather than the stray process — the diagnosis costs a full suite run
  (5 min) plus a manual `pgrep`.
- It is stateful and machine-scoped: `npm test` is red on a box with an orphan and green on a clean one, so a
  CI run and a local run disagree with no diff between them.
- The cheapest local remedy, `pkill -f chrome`, is broader than the harness's own resource and risks killing a
  browser the developer is using; the profile prefix exists precisely so the sweep can be scoped.

## Proposed fix (not implemented — this record is the finding)

Make ownership survive the process that recorded it, then reclaim at launch:

1. When creating the profile, write the harness pid into it (`$profile/owner.pid`), or record the pid Chrome
   itself reports — the point is a durable claim on the profile directory, which is already uniquely named
   `riffle-cdp-profile-*`.
2. Before spawning, sweep `os.tmpdir()` for `riffle-cdp-profile-*` entries whose owner pid is dead
   (`process.kill(pid, 0)` → ESRCH), and `killChrome` them via their recorded process group. This is safe under
   parallel runs because a live owner is left alone, and it is scoped to profiles this harness created.
3. Keep the existing signal handlers. They are correct as far as they go; the gap is only that a registry held
   in memory cannot outlive the process that owns it.

Prove it with a control, in the style of the harness's existing self-tests: start a browser through the
library, SIGKILL the harness process without letting it reap, assert the next launch finds and reclaims the
orphan (and that a profile with a live owner is *not* touched).
