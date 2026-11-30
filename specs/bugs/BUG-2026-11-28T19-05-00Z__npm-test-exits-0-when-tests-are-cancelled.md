# `npm test` exits 0 when tests are cancelled

**Story:** e01s02 — the runner's cancelled-test exit code.
**Severity:** P1
**Status:** fixed
**Component:** `package.json` test scripts / `node --test`
**Discovered:** 2026-11-28, during the e01s02 land verification

## Symptom

A full `npm test` run reported `ℹ pass 482 / ℹ fail 0 / ℹ cancelled 4` and exited **0**. Four
browser-contract tests in `tests/mediaAttributionContract.test.ts` never ran:

```
✖ the badge credits the asset actually displayed on the lead-poster rung
✖ unrecognised attribution asserts no licence
✖ recognised licences still resolve as before
✖ a poster-credit swap recomputes the badge
✖ attribution contract (e03s02) (10488.15025ms)
...
✖ failing tests:
  ✖ the badge credits the asset actually displayed on the lead-poster rung
    'test did not finish before its parent and was cancelled'
```

`node --test` v26.13.1 counts cancelled tests in neither `fail` nor the process exit code.

## Root cause

`node --test` treats a test cancelled by its parent suite as an outcome, not a failure. The e03s02
describe has a 165 s ceiling; under contention its `before` hook (vite dev server + headless Chrome)
consumed the budget and the runner cancelled the children. The tally printed `fail 0`, so the command
the developer and CI run exited successfully while an entire contract suite's assertions were skipped.

## Fix

`scripts/run-tests.sh` captures the reporter output, replays it, and hands it to
`scripts/lib/tally-guard.mjs`, which exits non-zero unless:

- a `ℹ tests N` line exists and `N > 0`;
- `cancelled` is 0;
- `pass + fail + skipped + cancelled + todo` equals `tests`.

The runner's own exit code is propagated, so a genuine failure still wins. `test` and `test:coverage`
both go through it, and a contract test asserts neither script may call `node --test` directly.

## Reproduce

```
printf 'ℹ tests 490\nℹ pass 482\nℹ fail 0\nℹ cancelled 4\nℹ skipped 4\n' \
  | node scripts/lib/tally-guard.mjs   # exits 1
```

## Tests

`tests/tallyGuard.test.ts` — four tests. Mutation controls 31–34 in
`tests/fixtures/feedAuditGate.controls.json` mutate the package script, the runner's guard call, and
two guard branches; all four bite.

## Note on the first attempt

The runner originally used `> >(tee "$OUT")`. That races — the guard can read the file before tee
flushes, which turns a green suite into a spurious "no tally line" failure. Capture, then replay.

## What the guard found on its own first CI run

The guard went green locally and red in CI with `no \`ℹ tests N\` tally line`. CI captures the **tap**
reporter, whose tally prefix is `#`, not `ℹ`. A gate that only understands the human-facing reporter is a
gate that fails a green suite in the environment that matters most; control 35 pins both prefixes.

That same CI run exposed the defect the cancellation had been hiding: `mediaAttributionContract.test.ts`
failed its `before` hook with `5 !== 6` after 12.5 s — five of six runs reached a readable licensing sheet
on CI hardware, because the fixture's per-run clocks (8 s to open, 2 s for Details) were laptop numbers.
The fixture now takes `?slow=1` (30 s / 10 s) when `GITHUB_ACTIONS` is set and reports which run failed and
at which stage instead of a bare count. One green run after the change is not proof the clock was the
cause; the diagnostics are what will name it if it recurs.
