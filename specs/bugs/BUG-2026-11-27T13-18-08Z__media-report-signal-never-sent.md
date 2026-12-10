# BUG-2026-11-27T13-18-08Z: the client never sends media_report, so reports cannot evict an asset

**Story:** e03s03 — the media_report signal its affordance work was supposed to emit.
**Status:** fixed (2026-12-09 — fix/media-report-signal, tests/mediaReportSignal.test.ts)
**Found by:** `slice-tasks` while scoping e03s03 (report affordance clarity).
**Component:** `src/components/media/RiffleMediaViewer.tsx` → `src/services/mediaSignal.ts` → `server/mediaIndex.ts`
**Severity:** medium — the user-visible part of a report works; what is dead is the ranking signal behind it.

## Symptom

`server/mediaIndex.ts` implements two report-aware rules:

```ts
// :192  promotion guard
if (!a.verified && a.impressions >= PROMOTION_IMPRESSIONS && a.failures === 0 && a.reports === 0) {
// :197  eviction
if (a.failures >= EVICTION_FAILURES || a.reports >= 2) {
```

Neither can ever fire on reports. The `reports` counter is incremented in exactly one
place, `recordSignal` at `server/mediaIndex.ts:230`, which is reached only by a
`media_report` event on `POST /api/media/signal`. No client code emits one:

```
$ grep -rn "type: 'media_report'" src/ | wc -l
0
$ grep -rn "sendMediaSignal(" src/ | grep -v "export function"
src/components/media/RiffleMediaViewer.tsx:170:  … type: 'media_view', dwellMs
src/components/media/RiffleMediaViewer.tsx:178:  … type: 'media_complete', dwellMs, completed: true
```

`MediaSignal['type']` (`src/services/mediaSignal.ts:17`) declares `media_report`,
`media_fail` and `media_retry`, and the module header claims the batcher flushes
"media_view (with dwell) / media_complete / media_fail / media_retry / media_report
events". Two of the five are implemented; three are dead declarations.

## Root cause

The reporting paths were built against the blocklist, not against the signal batcher.

- `handleReportMedia` (`RiffleMediaViewer.tsx:701`) suppresses locally, calls
  `reportMediaFailure` → `POST /api/media/failure`, and `reportMediaToServer` →
  `POST /api/report`.
- `handleSheetReport` (`:750`) does the same minus `reportMediaFailure`.

Neither calls `sendMediaSignal`, although both already hold the canonical key the
index is keyed by (`activeMediaId` / `allKeys`). So a reported asset keeps its
`verified` flag and its slot in the index entry, and the `reports === 0` promotion
guard is vacuous — an asset that two readers rejected can still be promoted.

## Consequence, bounded

Contained, not catastrophic: reported keys are enforced elsewhere, which is why this
is medium rather than high.

- `POST /api/report` writes every key to the permanent global store
  (`server/reportedMediaStore.ts`) and `stripReportedMediaFromPool()` drops the asset
  from the live pool (`server.ts:832-877`).
- The resolver refuses reported assets outright — `isMediaDeadOrReported` at
  `server/mediaResolver.ts:118-127`.
- `tests/mediaReporting.test.ts:146` asserts reported media is never served to any
  user.

What is lost is the *learning* half of Phase 8: index-served candidates and
`applyPromotion` never see reader rejection, so an asset reported as irrelevant keeps
competing on impressions and dwell alone.

## Fix shape

Emit the signal the type already promises from both handlers, reusing the key set they
already computed:

```ts
for (const key of allKeys) sendMediaSignal({ ...buildSignalBase(), type: 'media_report', assetKey: key });
```

Then decide, deliberately and once, whether `media_fail`/`media_retry` are also owed a
signal — `reportMediaFailure` already writes the failure log that drives
`getFailedUrls()`, so the index's own `failures` counter is a second opinion rather
than the only path. If those two stay unimplemented, drop them from the union and the
module header so the declaration stops lying about the batcher.

## Verify

→ verify: `grep -rn "type: 'media_report'" src/ | grep -v mediaSignal.ts | grep -q .`
→ regression: `npx tsx --test tests/mediaReportSignal.test.ts` (4 tests: promotion guard, eviction, both handlers emit, union honesty)

## Resolution (2026-12-09)

Both handlers now emit exactly **one** `media_report` signal per report action —
a deliberate deviation from the per-key loop sketched above. Emitting one signal
per key would conflate key count with report count: a single asset carries
several keys (yt id, poster URL, canonical id), so one reader tap would
immediately satisfy the `reports >= 2` eviction threshold. The server route
already expands `assetKey` via `extractMediaKeys` for matching, so one event is
sufficient and the promotion guard / eviction behave as designed.

`media_fail` / `media_retry` were **dropped** from the client union and module
header rather than implemented: `reportMediaFailure` already covers the failure
path via `POST /api/media/failure`, and keeping the declarations would let the
type keep lying about the batcher. The server-side branches in
`mediaIndex.ts` remain harmless (no client emits those events).
