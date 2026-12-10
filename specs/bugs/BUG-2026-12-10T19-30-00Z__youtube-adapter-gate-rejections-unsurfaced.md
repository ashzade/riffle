# BUG-2026-12-10T19-30-00Z — YouTube adapter drops candidates silently: no per-gate rejection detail in the trace

**Date:** 2026-12-10
**Severity:** medium
**Priority:** P2
**Scope:** `server/mediaSources/youtube.ts`, `server/mediaSources/index.ts` (`runAdapter`), `server/types.ts` (`MediaTraceStep`), `scripts/media-funnel-report.ts`
**Status:** fixed — 2026-12-10, branch feat/yt-gate-rejections (RED: 5/6 in tests/youtubeGateRejections.test.ts failed with empty `rejected` → GREEN 6/6)
**Story:** fix

## Symptom

After the e11s01/e11s03 quality gates deployed, the Dec 9 prod YouTube
hit-rate fell to **5% (1 hit / 18 empty)** and the trace log gives operators
nothing to work with: when the adapter's gate chain drops every candidate,
`logs/media_resolution.jsonl` records only

```json
{"source":"youtube","status":"empty","candidates":0,"rejected":[]}
```

There is no way to tell **which** gate emptied the search — blocked ids,
farm channels, `YOUTUBE_MIN_VIEWS`, the R9 `topicCategories` overlap, the
channel floor, the R10 judge, or the plain duration/relevance gates — so the
gates cannot be diagnosed or tuned from the trace.

## Evidence

| Date | YouTube steps | Hits | Empty | Hit rate | Note |
|------|---------------|------|-------|----------|------|
| Dec 9 | 18 | 1 | 17 | **5.2%** | day after e11s01/e11s03 gates deployed; every empty step: `candidates: 0`, `rejected: []` |

- Trace analysis of `logs/media_resolution.jsonl`: all 17 Dec 9 empty steps
  carry zero rejection detail — the reason for each drop existed only inside
  the adapter's silent `continue` chain and was discarded.
- `server/mediaResolver.ts` only records rejection detail for its own
  resolver-side gates (`rej(...)`); `runAdapter` built its trace step with an
  always-empty `rejected` array.

## Root cause

The YouTube adapter (`server/mediaSources/youtube.ts` `search()`) filters
candidates through a long chain of silent `continue` statements (blocked
IDs, farm channels, reported/dead URLs, `maxDurationS`, commercial
patterns, `minRelevance` coverage, R8 audio-language, `isSlop`,
`minViews=10000`, R9 `topicCategories` overlap, 60 s minimum, the R9
channel floor via `applyChannelFloor`, and the R10 judge via
`judgeVideoCandidates`). None of the drops were counted or returned, and the
adapter framework (`runAdapter` in `server/mediaSources/index.ts`) had no
channel for adapter-internal rejection detail — so an all-dropped search was
indistinguishable from a search that genuinely found nothing.

### Secondary finding fixed here: header comment contradicted the code

The file-header comment in `server/mediaSources/youtube.ts` claimed the
default license mode was `embeddable`, but `getYouTubeConfig()` has defaulted
to `cc_only` (with a single `embeddable` fallback search after a true-empty
CC search). Comment aligned to the code; **no behavior change**.

**Ops note:** because the default is load-bearing, ops should set
`YOUTUBE_LICENSE_MODE` explicitly in the Render env so the deployed behavior
is declared rather than implicit.

## Fix plan (TDD, as landed)

1. **RED** — `tests/youtubeGateRejections.test.ts` (pattern from
   `tests/youtubeQuality.test.ts`, stubs `globalThis.fetch`): run
   `youtubeAdapter` **through `runAdapter`** and assert the trace step's
   `rejected` array carries per-gate counts (min_views / slop / min_duration
   / blocked_id / farm_channel / channel_floor / judge), that a clean hit
   reports no rejections, and that plain `search()` still returns an array.
2. **GREEN** — counters returned alongside candidates (preferred design):
   - `server/mediaSources/index.ts`: new `AdapterSearchOutcome`
     (`{ candidates, rejections? }`) and an **optional** `searchDetailed()`
     on `MediaSourceAdapter`; `runAdapter` prefers it when present and
     appends its `rejections` to the trace step's `rejected` array.
     Existing adapters keep the plain-array contract untouched. (The
     `AdapterSearchResult` type in `server/mediaSources/types.ts` belongs to
     the separate `wikimediaCommons`-style adapter stack, which the YouTube
     adapter does not use, so it was left alone.)
   - `server/types.ts`: `MediaTraceStep.rejected` entries gain an optional
     `count`; `MediaRejectionReason` gains the adapter-internal gate reasons
     (`farm`, `missing_detail`, `audio_language`, `slop`, `min_views`,
     `channel_floor`, `judge`) alongside the existing resolver-side ones.
   - `server/mediaSources/youtube.ts`: the gate chain moved into
     `ytSearch(topic, ctx, bump)`; every `continue` (plus the channel floor
     and judge drops) bumps a gate counter. `searchDetailed()` returns one
     aggregated entry per gate that fired (`{ reason, id: gate, count }`);
     plain `search()` passes a no-op bump. Counters are per-search locals —
     no module state, no config.
   - `scripts/media-funnel-report.ts`: tallies `count` on counter entries and
     lists the new reasons so the funnel report stays complete.

## Explicitly out of scope

- **The Dec 5 upstream ingest-volume collapse** — a separate supply problem;
  this ticket only makes gate attribution visible.
- **Threshold tuning** of the R8/R9/R10 gates (e.g. whether `minViews=10000`
  or the R9 `topicCategories` overlap is *too* aggressive) — decide that from
  the now-visible counters as a follow-up; no gate value changes here.
- The Dec 9 hit-rate recovery itself — diagnosis data only; tuning follows.

## Evidence index

- `server/mediaSources/youtube.ts` — gate chain (`continue` sites), `applyChannelFloor`, judge call.
- `server/mediaSources/index.ts` — `runAdapter` trace-step construction (was `rejected: []` always).
- `server/mediaResolver.ts:665` — `rej('not_gated', 'selective spend')` shape this design mirrors.
- `logs/media_resolution.jsonl` — Dec 9: 18 YouTube steps, 1 hit, 17 `empty` with empty `rejected`.