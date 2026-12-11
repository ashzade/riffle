# BUG-2026-12-11T15-00-00Z — the gap-queue retry bound never engages, and four dead adapters still cost every fan-out

**Date:** 2026-12-11
**Severity:** medium
**Priority:** P2
**Scope:** `server/mediaGaps.ts` (queue persistence/restore), `server/mediaSources/index.ts` (adapter fan-out gate)
**Status:** fixed
**Story:** hygiene — pipeline throughput (follow-up to BUG-2026-12-11T12-56-00Z and BUG-2026-12-11T04-22-00Z)

## Part A — the 4-attempt cap never engages (attempt history is lost)

### Symptom

`data/mediaGapQueue.json` showed the per-slot attempts distribution stuck at
**{0: 216, 1: 39}** — nothing above 1 — across weeks, despite
`MAX_SLOT_ATTEMPTS = 4` with a 30-day terminal re-check
(BUG-2026-12-11T12-56-00Z §4). One title was re-processed 100+×/day: the
re-queue loop is real, but bounded per process and unbounded in aggregate.

### Root cause — two attempt-loss paths in `server/mediaGaps.ts`

1. **Last-writer-wins clobber.** The queue is loaded once at boot
   (`restoreMediaGapQueue`) and persisted whole (`persist`, debounced 2 s +
   end-of-pass). When several dev instances share `data/`, an instance holding
   a stale in-memory snapshot persists over the file and rolls back — or
   erases — another writer's attempt history.
2. **Restart drops cooling slots.** `restoreMediaGapQueue` skipped every
   persisted slot still inside its cooldown window
   (`attempts > 0 && now - lastAttemptAt < wait` → `continue`). The dropped
   history meant the archive sweep re-derived the same slot with `attempts: 0`
   on the next pass — so a restart inside the cooldown window reset the
   counter to zero, and the cap could never accumulate to 4.

### Fix (TDD, minimal — no locking, no new config)

Production is a **single** Render instance, so distributed locking is the
wrong tool; the clobber is (a) a multi-dev-instance artifact and (b) state
loss across restarts. The minimal robust fix is to make persistence
merge-on-write and restore lossless:

- `persist()` now does a **read-modify-write**: `mergePersistedGaps()` folds
  the on-disk queue into the in-memory one before writing — per slot it keeps
  the **higher attempt count** and the **newer timestamp**, and re-adds slots
  only this instance never saw. A stale snapshot can no longer reset history.
  Known trade-off: a slot another instance just *filled* may resurrect for one
  wasted attempt cycle before being deleted again — cheaper and simpler than a
  file lock, and bounded by `MAX_SLOT_ATTEMPTS` now that the merge holds.
- `restoreMediaGapQueue()` restores **every** persisted slot, cooling ones
  included, with its attempt history. Cooldown is already enforced at pick
  time (`pickReadySlots`) — enforcing it a second time at load only destroyed
  history.

### Tests

`tests/mediaGapQueuePersistence.test.ts` (RED before the fix, green after):

- *persist: a stale in-memory snapshot does not roll back attempt history on
  disk* — failed with `a stale writer must not roll back another writer's
  attempts` (file showed `attempts: 1` instead of `3`).
- *restore: attempt history survives a restart while the slot is still
  cooling* — failed with `restored 0` (the cooling slot was dropped).

Existing `tests/mediaGaps.test.ts` (14 tests, incl. the round-trip and
cooldown tests) stays green.

## Part B — four chronically dead adapters still run in every fan-out

### Evidence (BUG-2026-12-11T04-22-00Z, local `logs/media_resolution.jsonl`)

| Adapter | Result | Cost |
|---------|--------|------|
| `loc` | **100% error rate** (1869/1869 errored) | ~1–2 s per resolution |
| `europeana` | **100% error rate** (1243/1243 errored) | ~1–2 s per resolution |
| `smithsonian` | **0.4% hit rate** (7657/7693 empty) | ~1–2 s per resolution |
| `archive` | **0 hits in 2373 resolutions** | ~1–2 s per resolution |

The error rates scale with volume back to Nov 16 — chronic adapter rot, not a
regression — yet each still occupies a slot in the parallel cheap fan-out
(`applicableAdapters` → `runAdapter` in `server/mediaResolver.ts`), inflating
tail latency for zero yield.

### Fix

`server/mediaSources/index.ts` gains one documented constant,
`DISABLED_ADAPTER_IDS = { loc, europeana, archive, smithsonian }`, checked in
`applicableAdapters()` next to the existing `isAdapterEnabled` kill switch.
This reuses the module's existing gate point rather than adding config:

- The adapters stay **registered** (`registerAdapter` untouched) — the code
  path is intact; re-enabling one is deleting its id from the list (or, for
  an emergency, the `MEDIA_SOURCE_<ID>` env kill switch still applies on top).
- Note: the `europeana` adapter in the fan-out is the one from
  `mediaSources/optional.ts`; `mediaSources/internetArchive.ts`
  (`id: internet_archive`) is not registered anywhere, and the dead archive
  adapter is `mediaSources/archive.ts` (`id: archive`).

### Test

`tests/deadAdaptersDisabled.test.ts` (RED before the fix —
`loc must not run in the default fan-out` failed): the four ids are excluded
from `applicableAdapters()` while a control adapter still runs, and all four
remain in the registry.

## Expected impact

- **Retry churn bound:** slots that fail 4× move to the 30-day terminal
  re-check for real; the {0: 216} pile and the 100+×/day title churn stop.
- **Fan-out latency:** up to 4 × ~1–2 s adapter slots removed from the
  parallel cheap fan-out (the fan-out is parallel, so the win is tail
  latency and upstream request volume, not strict serial time), plus zero
  wasted loc/europeana error round-trips.

## Verification

- `tests/mediaGapQueuePersistence.test.ts`, `tests/deadAdaptersDisabled.test.ts`,
  `tests/mediaGaps.test.ts` — green.
- Trace lines in `logs/media_resolution.jsonl` are `caller`/`pid`-tagged
  (commit 78381c3) — post-deploy, `source: loc|europeana|archive|smithsonian`
  trace steps should stop appearing for ingest resolves.