# BUG-2026-12-17T20-25-19Z — every test run shares one mutable state dir, so same-day repeat runs fail on a leftover Pixabay budget counter

**Date:** 2026-12-17 (first observed 2026-12-12; recurred 2026-12-17)
**Severity:** medium
**Priority:** P2
**Scope:** `scripts/run-tests.sh` (hardcoded shared `DATA_DIR`/`LOG_DIR` defaults)
**Status:** fixed — 2026-12-17, `scripts/run-tests.sh` now defaults to a fresh per-run `mktemp -d` state dir (this commit; Story: t_91ebcf77)
**Story:** t_91ebcf77
**Origin:** kanban t_91ebcf77 — same-day repeat `npm test` runs started failing on `tests/interactiveMediaPriority.test.ts:31` with no commit-visible cause. Recurrence of the unregistered `BUG-2026-12-12T03-20-27Z`.

## Symptom

`tests/interactiveMediaPriority.test.ts:31`
(`assert.equal(pixabaySpendAllowed('interactive', INTERACTIVE_MEDIA_PRIORITY), true)`)
fails deterministically on the **2nd and later full-suite runs of the same day**, while the first
run of the day passes. The failure is invisible to the commit under test: it is a function of
whatever the shared state dir holds, not of any source change.

## Root cause (verified, not hypothesised)

1. **One shared, persistent state dir for every run.** `scripts/run-tests.sh:19` defaulted
   `DATA_DIR` to `/tmp/riffle-test-data` and `LOG_DIR` to `/tmp/riffle-test-logs`. Nothing reset
   either between runs, and every worktree plus the primary repo resolved to the *same* directories.
2. **The Pixabay daily budget persists inside that dir.** `server/mediaSources/pixabay.ts:29`
   defines `PX_QUOTA_FILE = DATA_DIR/pixabayQuota.json`. `loadPxBudget()` (:55-67) inherits a saved
   `used` verbatim when `saved.date === today` (UTC). Default ceiling is 80 (:46); `pxSlotAvailable()`
   (:86) is `used < 80`; `consumePxSlot()` (:90-95) increments and persists (async, fire-and-forget).
3. **Once `used >= 80`, `pixabaySpendAllowed()` is false for everyone** — `interactiveMediaPriority:31`
   then fails on every subsequent same-day run. It is the only test asserting budget *availability*
   (the YouTube twin budget is in-memory only, so only the Pixabay assertion fails).
4. **The spend path reaches the shared dir during tests.** `tests/postDeploySmoke.test.ts:110-118`
   spawns the real `server.ts` with `DATA_DIR: process.env.DATA_DIR ?? tmpDir`; with `.env` present
   (keys enter a process only via `dotenv.config({override:true})` — `server.ts:14`,
   `src/db/index.ts:15`, `server/evalQuality.ts:2`), the spawned server's boot harvest/gap-fill spends
   real Pixabay slots into the run's DATA_DIR. Worktrees typically have no `.env`; the primary repo does.

## Repro (two records + a controlled repro)

1. **2026-12-12** (`BUG-2026-12-12T03-20-27Z`, logged during t_e0c5cd95): the shared
   `pixabayQuota.json` was observed flipping `used:80 → used:11` mid-session — a concurrent writer,
   not consumption. A sibling worker's full-suite run (cwd = primary repo, PID 88901) was live.
2. **2026-12-17, during e12s02 (card t_c2a1ed0c):** stale file
   `{"date":"2026-12-17","used":80}` with mtime 11:59 blocked a green preflight; a copy is kept at
   `~/.hermes/profiles/riffle-ops/cache/scratch/e12s02-stale-pixabayQuota.json`.
3. **Controlled repro (2026-12-17, this fix's verification):** seeding a fresh dir with
   `{"date":"<today>","used":80}` and pointing a single test at it reproduces the exact failure —
   `interactiveMediaPriority.test.ts:31` fails `false !== true`. A fresh/empty dir passes 5/5. The
   failure tracks the quota file, not any source change.

## Consumption analysis (verified, not speculative)

- Sole spend point: `pixabayAdapter.search()` → `consumePxSlot()` at `pixabay.ts:181`; charges for ANY
  result except `'rate_limited'` — including 404/`'error'` and `'timeout'` (`fetchPixabayJson` :114-137).
- `search()` returns early WITHOUT spending when `PIXABAY_API_KEY` is missing/<8 chars (:159-160).
  In `ingest` mode there is no priority floor (:101-108 — the floor applies to interactive only).
- NO test sets `PIXABAY_API_KEY`. Keys enter a process only via `dotenv.config({override:true})` reading
  `.env` from cwd: `server.ts:14`, `src/db/index.ts:15`, `server/evalQuality.ts:2`. Worktrees typically
  have NO `.env` (confirmed for this one); the primary repo DOES (key present, value never echoed).
- In-suite spend path: `tests/postDeploySmoke.test.ts:110-118` spawns the REAL `server.ts` with
  `DATA_DIR: process.env.DATA_DIR ?? tmpDir` → when the suite runs via run-tests.sh (shared dir) from a
  tree with `.env`, the spawned server's boot harvest/gap-fill spends real slots into the shared dir.
  LIVE observation 2026-12-17: shared counter went 13 → 39 during one full-suite run window.
- Non-test writers: standalone dev servers / operator scripts sharing `/tmp/riffle-test-data` or the repo
  `data/` (repo `data/pixabayQuota.json` = `{"date":"2026-12-16","used":80}`; `/tmp/.../youtubeQuota.json`
  showed `ingestUsed:303` the same day).
- Refinement of the card's evidence: per-run consumption is VARIABLE (+13 and +26-mid-run observed), not
  a fixed 80. The ceiling is reached by ACCUMULATION across same-day runs/sessions sharing the dir.
  The fix is writer-agnostic either way.

## Fix

`scripts/run-tests.sh` only — harness hygiene, no product/runtime code change:

- When `DATA_DIR` (or `LOG_DIR`) is unset, default it to a fresh per-run `mktemp -d` subdir; explicit
  env overrides are STILL respected and NEVER deleted (documented recovery recipes and measurement runs
  depend on override semantics).
- Delete only the dirs the script created, on EXIT, via ONE merged trap (the pre-existing `rm -f "$OUT"`
  trap and the new cleanup share a single `trap` assignment — a second assignment would replace the first
  and leak `$OUT`).
- bash 3.2.57 constraint: one scalar sentinel `RUN_TMP=""` + `[ -n "$RUN_TMP" ] && rm -rf "$RUN_TMP"`;
  no associative arrays, no `"${arr[@]}"` expansion of a possibly-empty array under `set -u`.
- Everything else unchanged: output capture to `$OUT` + replay, tally guard, exit-code precedence
  (suite first, then guard), `set -uo pipefail`, `cd "$(dirname "$0")/.."`.

Why a fresh dir is safe: `pixabayQuota.json` (and `youtubeQuota.json`) are NOT in `server/paths.ts`
`SEEDABLE_FILES`, so a fresh DATA_DIR seeds from the repo snapshot but starts budgets at `used:0`. The
only test files referencing the shared path: `tests/mediaDurationCap.test.ts:180`
(`process.env.DATA_DIR || '/tmp/riffle-test-data'` — env wins under the fix; compatible) and
`tests/phase6.test.ts:111` (comment only). Cost: one ~16MB snapshot copy per run (negligible).
SIGKILL leaks the temp dir to /tmp (OS reaps) — same posture as the existing `$OUT` trap.

The budget guard in `server/mediaSources/pixabay.ts` stays EXACTLY as-is;
`tests/interactiveMediaPriority.test.ts:31` and its sibling "floors must keep rejecting" pin guard its
behaviour. `/tmp/riffle-test-data` is live shared state (sibling sessions + dev servers write it); the
fix stops using it, it does not clean it.

## Verification record (2026-12-17, worktree t_91ebcf77, branch based on main @ eeb8804)

All runs governed by the step-0 quiet-window check (`ps` scan for `run-tests|node --import tsx --test`
before every suite run; never a second suite concurrently).

1. **Syntax:** `bash -n scripts/run-tests.sh` — clean.
2. **Repro of the failure shape via the override path:** a fresh dir seeded with
   `{"date":"2026-12-17","used":80}` pointed at `tests/interactiveMediaPriority.test.ts` via
   `DATA_DIR=$TMP LOG_DIR=$TMP node --import tsx --test …` fails exactly as predicted:
   `interactiveMediaPriority.test.ts:31` — `AssertionError: false !== true`. Proves both the
   mechanism (a persisted `used >= 80` file poisons the assertion) and that explicit overrides are
   unchanged/respected. The quiet-window gate also proved itself live: the first run attempt
   aborted cleanly when three sibling suites were in flight.
3. **Run 1** (bare `npm test`, fresh per-run DATA_DIR): `tests=976 pass=972 fail=0 skipped=4
   cancelled=0`, tally guard PASS, exit 0.
4. **Run 2** (bare `npm test` immediately after, after an 11-minute quiet re-check while a sibling
   suite ran): identical tally `tests=976 pass=972 fail=0 skipped=4 cancelled=0`, tally guard PASS,
   exit 0. **Two consecutive same-day runs green** — the card's done criterion, now independent of
   whatever the shared dir holds.
5. **Isolation proof is structural:** both runs allocate fresh `mktemp -d` dirs and never read
   `/tmp/riffle-test-data`; the shared dir was neither cleaned nor reset.
6. **Gates:** `npm run typecheck` clean; `npm run lint` 0 errors / 52 warnings (all pre-existing,
   none in files this commit touches).

The optional per-run consumption measurement was skipped (sibling-suite activity made a quiet
window unreliable); the Consumption analysis above already carries observed numbers (+13, +26
mid-run; shared counter 13 → 39 during one full-suite window).

## Prevention

- Test harness state is per-run by default: a suite run must not read or write state left by another
  run, session, or worktree. Shared mutable `/tmp` defaults are a landmine class, not a convenience.
- The 2026-12-12 doc named this fix direction ("hermetic per-run state") but shipped unfixed and
  unregistered; recurrence within five days shows open bug docs without a registry entry have no
  forcing function. Every `BUG-*.md` gets a `specs/bugs/registry.yaml` entry the day it is logged.

## Cross-references

- First occurrence: `specs/bugs/BUG-2026-12-12T03-20-27Z__shared-test-data-dir-poisons-pixabay-budget-gate.md`
  (same root cause; status updated to point here).
- Same flaky-gate family: `specs/bugs/BUG-2026-12-09T01-30-00Z__the-a11y-audit-step-fails-on-some-runner-runs-and-passes-on-others.md`.