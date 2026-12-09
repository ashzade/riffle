# Story e11s01 — Hard duration cap at the choke point + adapter duties

**Epic:** e11-media-video-policy · **Spec:** `specs/tech-architecture/media-video-policy.md` §3A (R1–R4), §7 decisions
**Type:** fix (policy enforcement) · **Risk:** P0 (media choke point, external adapters, client embed change) · **BCPs:** 6
**Critic pass:** architect-critic audit folded in (11 findings; 2 BLOCKERs resolved by task 6 and the expanded task 8).

## Context

The shared duration gate (`server/mediaScoring.ts` `passHardGates`) rejects only
`durationSec !== undefined && durationSec > cap`, so every source that does not
populate `durationSec` serves videos of any length. Commons
(`mediaSources/commons.ts`) never fetches duration even though its existing
`iiprop=extmetadata` call already returns `Length`; the registered archive adapter
(`mediaSources/archive.ts`) fetches file metadata containing `length` and ignores it;
curated videos (`mediaSources/youtubeCurated.ts`) default missing `durationSec` to
`0`, and the curated-channels path parses `playlistItems` bucket strings
(`short/medium/long`) as ISO-8601 (via the private `parseDuration`, which mangles
them), yielding `Infinity` — rejecting everything. The fact-video path
(`articleMedia.ts` → `contentPool.ts` `galleryFromArticleMedia`/`assignFactMedia`)
serves `type === 'video'` gallery items with **no gate at all** and never parses
`Length`. Meanwhile the resolver computes a trim window (`_ytStart` →
`youtubeStart`) that only survives on the *hunt* winner path and dies in every
card-facing type, and the embed URL has no `start=` param. The asset index
(`server/mediaIndex.ts` `lookupIndexedAsset`) re-serves stored videos without any
duration re-check.

**Decision (2026-12-09, §7):** strict mode — unknown-duration videos are rejected
outright; no fetch-then-reject path. R3's adapter fixes keep legitimate assets out
of that bucket.

**Critic decision (2026-12-09):** fact-video gating (finding 1) is IN this story,
not a sibling: R1 otherwise rejects all seed videos while the ungated
`assignFactMedia` path keeps serving them — an incoherent middle state.

## Zoom-out check (existing modules)

- **`server/mediaScoring.ts`** — purpose: the ONE choke point applying hard gates +
  cross-tier scoring to every adapter candidate. Callers: `mediaResolver.ts`
  (`resolveMediaForCard` ×2, `searchMediaCandidates`), tests. Contracts:
  `GateResult { ok, reason? }` (`'duration'` already in the enum,
  `server/types.ts:217`); scoring weights otherwise unchanged.
- **`server/mediaResolver.ts`** — purpose: per-card media cascade. Callers:
  `contentPool.ts`, `deckPipeline/`. Contracts: `ResolvedMedia.youtubeStart?`
  (`mediaResolver.ts:138`) — today only hunt winners populate it; this story makes
  every winner path populate it and it survive into card payloads.
- **`server/mediaIndex.ts`** — purpose: persistent verified-asset cache. Two read
  sites (`mediaResolver.ts:466`, `contentPool.ts:2046`); `IndexedAsset.kind` and
  `durationSec` already stored (`mediaIndex.ts:39,159,166`).
- **`server/articleMedia.ts` + `server/contentPool.ts`** — purpose: article gallery
  and fact-card media assignment. `articleMedia.ts:134` already requests
  `iiprop=…|extmetadata`; `ArticleMediaItem` carries no `durationSec`. The
  `assignFactMedia`/`galleryFromArticleMedia` path bypasses `gateAndScore`
  entirely (critic finding 1).
- **`src/components/media/RiffleMediaViewer.tsx`** — purpose: media rendering.
  Embed URL built inline (~line 1206); extraction to a named-export pure builder
  keeps it testable.

## Requirements (delta tags)

#### MODIFIED: Hard duration gate rejects unknown durations
**Before:** `passHardGates` rejects a video only when `durationSec` is defined and
`> YOUTUBE_MAX_DURATION_S` (600); `undefined` passes.
**After:** a `kind === 'video'` candidate is rejected with reason `duration` when
`durationSec` is `undefined` OR `> MEDIA_VIDEO_MAX_DURATION_S` (default 600;
`YOUTUBE_MAX_DURATION_S` kept as deprecated fallback alias via one shared
`videoMaxDurationS()` helper that also backs `getYouTubeConfig().maxDurationS`, so
per-module semantics cannot drift — critic finding 7). Images unaffected.

#### ADDED: Card-friendly target window with live trim window
**Before:** `_ytStart` set only by the YouTube adapter and read only on the hunt
winner path; no card-facing type carries `youtubeStart`; embed plays from 0:00.
**After:** `MEDIA_VIDEO_CARD_TARGET_S` (default 120): videos above target receive a
score penalty (replacing the old `≤90 → +0.1 / >300 → −0.1` block with one
target-driven ladder — critic finding 6), and `youtubeStart` is populated on EVERY
winner path, carried through all card-facing types and persistence, and emitted as
`start=` on the embed URL.

#### MODIFIED: Adapters and gallery paths populate real durations or are rejected
**Before:** Commons never sets `durationSec`; archive adapter ignores fetched
`length`; curated videos default missing duration to `0`; curated-channels bucket
strings fail ISO parsing; `articleMedia.ts` never parses `Length` and
`assignFactMedia` serves videos ungated.
**After:** Commons parses `extmetadata.Length` (zero extra quota); archive reads
per-file `length`; curated entries without `durationSec` are rejected + logged;
curated channels map buckets to range checks; `ArticleMediaItem` carries
`durationSec`, `galleryToSeedCandidates` sets it, and `galleryFromArticleMedia`
drops video items with no parsable length. Each adapter change ships as a named
pure helper (critic finding 4): `parseCommonsLength`, `parseArchiveLength`,
`curatedBucketDuration`.

#### MODIFIED: Asset index re-gates videos on read
**Before:** `lookupIndexedAsset` checks only dead/reported keys.
**After:** stored video assets (`kind === 'video'` only — fail-open for images and
legacy rows missing `kind`, critic finding 5) failing the R1 duration check are
skipped, via a shared `isVideoDurationAllowed(kind, durationSec)` helper used by
both read sites and `passHardGates`.

## Implementation Steps

1. RED: `tests/mediaDurationCap.test.ts` — `passHardGates` rejects video with
   `durationSec === undefined` and `> cap`, reason `duration`; accepts ≤ cap;
   `MEDIA_VIDEO_MAX_DURATION_S` overrides; `YOUTUBE_MAX_DURATION_S` fallback alias;
   images with no dimensions unaffected → verify: `DATA_DIR=/tmp/riffle-e11s01 node --import tsx --test tests/mediaDurationCap.test.ts`
2. GREEN: R1 + shared `videoMaxDurationS()` / `isVideoDurationAllowed()` helpers in
   `server/mediaScoring.ts`; `getYouTubeConfig().maxDurationS` and
   `youtubeCurated.ts` config read through the helper (finding 7) → verify: step-1 command
3. RED+GREEN: `parseCommonsLength` pure helper + Commons `pageToCandidate`
   integration (valid, malformed → undefined, absent → undefined → R1 rejects) → verify: step-1 command
4. RED+GREEN: `parseArchiveLength` pure helper + `archive.ts` integration
   (missing length → `durationSec` undefined → R1 rejects) → verify: step-1 command
5. RED+GREEN: `curatedBucketDuration` pure helper (`short`/`medium` pass to min/max
   gate, `long` rejected); `youtubeCurated.ts` rejects entries without
   `durationSec` + logs; replaces the `?? 0` default and the bucket-as-ISO bug → verify: step-1 command
6. RED+GREEN (critic BLOCKER 1): `articleMedia.ts` parses `extmetadata.Length` into
   `ArticleMediaItem.durationSec`; `galleryToSeedCandidates` sets it;
   `galleryFromArticleMedia` drops video items without a parsable length (closes
   the ungated `assignFactMedia` fact-video path) → verify: step-1 command
7. RED: `buildYouTubeEmbedUrl(videoId, start?)` named pure export emits `start=`
   only for positive finite start → verify: `DATA_DIR=/tmp/riffle-e11s01 node --import tsx --test tests/mediaEmbedStart.test.ts`
8. GREEN (critic BLOCKER 2 — full plumbing): populate `youtubeStart` on every
   winner path (hunt AND cheap-fan-out/`bestCheap`, recomputing from `durationSec`
   when `_ytStart` is absent); add `youtubeStart` to `RiffleCard`/`RiffleFact`
   (`server/types.ts`), `FeedCard`/`TopicDirectoryItem` (`src/types/index.ts`),
   `ResolvedMediaPayload` + `resolveTopicMediaInPlace`
   (`src/services/wikipediaService.ts`), `SlideMediaWrite`/`deckExtras`
   (`server/archiveStore.ts`, `mediaGaps.ts`), and the contentPool apply sites
   (`contentPool.ts:707,1128,2147,2162,2464`; `deckPipeline/index.ts:530-535`);
   pool-JSON persistence round trip pinned by test; wire the viewer embed via the
   builder → verify: `DATA_DIR=/tmp/riffle-e11s01 node --import tsx --test tests/mediaEmbedStart.test.ts && npm run typecheck`
9. RED+GREEN: replace the existing video-duration block in `computeVisualScore`
   with one target-driven ladder (`<=90 → +0.1`, `> target → −0.1`,
   `> 2×target → −0.2`; `MEDIA_VIDEO_CARD_TARGET_S` default 120), pin the full
   boundary matrix (no stacking with the old 300 s rule — critic finding 6) → verify: step-1 command
10. RED+GREEN: `lookupIndexedAsset` skips stored `kind === 'video'` assets failing
    `isVideoDurationAllowed` (fail-open for non-video kinds); update the
    `contentPoolSeams.test.ts:348-377` fixture to carry `durationSec` and add a
    sibling test pinning that a stored video with undefined/over-cap duration is
    skipped while an image without duration is still served (critic findings 3, 5) → verify: step-1 command + `node --import tsx --test tests/contentPoolSeams.test.ts`
11. R11: re-point `docs/` comment citations in touched files to
    `specs/tech-architecture/media-video-policy.md` — widened pattern covering
    `docs/media*`, `docs/more-media.md`, `docs/riffle-ux-ui-fixes.md`,
    `docs/mixed-media.md` (critic finding 10) → verify: `! grep -rnE 'docs/(media|more-media|riffle-ux|mixed-media)' server/mediaScoring.ts server/mediaResolver.ts server/mediaSources/ src/components/media/RiffleMediaViewer.tsx`
12. Funnel evidence + full Preflight: capture `npm run media:funnel` before/after
    delta of `duration` rejections (spec §5, critic finding 9) into
    `specs/verifications/e11s01-funnel-evidence.md`, then Preflight → verify:
    `npm run typecheck && npm run lint && npm test`

## Verification Script (manual)

1. `npm run dev`; resolve a topic whose Commons footage is long (e.g. any Wikidata
   P10 documentary) → resolution trace shows `duration` rejection.
2. A YouTube video 3–10 min long serves with `start=` in the iframe src — including
   when it wins via the cheap fan-out, not just hunt.
3. `data/youtubeSources.json` entry missing `durationSec` does not serve; a log
   line names it.
4. A fact card whose article gallery holds a video serves it only when the gallery
   metadata carries a parsable ≤600s length.

## Out of scope

- R5–R7 (Commons relevancy) and R8–R11 (YouTube heuristics, Gemini judge) —
  stories e11s02/e11s03.
- Purging `data/mediaIndex.json` on disk (read-path re-gate makes stale entries
  inert; disk hygiene optional).
- The dead `internetArchive.ts` / `wikimediaCommons.ts` modules (unregistered).
- `VERIFIED_TOPIC_VIDEOS` manual override (`mediaResolver.ts:214-241,366-390`):
  served without gates by design — the list is hand-curated; revisit only if it
  grows (critic finding 8).
- Pexels ambient path (`MEDIA_FLAG_AMBIENT_BG`, default off) — direct
  `pexelsAdapter.search` without `passHardGates`; gated off by default (finding 8).
- `backfillFactMedia` assigning a picked video gallery item as `mediaType:'image'`
  (`contentPool.ts:2632-2641`) — pre-existing quirk, logged as
  `specs/bugs/BUG-2026-12-09T…fact-video-rendered-as-image.md` rather than fixed
  here (critic finding 11).

## Risks

- **Hit-rate dip:** strict R1 rejects Commons videos with missing `Length`.
  Mitigation: tasks 3–6 land in the same story; funnel delta quantified in task 12.
- **Client embed change:** `start=` interacts with `loop=1&playlist=`; manual
  browser check in the verification script covers it.
- **Env drift:** alias semantics pinned by test (task 1) and shared helper (task 2).
- **Plumbing breadth (task 8):** five type surfaces + persistence; a missed site
  degrades to today's behavior (plays from 0:00), never an error — detect via the
  persistence round-trip test.
