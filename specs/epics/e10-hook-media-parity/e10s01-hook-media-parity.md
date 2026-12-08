# Story e10.1 — Hook media parity: the first card sources media like every other card, video first

**type:** dev
**risk:** P1
**context:** domain
**epic:** e10 · **delta:** ADDED · **depends_on:** —
**status:** implemented (develop-tdd, tasks 1-6 green; task 7 hygiene in flight) — tasks in `e10s01-hook-media-parity-tasks.yaml`

## 1. Business narrative

A topic's first card (the hook) is the reader's first impression of the deck, yet today its media
is sourced through a different path than every other card. The request, in the owner's words:

> A topic's first card's media should have the same logic as every other card, but prioritize
> video if a relevant video is found. Right now it seems to source the image (if there is no
> video) differently than non-intro cards.

### What the code does today (verified at HEAD, 2026-12-08)

**Non-intro (fact) cards** source media from scored, verified candidates only:

- Ingest: `assignFactMedia` matches the article's in-article gallery (section/keyword relevance,
  `server/contentPool.ts:1098`). Facts with no gallery match stay `text_dominant`.
- Backfill / gap engine: `searchMediaCandidates` (scored pool; Commons / entity media),
  `backfillFactMedia` (gallery cycling, then one budgeted candidate search).
- Never any raw, unscored lead-image shortcut; unresolved facts render as text-only pacing cards —
  the deliberate fallback (`src/utils/mediaCadence.ts` `applyTextOnlyFallback`).

**The hook (first) card** sources media through paths facts never get:

1. **Unverified lead-image bypass at ingest** — `fetchWikipediaCard` (`server/contentPool.ts:890`,
   not `curateArticleWithAi`, which lives in `server/aiCurator.ts` and never touches media) passes
   the article lead image as `fallbackImageUrl` (`server/contentPool.ts:1113-1120`), and then assigns
   `resolvedMedia.mediaUrl || candidateSafeImage` (`:1122-1129`): when the resolver finds
   nothing, the hook still renders the raw Wikipedia lead image, outside the scored pool, with
   no relevance scoring and no license verification (mediaResolver step 8 labels it
   "unverified here"). Fact cards in the identical situation stay text-only.
2. **Deck-pipeline hook** — `deckCardFromDocument` stamps the hook with the chapter-0 image
   directly (`server/deckPipeline/index.ts:271-276`): tier 4, image-only, no resolver cascade,
   no video probe, no scoring.
3. **Seed topics** — hook media comes from hand-curated seed data, not the sourcing pipeline.

The video-first half of the request is already true where the full resolver runs
(`server/mediaResolver.ts` resolves video before image), but the two image shortcuts above run
with no video probe at all.

### Requested behavior

- **R1 — Shared sourcing logic.** The hook card resolves media through the same pipeline every
  other card uses: the same gates (sensitive-subject, safety), the same scored candidate pool
  (article gallery seeds, Commons/entity candidates), and the same tier and attribution stamping.
- **R2 — Video first for the hook.** When a relevant video passes the gates, the hook prefers it
  over any image. (Preserved from today's resolver cascade; must hold on every hook path,
  including the deck-pipeline import path.)
- **R3 — Image fallback parity.** When no video is found, the hook's image comes from the same
  scored selection the other cards use. The hook does not receive a lead-image shortcut that
  bypasses the candidate pool.
- **R4 — Honest fallback.** When the shared logic finds nothing for the hook, the card renders
  the deliberate text-only / gradient fallback — the same terminal state any card reaches —
  rather than an unscored image.

### Out of scope

- Changing how fact cards source media (they define the shared logic; they do not change).
- Adding video search to fact cards (video-first priority is a hook-card requirement).
- License-verification changes; the resolver's license gates are untouched.
- Seed-topic hand-curated media (explicitly curated data, not sourcing).

## Acceptance criteria

- A hook card whose topic has a gate-passing relevant video renders the video (poster + player),
  on every ingest path.
- A hook card whose topic has no video renders an image chosen from the scored candidate pool,
  with the same tier/attribution stamping fact-card images get — never the raw lead image while a
  scored candidate exists, and never the raw lead image where a fact card would have stayed
  text-only.
- A hook card with no candidate at all renders the existing text-only fallback; the feed renders
  it without error and the deck still swipes.
- Existing regression tests for `resolveMediaForCard`, the gap engine, and media re-resolution
  stay green; new tests pin the hook's image selection to the scored pool.

## Open questions for Gate 2 (plan) — answered by the plan, 2026-12-08

1. **Deck-pipeline hooks resolve at import, not via the upgrade pass.** The resolver runs inside
   the async `importDeckDocuments` (one call per genuinely new/changed document, after the safety
   gate), never inside the pure `deckCardFromDocument`. The tier-4 upgrade pass stays as a later
   safety net but does *not* count as "the same logic": it fires after the fact and cannot
   satisfy "video renders on every ingest path". Pinned by BCP 3/4 tests.
   **Legacy migration:** the `deckContentHash` fast path fingerprints the *document*, not the
   stamping code, so pool rows already imported with the tier-4 chapter-0 stamp will skip
   rebuild. Convergence is owned by the upgrade pass: an existing tier-4 hook is an
   `isUpgradeCandidate` (`contentPool.ts:2354`) and is replaced only via `isStrictlyBetter`
   (`:2374`) — pinned by a characterization assertion in the parity test, not assumed.
2. **Serve-time behavior confirmed:** `topic.leadImage` is derived solely from the hook card's
   own fields (`feedService.ts:521`), so a media-less hook yields `leadImage: ''` and
   `RiffleMediaViewer` (`:263`) has nothing to resurrect — the gradient plate renders. No
   production edit anticipated; pinned by characterization tests (BCP 5). `applyTextOnlyFallback`
   only relabels media-less cards; it never invents a URL.
3. **Budget/quota: no new quota path.** Ingest already calls `resolveMediaForCard` once per
   topic (the edit removes an argument and actually *saves* resolver step-8 work); video hunts
   remain gated by `youtubeSpendAllowed`/`pixabaySpendAllowed`; import-time resolution is capped
   by the auto-import `limit ?? 10` and the unchanged-document fast path; extra text-dominant
   hooks land in the existing bounded upgrade pass (`MEDIA_UPGRADE_*`/`MEDIA_GAP_*` caps,
   `server/mediaConfig.ts:158-196`). Pinned by tests (BCP 6) instead of new config.

## Changelog

- 2026-12-08 — Gate 1 spec sync. New story spec created from the owner's request: hook media
  must use the shared card sourcing logic with video-first priority; the lead-image bypass at
  ingest (`contentPool.ts:1113-1133`) and the deck-pipeline tier-4 hook stamp
  (`deckPipeline/index.ts:271-276`) recorded as the divergent paths. Awaiting Gate 2 approval
  before branching or planning code.
- 2026-12-08 — Gate 2 plan (branch `feat/e10s01-hook-media-parity`, baseline green: typecheck
  clean, lint 0 errors / 50 warnings, 710 tests / 706 pass / 0 fail / 4 skip). Function
  attribution corrected (`curateArticleWithAi` → `fetchWikipediaCard`). §3 questions answered and
  pinned in `e10s01-hook-media-parity-tasks.yaml` (7 tasks, failing ledger): (1-2) remove the
  ingest lead-image shortcut; (3-4) resolve deck-pipeline hooks at import with the chapter-0
  image as a scored seed candidate, legacy tier-4 rows converge via the upgrade pass
  (isUpgradeCandidate + isStrictlyBetter, pinned); (5) serve-time characterization (no lead-image
  resurrection); (6) budget/quota absorption; (7) spec/state hygiene. Architect-critic verdict
  REJECTED with 5 mandatory fixes (tasks.yaml missing, legacy fast-path edge case unowned,
  nonexistent-assertion clause, BCP 1 blast radius under-enumerated, state.yaml handoff mismatch);
  all five resolved in this capsule before code.
- 2026-12-08 — develop-tdd GREEN, tasks 1-6. (1) The ingest lead-image shortcut
  (`candidateSafeImage` fallback in `fetchWikipediaCard`) is deleted; the hook stamps the
  resolver's output verbatim. (2-3) `deckCardFromDocument` no longer stamps the chapter-0 lead
  image; `importDeckDocuments` resolves once per genuinely new/changed document via an injectable
  `resolveHook` (mirroring the assess seam), mode `ingest`, chapter-0 image as a scored seed
  candidate, hook text as context. (4) Legacy tier-4 pool rows stay `isUpgradeCandidate`s and
  converge only via `isStrictlyBetter` (pinned). (5) Serve-time: a media-less hook yields
  `leadImage: ''` and the gradient plate (pinned; no production edit needed). (6) Budget
  absorption: no new quota path — ingest already calls `resolveMediaForCard` once per topic (the
  fix removes an argument, saving resolver step-8 work); import-time resolution is bounded by the
  auto-import `limit ?? 10` and the unchanged-document fast path; leftover text-dominant hooks
  land in the existing bounded upgrade pass (`MEDIA_UPGRADE_BUDGET`/`MEDIA_UPGRADE_MAX_ATTEMPTS`,
  `server/mediaConfig.ts`; the cap is pinned by test). The pre-existing import tests inject a
  no-op `resolveHook` to stay hermetic; a fetch-probe confirmed the default resolver is the only
  path that touches the network, and the two production callers (`server.ts`,
  `scripts/deck-import.ts`) keep it.