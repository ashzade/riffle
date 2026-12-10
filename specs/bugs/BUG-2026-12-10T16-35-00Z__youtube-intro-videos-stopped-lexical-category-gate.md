# BUG-2026-12-10T16-35-00Z — YouTube intro videos stopped attaching: the lexical topic_categories gate rejects every categorized video

**Date:** 2026-12-10
**Severity:** high
**Priority:** P1
**Scope:** `server/mediaSources/youtube.ts` (`topicCategoryOverlap` gate, per-item rejection loop, fetch-failure paths); YouTube hunt observability
**Status:** fixed — RED 25802e4 → GREEN e462a3f (fix/yt-topic-category-gate, rebased onto 4d66df7)
**Story:** fix

## Symptom

YouTube attachments to topic intro cards stopped. DB evidence (task t_09c99938,
read-only queries against the production archive):

- Last `yt:` intro card: `yt:f5lKsWP9ZYM` on topic `wiki-dyk-c8692bb637a8`
  ("Pseudorabdion longiceps"), published **2026-12-08T17:15:39.539Z**.
- **Zero** YouTube intro videos across all **36** topics created since
  2026-12-09; Commons and Pixabay videos kept attaching in the same window
  (6 intro videos, 0 of them YouTube).
- Failure is partial and provider-specific: the 73 pre-existing YouTube intro
  cards are intact; only new attachments stopped.

Regression window: the e11 media-video-policy merge wave landed
**2026-12-09T23:48Z** (v1.6.0); first absence day 2026-12-09.

## Root cause

One sentence: **the `topic_categories` overlap gate added in e11s03
(commit 8636049, merged 30f911e, 2026-12-09) rejects every video YouTube has
categorized, because it requires lexical token overlap between YouTube's broad
top-level Wikipedia category slugs (`Society`, `Film`, `Knowledge`,
`Entertainment`, …) and the specific topic name — a match that is structurally
near-impossible.**

Mechanism (`server/mediaSources/youtube.ts`):

- `topicCategoryOverlap()` (:335) builds the topic's token set from
  `clean + summary + video title` and requires ≥1 token from each category URL.
  YouTube populates `topicDetails.topicCategories` with *top-level* Wikipedia
  categories; their tokens never lexically overlap a specific topic like
  "Chernobyl disaster". Net effect: **any video with categories is rejected;
  only the rare uncategorized video survives.**
- Introduced with the gate at :536-539 in 8636049 (e11s03, 2026-12-09).
- Secondary (same commit): `YOUTUBE_MIN_VIEWS` (10k) became enforced for the
  first time — bites niche/low-view topics, but is not the primary cause.

Live reproduction (task t_d6796a45, real API, real key, captures attached to
that task):

| Topic | Raw items | Survivors | Dominant rejections |
|---|---|---|---|
| Chernobyl disaster (real pool card, no video) | 20 (+20 fallback) | **0** | 12 over-cap, 5 topic_categories |
| Apollo 11 moon landing | 20 | **2** | both survivors lack `topicCategories` |

Five short (1–7 min), 1M–14M-view, obviously on-topic Chernobyl videos are
killed **solely** by the category gate.

## Ruled out

- **Credentials / quota** (task t_e111d5e0): `YOUTUBE_API_KEY` live-verified
  valid (HTTP 200 on 2026-12-10); zero quota/4xx/timeout/error classes across
  1,764 logged adapter steps in 24 days. The decline is internal, not external.
- **The 600 s duration cap**: not new on YouTube (adapter cap predates the
  regression by ~3.5 weeks, 2b36577, 2026-11-15). **Do not loosen it as part
  of this fix — that re-opens BUG-2026-12-10T02-29-50Z.**

## Fix (decision — 2026-12-10, riffle-ops, task t_7b83bbcb)

1. **Remove the lexical `topicCategoryOverlap` gate** (function at :335, call
   site at :536-539). Rationale: the mechanism cannot achieve R9's stated
   intent ("require a Wikipedia-topic overlap when topicDetails is present").
   Topical relevance stays enforced by the gates that actually work:
   `nameCoverage` ≥ `YOUTUBE_MIN_RELEVANCE` (0.5) over title+description, the
   Gemini judge (R10, fails open), the channel identity floor (R9), and the
   quality gates. A semantic re-mechanization (compare the topic's Wikidata
   `instanceOf` / Commons category against the video's categories) is a
   follow-up candidate, **not** part of this fix.
2. **Structured logging on the fetch path** (pino `logger` from
   `server/logger.ts`), so the next occurrence is diagnosable from logs alone:
   - one summary line per search round: search term, license mode, raw item
     count, **per-reason rejection counts** for all 12 per-item gates
     (currently silent `continue`s), survivor count, true-empty flag;
   - one final line after channel floor + judge (drops per stage);
   - `warn` on missing/placeholder/short API key (today :454 returns `[]`
     with zero logs — indistinguishable from "no videos exist");
   - `warn` on fetch failure (`fetchYouTubeJson` timeout/error/quota/
     rate_limited returns, including the early cooldown returns);
   - guard for an empty search term (today `q=` empty → opaque empty result).
3. **Regression test** `tests/youtubeIntroVideoGate.test.ts` (TDD — RED
   first, mocked fetch, no live API calls):
   - relevant categorized video survives the adapter (Chernobyl-style fixture:
     `Society` category, 6.8M views, 3:26 duration) — **fails before the fix,
     passes after**;
   - zero-item search → 0 candidates, true-empty path, structured log emitted;
   - existing quality gates still reject (min views, audio language, slop,
     over-cap duration, min duration) — removal must not weaken them;
   - missing-key path logs a warn (replaces the old "zero log output" pin).
4. **Coverage metric** `scripts/videoCoverageReport.ts` (read-only;
   `npm run media:coverage`): topics with/without an intro video, YouTube
   share, and count of topics with no slide-0 card — the "topics created with
   no video attached" number this bug made invisible. Model on
   `scripts/archiveStats.ts` / `scripts/media-funnel-report.ts`.

## Verify

- Targeted: `DATA_DIR=/tmp/riffle-test-ytgate-data LOG_DIR=/tmp/riffle-test-ytgate-logs node --import tsx --test tests/youtubeIntroVideoGate.test.ts`
  — RED output captured before the fix, GREEN after.
- Offline funnel replay: `yt-gate-funnel.mjs` (t_d6796a45 attachment) over the
  Chernobyl capture → survivors > 0 after the fix (the 5 category-gate victims
  revive), before/after comparison recorded.
- Full preflight: `npm run typecheck && npm run lint && npm test`.
- **Staging note:** no separate staging DB/env is reachable from the dev
  machine (t_09c99938), so verification is: (1) the RED→GREEN regression test
  and funnel replay locally; (2) post-deploy production checks — watch
  `logs/media_resolution.jsonl` for the new `yt_search` round lines (term +
  survivor counts), confirm >0 new `yt:` intro cards on slide-0 topics created
  after the deploy timestamp within 24–48 h, and run
  `npm run media:funnel -- --since <deploy-date>` plus the new coverage report
  to confirm the YouTube rejection funnel no longer shows
  `topic_categories` as a top reason.

## Follow-ups (separate stories, not this fix)

- Semantic R9 re-mechanization (Wikidata instanceOf / Commons category
  comparison) if the `yt_search` logs show low-relevance regressions after
  removal — otherwise ratify the removal and update
  `specs/tech-architecture/media-video-policy.md` R9.
- Malformed `videoCaption=creativeCommon` param (`youtube.ts:470` sends bare
  `creativeCommon&`; Google silently ignores it, so the CC filter never
  applies — t_e111d5e0). Fixing it makes `cc_only` stricter; land **after**
  this fix so candidate loss is not compounded.
- Render production secret store unverifiable from the dev machine (key
  absent from render.yaml's documented secrets list; the no-key path is silent
  by design — this fix's no-key warn makes a keyless deploy diagnosable).
- 18 of 36 topics created since 2026-12-09 have no slide-0 card at all (50%)
  — separate deck-coverage gap (t_09c99938), filed as its own card.
## Resolution (2026-12-10, fix/yt-topic-category-gate)

**What changed** (commit e462a3f, rebased onto 4d66df7's per-gate counter
framework — each surviving gate now bumps BOTH the adapter's
`bump('gate')` trace counters and the `yt_search_round` `rejected` object;
the removed gate's `topic_overlap` bump disappeared with it):

- `server/mediaSources/youtube.ts`: removed `topicCategoryOverlap()` and its
  per-item gate call — the lexical R9 category gate that rejected 100% of
  categorized videos. Every other gate is untouched (relevance, audio
  language, slop, minViews, 600 s duration cap, channel floor, judge,
  cache TTLs, spend gate).
- Same file: structured funnel logging — `yt_search_round` (per runSearch:
  term, license_mode, raw_items, per-gate `rejected` counters, survivors,
  true_empty), `yt_search_final` (channel-floor + judge drops, cached flag),
  `yt_no_api_key` / `yt_empty_term` warns (the previously silent no-key and
  empty-query paths), and `yt_fetch_failed` warn on every
  `fetchYouTubeJson` failure return including the quota/rate-limit cooldown
  early returns.
- `tests/youtubeIntroVideoGate.test.ts`: new 6-test regression suite (mocked
  fetch only): (a) categorized Chernobyl-style video survives, (b) true-empty
  path emits `yt_search_round`, (c) the five other per-item gates still
  reject, (d) missing key returns [] AND logs `yt_no_api_key`, (e1/e2) true
  empties cached / transient empties not cached.
- `tests/youtubeQuality.test.ts`: the R9 overlap pin updated to pin the new
  posture (categories never reject).
- `scripts/videoCoverageReport.ts` + `npm run media:coverage`: read-only
  per-topic intro-video coverage report (Postgres; JSON pool fallback).

**RED evidence** (25802e4, before the fix): 3/6 fail —
`a: categorized video … got 0`, `b: yt_search_round must be emitted`,
`d: yt_no_api_key warn missing`. Capture: /tmp/riffle-ytgate-RED.log.

**GREEN evidence** (e462a3f): 6/6 pass on the targeted file;
youtubeQuality 27/27; typecheck + lint clean.

**Offline funnel replay** (yt-gate-funnel.mjs over the Chernobyl capture,
t_d6796a45): BEFORE 20 raw → 0 survivors (5 rejected by topic_categories,
12 duration_over_cap, 1 each slop/audio/min_duration). AFTER the gate
removal: 20 raw → **5 survivors** — exactly the five category-gate victims
(f5ptI6Pi3GA, eB1vfga9Y_c, gyTUSHQMy9U, tFo_0eEt1IY, xulAgMNK5Jk) revive;
no other gate's tally moves. Captures:
/tmp/riffle-ytgate-funnel-BEFORE.txt, /tmp/riffle-ytgate-funnel-AFTER.txt.
