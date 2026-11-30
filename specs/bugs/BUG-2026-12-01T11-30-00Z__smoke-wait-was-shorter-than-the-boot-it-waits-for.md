# BUG-2026-12-01T11-30-00Z — the smoke gave up on a server that was still inside its own boot budget

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `tests/postDeploySmoke.test.ts`
**Status:** fixed — the boot ceiling is pinned and the wait is arithmetic on it
**Story:** e04s01 (post-deploy smoke)
**anchors:** `tests/postDeploySmoke.test.ts` (`BOOT_STEP_TIMEOUT_MS`, `SERVER_UP_TIMEOUT_MS`), `tests/smokeBootBudget.test.ts`, `server.ts` (`bootStep`)

## Symptom

In the same CI runs as BUG-2026-12-01T11-00-00Z, the smoke suite failed before asserting anything:

```
not ok 348 - post-deploy smoke (e04s01)
  duration_ms: 60283.823985
  failureType: 'hookFailed'
  the server never came up on http://127.0.0.1:42015
  [Boot] metrics store ready in 576ms
  [Boot] user signals store ready in 12ms
  [Boot] audit log ready in 6ms
```

followed by `10 test(s) were cancelled; their assertions never ran`. The message reads like a broken
server. Every boot step in the log had *succeeded*, and the run stopped at step 3 of 7.

## Root cause

`server.ts` runs seven `bootStep()` calls before it listens, each guarded by
`BOOT_STEP_TIMEOUT_MS = … || 45_000`. So the boot the harness waits for has a declared worst case of
315 s, and the harness waited a hand-typed 60 s.

The two numbers lived in different files with no relationship between them. Under CI contention — six
concurrent browser suites, and until this branch the attribution pass spinning for its full 150 s — the
process did not reach `app.listen()` inside 60 s, and the harness reported a wedged server when it had a
patient-enough-for-the-healthy-path-but-not-for-the-declared-one timeout. `log.slice(-1200)` then made it
look like the boot had died silently at step 3.

This is the same defect class as BUG-2026-11-30T22-10-00Z (CDP request ceiling) and the attribution
starvation: a ceiling that is arithmetic on a guess about someone else's constants.

## Fix

1. The smoke pins the server's boot ceiling instead of inheriting the production one:
   `BOOT_STEP_TIMEOUT_MS = 10_000`, passed in the child's env. Bounding the boot is the fix; raising the
   patience to 315 s would only make a genuinely dead server take five minutes to report.
2. The wait is derived from that ceiling and the step count:
   `SERVER_UP_TIMEOUT_MS = BOOT_STEP_TIMEOUT_MS * BOOT_STEPS + 30_000`.
3. `tests/smokeBootBudget.test.ts` reads the three terms back out of the source and asserts the
   inequality, the step count against `server.ts`'s actual `await bootStep(` count, and that
   `SERVER_UP_TIMEOUT_MS` is still an expression rather than a literal. A hand-typed constant stops
   parsing, which is the drift this exists to catch.
4. Spawned with `process.execPath --import tsx` rather than `npx tsx`, matching
   `scripts/deck-e2e-smoke.mjs`. `npx` makes npm resolve the package on every run, which under contention
   sits in front of the boot the wait is meant to cover.
5. The hook now asserts the *observed* boot time is under half the wait. A budget that merely outlasts a
   wedge lets a 90-second boot pass and quietly become the new baseline.

## Verification

```
$ node --import tsx --test tests/postDeploySmoke.test.ts
  ✔ post-deploy smoke (e04s01) (5514ms)      # 5.5s observed against a 100s ceiling
$ node --import tsx --test tests/smokeBootBudget.test.ts
  tests 4  pass 4  fail 0
```

Each guard was checked by mutation, since a guard that cannot fail guards nothing:

```
hand-typed SERVER_UP_TIMEOUT_MS = 60_000   →  ✖ must be derived from the boot ceiling and step count
BOOT_STEP_TIMEOUT_MS = 45_000 (inherited)  →  ✖ worst-case boot outlasts the wait
BOOT_STEP_TIMEOUT_MS = 2_000 (too tight)   →  ✖ tight enough to cut off a healthy boot
```

Battery control 43 pins case one; `Controls: 44  biting: 44  broken: 0`.

## Note on the diagnosis

The previous session's handoff planned to "widen the smoke's fixed 20 s boot timeout with the repo's own
`ciClock()` helper". No `ciClock()` exists — `grep` for it returns nothing — so the plan was unreachable
as written. The 20 s figure had already become 60 s. Widening a hand-typed number would have kept the
defect while making it rarer, which is how it was last treated.
