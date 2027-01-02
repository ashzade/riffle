# Story e14s01 — First-load weight: prefetch window, batch, and image sizing

**Epic:** e14-first-load-weight · **Source:** `specs/verifications/MOBILE-USER-TEST-2026-12-31.md` finding 2
**Type:** perf (client prefetch + image pipeline) · **Status:** backlog

## Problem

Measured on a real mobile drive (390×844, DPR 3, touch, pre-e13 build):

- 111 requests / ~3.9 MB transferred before real interaction.
- 6 images loaded eagerly at 960 px Wikimedia thumb size, ~170–365 KB each.
- The feed `scrollHeight` grew 1,688 → 13,504 px (~16 panels of 844 px) while idle,
  from background prefetch — far beyond what a reader reaches in a session start.

Suspected causes, all verified in current code (post-e13):

- `PREFETCH_TOPIC_THRESHOLD = 3` (`src/components/FeedContainer.tsx:25`) — a
  load-more batch fires when the active topic is within 3 of the bottom, from both
  the active-index effect and the scroll handler.
- `handleLoadMoreTopics` fetches `TARGET_BATCH_SIZE = 6` (`src/App.tsx:722`); the
  initial boot batch fetches 10 (`src/App.tsx` boot effect). Appending 6 topics per
  prefetch keeps the feed far ahead of the reader.
- `DEFAULT_PREFETCH_COUNT = 2` (`src/utils/mediaPrefetch.ts:10`) warms the next 2
  slides' posters via `Image()` — every additional topic mounted also brings its
  card media into view.
- `getProxiedImageUrl` (`src/utils/imageProxy.ts`) wraps external URLs in
  `/api/proxy-image?url=…` and passes the upstream URL through unchanged — the
  960 px size comes from the stored Wikimedia thumb URLs and nothing resizes
  them. **Do not assume 960 px is wasteful until measured:** at DPR 3 a full-width
  card renders ~1,170 device px, so 960 px may be near-correct for hero cards.
  The sizing decision is evidence-gated (see Scope 3).

## Scope

1. **Baseline measurement (gate).** Reproduce finding 2 on the current build with
   the headless harness (`scripts/lib/headless-browser.mjs`, 390×844, DPR 3,
   fresh profile): record request count, bytes transferred, image widths vs.
   rendered display widths, and `scrollHeight` at 0 s / 10 s / 30 s idle.
   Persist the baseline under `specs/verifications/` (e.g.
   `FIRST-LOAD-BASELINE-2026-12-31.md` or dated equivalent). If the baseline no
   longer reproduces (e13 boot changes may already have cut it), re-scope the
   story before writing tuning code — do not tune against stale numbers.
2. **Right-size the prefetch window and batch.** Tune
   `PREFETCH_TOPIC_THRESHOLD` and/or `TARGET_BATCH_SIZE` (and, if the baseline
   implicates it, the initial boot batch of 10) to a target the plan sets from
   the baseline — e.g. idle growth bounded to one batch, or prefetch only when
   the reader is actually advancing. Preserve: D10 suppression while the topic
   overlay is open; the `< 4 visible topics` proactive load-more floor in the
   boot effect; loader-slide auto-advance; `isFetchingMoreRef` / empty-fetch
   backoff behavior.
3. **Image sizing, evidence-gated.** From the baseline's width-vs-display
   comparison, choose one: (a) leave widths alone and record why; (b) rewrite
   Wikimedia thumb URLs to a smaller width at the proxy boundary or at
   `getProxiedImageUrl` call sites; (c) proxy-side resizing. Any width change
   must keep rendered sharpness on a DPR-3 phone (compare screenshots) and must
   not break non-Wikimedia hosts (NASA, museums, YouTube posters) that pass
   through `getProxiedImageUrl` unchanged today.
4. **Verify.** Unit/contract tests for the new constants and for any URL
   rewriting (Wikimedia thumb rewrite + non-Wikimedia pass-through);
   preflight green; mobile re-drive showing the payload/idle-growth targets
   met and the feed still advancing past the prefetch boundary without a
   loader stall.

## Out of scope

- Findings 1 (onboarding defaults), 5 (topic-boundary affordance), 6 (menu
  overlap / Saved discoverability) — separate stories.
- Feed ranking/scoring, curation, server `/api/feed` response shape.
- Picker prefetch while the topic overlay is open (ADR-0013 D10).
- Boot sequencing / handshake / bookmarks (e13s01, landed).
- New dependencies without a documented reason (check the proxy first).

## Acceptance criteria

- A dated baseline measurement exists in `specs/verifications/` taken on the
  current build, covering requests, bytes, image width-vs-display, and idle
  `scrollHeight` growth.
- After tuning, on the same harness: idle `scrollHeight` growth over 30 s is
  bounded to at most one load-more batch (or the plan's stated target), and
  total bytes before first interaction is reduced vs. the baseline by a
  plan-stated margin (recommendation: ≥ 30% unless the baseline shows the
  weight is dominated by unavoidable first paint).
- Served image widths are justified by the baseline: either unchanged with a
  recorded rationale, or reduced without visible softening on DPR-3
  screenshots and without breaking non-Wikimedia hosts (test-pinned).
- The feed still prefetches before the reader reaches the bottom: advancing
  to the last topic does not hit the loader slide in the mobile re-drive.
- `npm run typecheck && npm run lint && npm test` green.

## Stop conditions

- Baseline does not reproduce → stop, re-scope with the user; do not ship
  tuning against the pre-e13 numbers.
- Any sizing change softens DPR-3 hero cards → revert the sizing part, keep
  the window/batch part if it independently passes.
- Do not touch the D10 suppression window, `warmStartTouchedRef` swap guard,
  or `handleTopicPickerDone` clear-and-refetch behavior.
- Do not add a resizing dependency without documenting why the proxy can't do it.

## Verify

```
npm run typecheck && npm run lint && npm test
```

Plus the mobile re-drive described in Scope 4.

## Implementation Plan (Gate 2, 2027-01-02)

**Baseline evidence** (`specs/verifications/FIRST-LOAD-BASELINE-2026-12-31.md`): 116 requests,
3.99 MB encoded, 7 image requests (1.50 MB), `scrollHeight` 3,376 → 11,816 px between 0 s and
10 s idle, flat 10→30 s. The growth is a single early burst, not continuous prefetching.
Root cause (verified in code): with the 2 warm-start rows, the active-index prefetch effect
(`FeedContainer.tsx:548-558`, `activeTopicIndex >= topics.length - PREFETCH_TOPIC_THRESHOLD`)
is already satisfied at first render, and the boot fetch (`App.tsx`, `fetchRecommendationFeed(…, 10, …)`)
lands concurrently — the feed grows ~10 rows before any swipe. All 6 rendered images display at
390 CSS px (1,170 device px @ DPR 3) and are served at 960 px: below device pixels, above
display pixels.

**Targets (from baseline, acceptance §):** 0→30 s idle growth ≤ one load-more batch
(≤ 4 rows after tuning, i.e. `scrollHeight` growth ≤ 4 × 844 px *beyond the boot batch*);
bytes before first interaction reduced ≥ 30% vs 3.99 MB (≤ ~2.8 MB) — note 92 of 116 requests
are dev-mode Vite scripts, so the production-build re-drive in t6 is the decisive byte check;
feed still advances past the prefetch boundary without hitting the loader slide.

### Requirements (delta)

#### MODIFIED: Prefetch window
**Before:** `PREFETCH_TOPIC_THRESHOLD = 3` at three call sites (active-index effect, scroll
handler, TopicRow end-of-deck check); a load-more batch fires with up to 3 topics of runway,
including on first render with 2 warm-start topics.
**After:** threshold **1** (fire only on the last fetched topic) plus a `topics.length >= 4`
floor in the prefetch triggers — the `< 4` proactive floor stays owned by the boot effect in
`App.tsx` (preserved). D10 overlay suppression, `isFetchingMoreRef`, empty-fetch 4 s backoff,
and loader auto-advance untouched.

#### MODIFIED: Load-more batch size
**Before:** `TARGET_BATCH_SIZE = 6` in `handleLoadMoreTopics`; boot batch of 10.
**After:** `TARGET_BATCH_SIZE = 4`; boot batch **6** (still ≥ the `< 4` floor after a
warm-start swap). Constants hoisted to module scope in `src/App.tsx` so t2 contract tests can
import them instead of scraping source text.

#### ADDED: Wikimedia thumb downsize at the proxy boundary
Rewrite `thumb.wikimedia.org/…/<N>px-<file>` with N > 720 to `720px-` inside
`getProxiedImageUrl` (before wrapping), via a named export
`downsizeWikimediaThumb(url)`. 720 px is 1.85× the 390 CSS display width; non-Wikimedia
hosts, `upload.wikimedia.org` originals, and already-≤720 thumbs pass through unchanged.
No new dependency: the proxy fetches and caches by the rewritten URL as-is; SSRF guard
untouched. If t6 DPR-3 screenshots show softening, revert this part only (stop condition).

### Steps

1. RED: contract tests pinning `PREFETCH_TOPIC_THRESHOLD === 1`, batch constants
   (`TARGET_BATCH_SIZE === 4`, boot batch `=== 6`), and the `topics.length >= 4` guard →
   verify: `npm test -- tests/firstLoadWindow.test.ts` (expect fail)
2. GREEN: hoist constants to module scope in `src/App.tsx`; apply threshold 1 + length floor
   at all three FeedContainer call sites; boot batch 10 → 6 → verify: `npm test -- tests/firstLoadWindow.test.ts`
3. RED: `downsizeWikimediaThumb` tests — 960→720, 320 stays, `upload.wikimedia.org` untouched,
   NASA/Met/YouTube pass-through, query strings preserved → verify: `npm test -- tests/imageWidthSizing.test.ts` (expect fail)
4. GREEN: implement rewrite in `src/utils/imageProxy.ts`, call it from `getProxiedImageUrl` →
   verify: `npm test -- tests/imageWidthSizing.test.ts`
5. Preflight + mobile re-drive: `scripts/first-load-baseline.mjs` on the tuned build
   (growth ≤ 1 batch beyond boot; bytes vs 3.99 MB baseline), advance to the last topic
   without a loader stall, DPR-3 screenshot comparison for softening →
   verify: `npm run typecheck && npm run lint && npm test`

**Zoom-out:** FeedContainer renders the snap feed and owns prefetch triggering (callers:
`App` only); `App.handleLoadMoreTopics` owns batching (single caller, FeedContainer via
`onLoadMoreTopics`); `getProxiedImageUrl` is the sole proxy-wrap seam (11 callers). Contracts
preserved: D10 suppression, `< 4` boot floor, loader auto-advance, `warmStartTouchedRef` swap,
`handleTopicPickerDone` clear-and-refetch. **No new dependencies** — slopcheck N/A.
**Planning critique:** done in-parent (the `agent_team`/`bp-plan-graph.json` tool is not
exposed in this session, and `PI_WEB_HOSTNAME` handling in AGENTS.md directs the in-parent
pass in that case); verdict recorded here: APPROVED with the boot-batch attribution above
made explicit, since the story's original framing implied continuous idle prefetching.

## Changelog

- 2026-12-31 — Story created from mobile user test finding 2
  (`specs/verifications/MOBILE-USER-TEST-2026-12-31.md`). Split from e13s01
  (findings 3 + 4, landed) because the payload claims need re-measurement on
  the post-e13 build before tuning; 960 px sizing is evidence-gated, not
  presumed wasteful at DPR 3.

- 2027-01-02 — Implemented on feat/e14s01-first-load-weight: threshold 3->1 + >=4 floor, TARGET_BATCH_SIZE 6->4, boot batch 10->6 (module-scope constants). Image sizing: NO-CHANGE (thumbor 400s for non-pre-cached widths; 960 < 1,170 device px). Preflight green (1801 pass/0 fail). Idle growth met (dev 8,440->5,064 px, boot-only); >=30% byte reduction NOT demonstrated (images dominate; see FIRST-LOAD-TUNED-2026-12-31.md verdict) — follow-up story recommended for image weight.
