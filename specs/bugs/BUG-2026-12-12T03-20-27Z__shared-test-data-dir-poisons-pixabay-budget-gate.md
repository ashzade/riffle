# BUG-2026-12-12T03-20-27Z — the test suite shares one mutable `/tmp` DATA_DIR, so a concurrent run's Pixabay spend turns `interactiveMediaPriority` red for no commit-visible reason

**Date:** 2026-12-12
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/run-tests.sh` (hardcoded `DATA_DIR`), `server/mediaSources/pixabay.ts` (persisted daily budget), `tests/interactiveMediaPriority.test.ts` (observed victim)
**Status:** fixed — 2026-12-17 by BUG-2026-12-17T20-25-19Z: `scripts/run-tests.sh` now defaults to a fresh per-run state dir (commit "fix(scripts): give each test run a fresh DATA_DIR", Story: t_91ebcf77). Was: open — logged during t_e0c5cd95 (a docs-only land) after it blocked a green preflight; recurred 2026-12-17 during e12s02 before this fix
**Story:** fix
**Origin:** kanban t_e0c5cd95 — a docs-only change (`specs/verifications/MEDIA-FAILURE-NOISE-CHECK.md`) hit a red `npm test` it could not have caused.

## Symptom

`tests/interactiveMediaPriority.test.ts:31`
(`assert.equal(pixabaySpendAllowed('interactive', INTERACTIVE_MEDIA_PRIORITY), true)`)
fails on some full-suite runs and passes on others, on the same tree, for no
commit-visible reason — the same "flaky gate" shape as
`BUG-2026-12-09T01-30-00Z` (the a11y audit), where the capture clock decided
the verdict. When it fires it blocks any land that requires a green preflight.

Observed tally during t_e0c5cd95: `tests=874 pass=869 fail=1 skipped=4` — the
single failure is this assertion.

## Root cause (verified, not hypothesised)

The pieces, each confirmed by direct observation:

1. **One shared, persistent DATA_DIR for every run.** `scripts/run-tests.sh`
   defaults `DATA_DIR` to `/tmp/riffle-test-data` and `LOG_DIR` to
   `/tmp/riffle-test-logs`. Nothing resets it between runs, and every worktree
   and the primary repo resolve to the *same* two directories. This machine has
   six-plus linked worktrees, so concurrent workers collide on one state dir.

2. **The Pixabay daily budget is persisted inside that dir.**
   `server/mediaSources/pixabay.ts` writes `DATA_DIR/pixabayQuota.json`
   (`PX_QUOTA_FILE`) and reads it back in `loadPxBudget()`. `pxSlotAvailable()`
   returns false once `used >= pxBudgetTotal()` (default **80**).
   `pixabaySpendAllowed('interactive', …)` then returns false.

3. **A concurrent run spends the shared budget.** `server.ts` calls
   `dotenv.config({ override: true })`, so a suite run whose cwd is the primary
   repo picks up the repo `.env` (`PIXABAY_API_KEY` set) and its sourcing tests
   call `consumePxSlot()`. During t_e0c5cd95 a sibling worker's full-suite run
   (cwd = primary repo, PID 88901) was live, and the shared
   `pixabayQuota.json` was observed flipping `used:80 → used:11` mid-session —
   a concurrent writer, not consumption.

4. **The test asserts on that ambient budget.** `interactiveMediaPriority`
   requires `pixabaySpendAllowed(...) === true`, i.e. it requires the shared
   quota to be *under* the cap at the instant it runs. Whenever a concurrent or
   earlier run has driven `used` to 80, the assertion is false and the suite is
   red — regardless of what the commit under test actually changed.

## Evidence

- `interactiveMediaPriority.test.ts` in isolation: **passes 5/5** against a
  fresh/clean `DATA_DIR`, and **passes 5/5** against the repo-local `data/`
  (`used:10`, dated 2026-12-11). It fails only when the shared
  `/tmp/riffle-test-data/pixabayQuota.json` reads `used >= 80`.
- Reproduced the failure shape on **unmodified `main` @ 9e77585** by pointing the
  single test at the polluted shared dir — the failure tracks the quota file, not
  any source change. The t_e0c5cd95 diff is one docs file no test imports.
- Live concurrent writer confirmed via `ps` (sibling `run-tests.sh` from the
  primary repo) plus the quota file's `used` value changing between reads.

## Why this is not the change under test

The t_e0c5cd95 change is `specs/verifications/MEDIA-FAILURE-NOISE-CHECK.md` —
documentation under `specs/`. No test reads it, and `package-lock.json` churn
from a local `npm install` was reverted before commit. The red gate is entirely
a function of the shared `/tmp` state a *different* process left behind.

## Fix direction (not applied here — scope of this task is the docs note)

- **Hermetic per-run state (fixes the class):** have `run-tests.sh` allocate a
  fresh `DATA_DIR`/`LOG_DIR` per invocation (e.g. `mktemp -d`, removed on exit)
  instead of defaulting to a fixed shared path. `server/paths.ts` already seeds an
  external `DATA_DIR` from the repo `data/` snapshot, so a fresh dir starts clean.
- **Harden the victim (optional):** `interactiveMediaPriority` could pin the
  budget (set `PIXABAY_DAILY_BUDGET`/clear the quota file) in its own process so
  it never depends on ambient shared state.
- Until then, a deterministic local preflight can be forced with
  `DATA_DIR=$(mktemp -d) npm test`, which is what t_e0c5cd95 used to get a
  collision-free green signal.

## Cross-references

- Same flaky-gate family: `specs/bugs/BUG-2026-12-09T01-30-00Z__the-a11y-audit-step-fails-on-some-runner-runs-and-passes-on-others.md`.
- Blocked-by-this land: kanban task t_e0c5cd95 (media-failure noise verification note).