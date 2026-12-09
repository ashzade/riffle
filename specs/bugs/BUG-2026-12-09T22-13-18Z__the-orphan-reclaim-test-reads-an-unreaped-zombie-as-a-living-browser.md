# BUG-2026-12-09T22-13-18Z: the orphan-reclaim test reads an unreaped zombie as a living browser

**Date:** 2026-12-09
**Severity:** medium (flaky gate; blocks landing whenever it fires)
**Priority:** P2
**Scope:** `tests/headlessBrowserReap.test.ts` — the reclaim assertion for BUG-2026-12-03T01-25-43Z
**Status:** fixed — grace-window poll for the pid slot; landed a2c5910, CI run 48423829179 green on the loaded runner (pre-fix: 3/3 loaded CI failures)
**Story:** fix

## Observation

CI on `main` has been red on one test since run `48410849230` (commit `2d9738f`, docs-only):

```
not ok 406 - a browser orphaned by a SIGKILLed harness survives, and a later launch reclaims it
  AssertionError: the orphan process group must be gone
  true !== false   (tests/headlessBrowserReap.test.ts:157, duration_ms ≈ 404)
```

Three consecutive runs failed identically — `2d9738f` (21:51Z), its re-run, and `7bd7396`
(22:08Z, also docs-only). The same code passed this same test standalone at 21:00Z on
`8636049` (806 tests, 802 pass). No code, workflow, or dependency changed between the
passing run and the failures: only `specs/**` files and a version bump landed in between.

## Root cause (verified by code reading + run evidence)

The test's own neighbours predicted this exact trap. After the sweep, the assertion at
line 157 demands `isAlive(chromePid) === false` **immediately** — and `isAlive` is a bare
`kill(pid, 0)`, which **reports a zombie as alive**. A `SIGKILL` to the process group
kills the browser at once (the preceding `waitUntil` on CDP silence passes in ~50ms — the
404ms total duration proves the failure fires right after), but the pid entry persists
until init reaps the zombie, and reap latency is the kernel's schedule, not the harness's.

The adjacent stale-claim test carries the comment: *"the target is a zombie, and
`kill(pid, 0)` reports zombies as alive. Without this settle window the assertion passed
against a mutation that really did signal the stranger."* That settle window was added
there and never added here.

Load correlation: the passing run (21:00Z) was the only run on the machine; all three
failures happened with concurrent runs sharing the runner (the re-run and `7bd7396` were
simultaneous 21:51–22:09Z). macOS (dev machines) reparents and reaps near-instantly via
launchd, which is why this never reproduced locally.

The zombie is harmless by definition: it holds no port, no memory, no file handles — only
a pid slot until collected. The test's purpose (per its header: an orphan must not poison
the next run) is fully satisfied the moment the CDP port goes silent.

## Fix

Replace the zero-grace `assert.equal(isAlive(chromePid), false, ...)` with the file's own
`waitUntil(() => !isAlive(chromePid), 5000, ...)` grace-window poll. Semantics preserved:

- a browser still **answering** fails the existing 10s CDP-silence `waitUntil` — unchanged;
- a dead-but-unreaped pid passes once init collects it (the common case);
- a process genuinely stuck alive-but-silent fails after 5s with a reap-specific message —
  same verdict as before, better diagnostics.

## Regression evidence

- 3/3 CI failures at line 157 with identical signature (`true !== false`, ~404ms) vs 1/1
  standalone pass on identical code — the load/zombie race signature, not a commit effect.
- `tests/headlessBrowserReap.test.ts` green locally on the fix branch (the fix only widens
  the grace; nothing it tolerated before is now rejected).
- Post-land CI on `main` (`a2c5910`): run 48423829179 **success** — the reap test green under
  the same loaded-runner condition that failed 3/3 pre-fix. Final proof delivered.