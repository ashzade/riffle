# BUG-2026-12-03T01-25-43Z — a browser orphaned by a killed run poisons every later browser verify

**Date:** 2026-12-03
**Severity:** high
**Priority:** P2
**Status:** resolved
**Scope:** `scripts/lib/headless-browser.mjs` (reap registry), consumed by `scripts/lib/a11y-audit-run.mjs` and `scripts/feed-audit.sh`
**Story:** e06s01
**anchors:** `scripts/lib/headless-browser.mjs` (`PROFILE_PREFIX`, `isChromeOwningProfile`, `reapOrphanedBrowsers`, `launchHeadlessChrome`, `killChrome`), `scripts/lib/a11y-instrument.mjs` (`assertPortFree`), `scripts/a11y-audit.sh` (port offset), `tests/a11yGate.test.ts` (waiver case), `tests/headlessBrowserReap.test.ts`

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

That pairing is an observation, not a demonstration: it shows the stray and the green run, not the causal
step. The driven repro below is what established the mechanism, and it corrected two things believed before
it was run.

## How it was produced, and why it recurs

Any wrapper that kills the harness with a signal the handlers do not cover — `SIGKILL` is the common one,
including the second `timeout` escalation and an outer runner that SIGKILLs a hung `npm test` — leaves the
detached Chromium alive and reparented. `launchHeadlessChrome` spawns with `detached: true` so the browser
outlives the harness unless `killChrome` runs, and the reap path only fired on `exit`, `SIGINT`, `SIGTERM`,
`SIGHUP`.

The file's own comment named the consequence — "therefore turns every later a11y gate red until someone hunts
the PID by hand" — but not the remedy: nothing reaped the leftover. The registry `reapAll` walks is
`const launched = new Set()`, process-local memory, empty in the next run. So the orphan from run N is
invisible to run N+1, whose `openPage` calls `assertPortFree` and rightly refuses to grade a browser it did
not launch.

This is the third sighting of the same hazard in two sessions, and `fix(a11y): reap a killed browser harness`
(`#314`) closed only the same-process signal path. The prior land of the branch that filed this record
aborted on it.

## Driven repro, and the two things it corrected

The orphan was planted deliberately — `tests/fixtures/orphan-browser-harness.mjs` launches through the shared
harness, announces the browser pid and profile on stdout, holds, and is `SIGKILL`ed — and the waiver case was
run against it.

1. **The first attempt was vacuous.** The case declares `A11Y_AUDIT_CDP_PORT: '9624'`, so the orphan was
   planted on 9624 — and the gate passed with the defect present. `scripts/a11y-audit.sh:121-122` increments
   `index` *before* computing the port, so the first viewport binds **base + 1**: the live CDP port is 9625,
   which is exactly the stray found in the wild. A gate run that never touches the poisoned port proves
   nothing about poisoning. Anyone reproducing this must plant on `PORT_BASE + 1`, or read the port out of the
   failure text.
2. **`process.kill(0)` and `process.kill(-0)` signal every process the caller may signal,** including the
   caller's own group. The test's teardown passed a planted `chromePid: 0` and the run died by `SIGKILL` —
   exit 137, no failure reported, tally `fail 0`: the same silent-cancel shape `scripts/run-tests.sh` exists to
   catch. `killChrome` now refuses a pid that is not an integer above 1.

| Library | Waiver case, same orphan planted on 9625 |
|---|---|
| before (change stashed) | `✖ … harness failure: a browser we did not launch is already answering on CDP port 9625`, `actual: 1, expected: 0` — the land-abort signature |
| after (fix applied) | `✔ … (17673ms)`, `ℹ pass 1`; the orphan process gone and port 9625 free afterwards |

## Impact

- Browser-driven verifies and the a11y gate fail for a reason unrelated to the code under test, and the
  assertion text points at the baseline rather than the stray process — the diagnosis costs a full suite run
  (5 min) plus a manual `pgrep`.
- It is stateful and machine-scoped: `npm test` is red on a box with an orphan and green on a clean one, so a
  CI run and a local run disagree with no diff between them.
- The cheapest local remedy, `pkill -f chrome`, is broader than the harness's own resource and risks killing a
  browser the developer is using; the profile prefix exists precisely so the sweep can be scoped.

## Fix

Make ownership survive the process that recorded it, then reclaim at launch.

1. `launchHeadlessChrome` writes `{ harnessPid, chromePid, profile }` into the profile directory it created.
   A directory outlives a process; an in-memory `Set` does not. If the claim cannot be written, the launch says
   so on stderr, because an unclaimable orphan is an unreclaimable one.
2. `reapOrphanedBrowsers()` runs at the top of every launch and is exported for consumers that drive a gate
   through `execSync`, where a handler can never fire. It reclaims a profile whose recorded harness is dead and
   leaves every profile whose harness is alive, so parallel runs cannot eat each other's browsers.
3. A recorded browser pid is signalled only after `ps` proves that pid carries `--user-data-dir=<that profile>`.
   Pids are recycled, and the kill is aimed at a process *group*: signalling a stranger's group leader would
   take down unrelated work.

The existing signal handlers are kept. They were correct as far as they go; the gap was that a registry in
memory cannot outlive the process that owns it.

## Verification

- `tests/headlessBrowserReap.test.ts` — three cases: the hazard then its reclaim (asserting the orphan
  *survives* the SIGKILL before any sweep, so the test cannot pass vacuously), a live owner left untouched, and
  a recycled pid dropped without signalling the stranger. The stranger is a detached sleeper, hence a real group
  leader, so a missing guard is observable rather than theoretical.
- Mutation checks, because a control that cannot fail proves nothing:

  | Mutation | Result |
  |---|---|
  | Remove the live-owner guard | concurrent-harness case fails ✓ |
  | Signal the pid without proving it is Chrome for that profile | first run **passed** — vacuous, because a killed-but-unreaped child is a zombie and `kill(pid, 0)` calls zombies alive; a 600 ms settle window made the absence of a signal observable, and the mutation then failed ✓ |

- End-to-end: the table above, before/after against one planted orphan.
- Full suite: `bash scripts/run-tests.sh` → `tests 569 pass 565 fail 0 skipped 4 cancelled 0`, guard exit 0
  (the +3 are this record's cases). `npm run typecheck` clean; `npm run lint` unchanged at 0 errors.
- `npm run a11y:audit` green, with and without the new export in the harness.

## Residual, stated plainly

A browser orphaned *before* this change carries no `harness-claim.json`, and an unowned directory proves
nothing, so the sweep leaves it: one hand kill per machine is still needed when upgrading. Every orphan
produced after the change is reclaimable, because every launch path in this repo goes through
`launchHeadlessChrome`, which now writes the claim. Refusing to guess at claimless directories is deliberate — a
concurrent harness between `mkdtemp` and `spawn` looks exactly like a leftover.

## Related stories

- e06s01 — its plan's Step 2 verify is a browser gate, and this was the failure that aborted the plan's land.
