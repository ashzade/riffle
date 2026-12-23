# Media Video Policy — Duration Cap, Relevancy, and Quality Curation

Status: **APPROVED (Gate 1, 2026-12-09)** — decisions recorded in §4/§7. No code changes yet.
Owner: media/sourcing pipeline (`server/mediaResolver.ts`, `server/mediaScoring.ts`,
`server/mediaSources/**`, `server/aiCurator.ts`, `src/components/media/RiffleMediaViewer.tsx`).
Audited at: HEAD `ea13109` (branch `feat/e10s01-hook-media-parity`), 2026-12-09.

## 1. Purpose

Videos over ~10 minutes reach the feed today, off-topic Commons footage wins
cards, and there is no quality gate against AI-generated / low-effort YouTube
content. This spec defines the policy that fixes all three: a hard duration
cap enforced at the single scoring choke point, stricter Wikimedia Commons
relevancy, and YouTube quality heuristics plus a Gemini curation pass.

Non-goals: changing the license policy (`cc_only` vs `embeddable`), the
video-first selection cascade itself, the report/suppression flow, and the
text-fact curation in `aiCurator.ts` (unchanged).

## 2. Current state (audit findings, 2026-12-09)

### 2.1 Duration

| Source | Duration fetched | Cap enforced |
|---|---|---|
| YouTube search (`mediaSources/youtube.ts`) | yes (`contentDetails.duration`) | yes (`YOUTUBE_MAX_DURATION_S`, default 600) |
| YouTube curated (`mediaSources/youtubeCurated.ts`) | JSON-declared only | no — missing `durationSec` defaults to `0` |
| YouTube curated channels | bucket string (`short/medium/long`) | **broken** — parsed as ISO-8601 → `Infinity` → every candidate rejected |
| Commons (`mediaSources/commons.ts`) | **never** | no |
| Internet Archive (`mediaSources/archive.ts`) | fetched but ignored | no |
| Pixabay (`mediaSources/pixabay.ts`) | yes | yes |

Root causes long videos slip through:

1. `passHardGates` (`server/mediaScoring.ts`) rejects only
   `durationSec !== undefined && durationSec > cap`. **`undefined` passes.**
   Commons and the registered archive adapter never populate `durationSec`.
2. Entity P10 videos (`lookupEntityMedia`, `mediaSources/commons.ts`) are
   `trusted`: relevance forced to 1, quality 0.8, exempt from the name gate —
   they clear the video-prefer floor (0.6) by construction. With no duration
   check, an hour-long Commons documentary attached to a Wikidata entity is a
   guaranteed winner.
3. Curated-video JSON entries without `durationSec` are treated as 0-second
   clips (`youtubeCurated.ts`: `v.durationSec ?? 0`) and never validated
   against the API.
4. The resolver computes an embed trim window (`_ytStart` / `youtubeStart`)
   for videos > 120 s, but nothing in `src/` reads it and the embed URL in
   `RiffleMediaViewer.tsx` has no `start=` param — long videos play from 0:00.
5. The generic cap is governed by the YouTube-named env var
   `YOUTUBE_MAX_DURATION_S`, inviting misconfiguration.
6. The persistent asset index (`server/mediaIndex.ts`) re-serves previously
   resolved assets checking only `classifyUnsafeMedia` — no duration re-check.

### 2.2 Relevancy matching

- Matching is lexical: `nameCoverage` token overlap (`server/mediaQuery.ts`).
  Commons videos gate at a loose **coverage ≥ 0.34**; YouTube at 0.5
  (`YOUTUBE_MIN_RELEVANCE`) plus topical precision ≥ 0.15 only when the
  description has ≥ 20 judgeable words.
- The bag-of-tokens "semantic judge" (`mediaScoring.ts:applySemanticJudge`)
  is off by default (`MEDIA_FLAG_SEMANTIC_JUDGE`) and only demotes.
- **Gemini plays no role in video curation.** `@google/genai` is imported only
  by `server/aiCurator.ts` (text-fact curation). There is no video-judge pass.

### 2.3 YouTube quality signals

- `videos.list` is called with `part=contentDetails,statistics,snippet`.
  Used: title, description, duration, viewCount, likeCount, thumbnails,
  channelTitle. Ignored: `licensedContent`, `topicDetails`, `videoCategory`,
  `defaultAudioLanguage`, captions, and all channel identity (no
  `channels.list` call).
- `YOUTUBE_MIN_VIEWS` (default 10 000) is configured but **never applied** —
  dead config knob.
- Quality score = `0.7·log10(views)/8 + 0.3·(likes/views)`. A commercial
  blocklist regex exists. **No AI-slop / low-effort detection exists.**

### 2.4 Fallback behavior (for reference — unchanged by this spec)

Server (ADR-0019): ordered video stages — Wikimedia Commons → YouTube
(budget-gated; tried whenever Commons does not clear the video preference
floor, even with a good image) → all other sources incl. Pixabay (no longer
parallel with YouTube) → best pooled candidate → Wikipedia lead image →
Commons image → `text_dominant`. Background passes re-evaluate served cards
on the `nextUpgradeAt` cooldown and replace only via `isStrictlyBetter`.
Client: poster-shielded embed with
8 s ready watchdog → `brokenYouTubeEmbeds` blacklist; "Media Unavailable —
Reading the text instead" panel with Retry/Report. There is no
duration-aware fallback state.

### 2.5 Doc drift

Code comments cite `docs/media.md`, `docs/media-improvements.md`,
`docs/content_sourcing_prd.md`, `docs/riffle-ux-ui-fixes.md`,
`docs/more-media.md` — none exist in the repo. This file is the new
single source of truth for video policy; citations migrate per R11.

## 3. Requirements

### A. Hard duration cap

**R1 — Unknown duration is a rejection (DECIDED 2026-12-09: strict).** In
`passHardGates`, a candidate with `kind === 'video'` is rejected with reason
`duration` when `durationSec` is `undefined` **or**
`> MEDIA_VIDEO_MAX_DURATION_S`. This closes the Commons, archive, and
asset-index bypasses at the one choke point. The fetch-then-reject alternative
was considered and rejected: unknown-duration videos are rejected outright;
R3's adapter fixes are what keep legitimate assets out of this bucket.
Env: introduce `MEDIA_VIDEO_MAX_DURATION_S` (default 600) as the canonical
name; keep `YOUTUBE_MAX_DURATION_S` as a deprecated alias read only as
fallback, so existing deployments keep working.

**R2 — Card-friendly target window.** New env
`MEDIA_VIDEO_CARD_TARGET_S` (default 120): videos longer than the target are
eligible but score-penalized (extend the existing duration penalties in
`computeVisualScore`, `mediaScoring.ts`) and, for YouTube, the embed must use
the computed trim window: plumb `youtubeStart` through the resolved-media
payload to the card and add `start=` to the `youtube-nocookie.com` embed URL.
The trim window becomes live behavior, not dead code.

**R3 — Adapter duties (populate or die).**
- Commons: parse `extmetadata.Length` (already returned by the existing
  `iiprop=extmetadata` call — zero extra quota) into `durationSec`; files
  without a parsable length are rejected per R1.
- Archive (`mediaSources/archive.ts`): read `length` from the file metadata
  it already fetches; missing length → reject.
- Curated videos (`youtubeCurated.ts`): a JSON entry **without** `durationSec`
  is rejected (log the entry for curation), or resolved once via a cached
  `videos.list` call. No `?? 0` default.
- Fix curated-channels: map `playlistItems` `videoDuration` buckets
  (`short` ≤ 60 s, `medium` ≤ 4 min, `long` > 4 min) to a range check against
  the cap; `long` is rejected outright, `medium`/`short` pass to scoring.

**R4 — Enforcement point.** All duration checks live in `gateAndScore` /
`passHardGates` — i.e. **before** YouTube/Pixabay hunt results are accepted
and before any Gemini video pass (R10) spends quota. Per-adapter checks may
remain as cheap pre-filters but are never the sole enforcement.
Regression tests: over-cap **and** undefined-duration video fixtures rejected
with reason `duration` from every adapter path.

### B. Stricter Wikimedia Commons relevancy

**R5 — Higher video name gate.** Raise the Commons video coverage gate from
0.34 to **0.5**. When the topic has a disambiguator, videos must additionally
match ≥ 1 disambiguator token. (Images keep the old behavior — the fallback
ladder depends on it.)

**R6 — Entity P10 videos are not privileged winners.** `trusted` may exempt
the name gate, but P10 videos must (a) satisfy R1 like everyone else, (b)
meet the video resolution floor with *known* dimensions (unknown-dimension
pass-through is withdrawn for P10 videos specifically), and (c) clear the
video-prefer floor on computed score, not by forced relevance.

**R7 — Category-scoped search.** When the entity has a `commonsCategory`,
video search prefers `incategory:`-scoped queries before falling back to the
plain ladder.

### C. YouTube quality heuristics + Gemini curation

**R8 — Cheap pre-gates (no extra quota).** In the YouTube adapter, before
scoring:
- Apply `YOUTUBE_MIN_VIEWS` (currently dead).
- Reject `defaultAudioLanguage` present and not `en` (add
  `defaultAudioLanguage` to the existing `snippet`-side data or the
  `videos.list` parts; it ships in `snippet`-adjacent metadata at no extra
  units — verify at implementation).
- AI-slop / clickbait title+description regexes: `#shorts` tags, ALL-CAPS
  majority titles, "you won't believe", "gone \w+", link-farm description
  patterns, repeated emoji bursts. Rejection reason: `quality`.
- Channel-name farm signal: identical `channelTitle` appearing across
  multiple results for one query with templated title patterns → reject all.

**R9 — Channel identity (bounded spend).** One `channels.list` call per hunt
(1 quota unit) for the top candidate's uploader: reject channels below a
subscriber floor (`YOUTUBE_MIN_SUBSCRIBERS`, default TBD at planning —
candidates: 1 000) or younger than N days. ~~Additionally request
`part=topicDetails` on the existing `videos.list` call (same units) and
require a Wikipedia-topic overlap when `topicDetails` is present.~~
*Amended 2026-12-10 (BUG-2026-12-10T16-35-00Z; ruling in §7):* the lexical
Wikipedia-topic overlap requirement is **removed**. YouTube populates
`topicDetails.topicCategories` with broad top-level Wikipedia slugs (Society,
Knowledge, Film, …) that can never lexically overlap a specific topic, so the
gate rejected 100% of categorized videos. `part=topicDetails` is still
requested on the `videos.list` call (same units) but has no consumer.
Topical relevance is enforced by `nameCoverage` ≥ `YOUTUBE_MIN_RELEVANCE`
(default 0.5) over title+description, the Gemini video judge (R10), and the
channel floor. No semantic re-mechanization: post-fix offline funnel replays
show every revived candidate on-topic (Chernobyl 0→5, Apollo 11 2→8
survivors over 40 raw candidates).

**R10 — Gemini video judge (new capability).** A new curation step, run only
on the already-selective hunt path (after R8/R9 survivors, before acceptance),
mirroring `aiCurator.ts` contracts:
- Input: top-K (K ≤ 5) candidates' title, description, channel, stats.
- Channel floor decision is settled: `YOUTUBE_MIN_SUBSCRIBERS` default **1000** (see §4).
- Structured output schema:
  `{ verdicts: Array<{ index, relevant, productionQuality, likelyAiGenerated, rejectReason? }> }`.
- Explicit reject criteria in the system instruction: AI-generated or
  TTS-narrated content farms, slideshow/compilation videos, off-topic
  matches, clickbait framing without substance on-topic content.
- Deterministic fallback (R8/R9 heuristics alone) whenever
  `GEMINI_API_KEY` is absent, curation is disabled, or quota cooldown is
  active — reuse the `aiCurator` cooldown/retry semantics; never block the
  interactive path beyond the existing hunt timeout.
- Flag-gated: `MEDIA_FLAG_VIDEO_JUDGE` (default on when a key exists).

**R11 — Spec hygiene.** Re-point code-comment citations from the missing
`docs/media*.md` files to this spec (mechanical comment-only change, done
with the R1–R4 implementation so history stays bisectable).

## 4. Environment variable summary

| Var | Default | Meaning |
|---|---|---|
| `MEDIA_VIDEO_MAX_DURATION_S` | 600 | Hard cap; unknown duration rejects (R1). Alias: `YOUTUBE_MAX_DURATION_S` (deprecated). |
| `MEDIA_VIDEO_CARD_TARGET_S` | 120 | Above target: score penalty + embed trim window (R2). |
| `YOUTUBE_MIN_VIEWS` | 10000 | Now enforced (R8). |
| `YOUTUBE_MIN_SUBSCRIBERS` | 1000 | Channel floor (R9) — decided 2026-12-09. |
| `MEDIA_FLAG_VIDEO_JUDGE` | on-with-key | Gemini video pass toggle (R10). |

## 5. Test plan (summary — detailed in the epic capsule)

- Unit: `passHardGates` duration matrix (under/at/over cap, undefined) per
  adapter fixture; Commons `extmetadata.Length` parsing incl. malformed;
  curated-channel bucket mapping; `youtubeStart` → embed URL `start=` param.
- Unit: R5 coverage gate boundaries + disambiguator requirement; R6 P10
  no-longer-auto-wins.
- Unit: R8 regexes (positive/negative per pattern), dead `minViews` knob now
  biting; R10 judge with mocked `AiGenerateAdapter` — accept, reject,
  invalid-JSON fallback, cooldown fallback.
- Regression: existing media resolver suite stays green; snapshot the set of
  candidates rejected with `duration` in `scripts/media-funnel-report.ts`
  before/after to quantify the long-video bleed.

## 6. Rollout notes

- R1 flips previously-served assets to rejected: expect a short dip in video
  hit rate on Commons-heavy topics before adapters are fixed (R3). Land R3
  with or immediately before R1. The strict unknown-duration rejection is a
  deliberate, approved trade: a brief dip beats serving unvetted videos.
- The asset index (`data/mediaIndex.json`) may hold long videos from before
  this policy; R1's choke point does not re-check indexed hits, so the index
  needs a one-off purge pass (or re-gate on read) — track in the epic.
- Gemini judge spend is bounded by the existing hunt path; no new budget
  surface beyond `channels.list` (1 unit/hunt) and judge calls (RPM-limited).

## 7. Decisions log

- 2026-12-09 — `YOUTUBE_MIN_SUBSCRIBERS` default pinned to **1000** (R9).
- 2026-12-09 — R1 strictness confirmed: **reject** unknown-duration videos
  outright; no fetch-then-reject path. Mitigated by R3 adapter fixes.
- 2026-12-09 — Gate 1 approved by user; proceed to Gate 2 (plan-work).
- 2026-12-10 — e11s03 Gate-2 plan approved by user; decisions D1–D6 pinned
  (90-day channel-age floor `YOUTUBE_MIN_CHANNEL_AGE_DAYS`; farm signal ≥3 same-channel
  results + shared 3-word title prefix; judge drops only on `relevant=false` /
  `likelyAiGenerated=true`, `productionQuality` recorded not gated; absent
  `defaultAudioLanguage` passes; judge shares aiCurator cooldown state; one judge call
  per adapter search, cached post-judgment). See
  `specs/epics/e11-media-video-policy/e11s03-youtube-quality.md`.
- 2026-12-10 — R9 lexical Wikipedia-topic overlap requirement **REMOVED**
  (BUG-2026-12-10T16-35-00Z; kanban t_3ac985aa ruling). `topicCategories` are
  broad top-level slugs, so the gate rejected 100% of categorized videos (only
  uncategorized ones survived). Post-fix evidence: offline gate-funnel replays
  over the Chernobyl + Apollo 11 captures on `fix/yt-topic-category-gate`
  (PR #12) — 0→5 and 2→8 survivors, every revived video topically on-topic;
  6/6 regression suite green. **Ratified: no semantic re-mechanization
  needed.** Relevance now: `nameCoverage` ≥ 0.5 + Gemini judge (R10) + channel
  floor. Residual quality watch (not a regression): a drama-scene clip
  (Chernobyl 2019) and a conspiracy-debunk clip (Apollo 11) pass the
  deterministic gates — the judge is the guardrail; quality filtering is the
  t_8005c6a8 follow-up. Production check window (post-deploy 24–48h):
  `yt_search_round` counters + new `yt:` intro-card attachments.

## 8. Quality knob reference (t_8005c6a8)

Single reference for every quality/filter knob on the YouTube video path.
All knobs are optional — the default column is the shipped behavior. Reading
them: `server/mediaSources/youtube.ts` (`getYouTubeConfig`, budget helpers),
`server/mediaScoring.ts`, `server/mediaResolver.ts`.

### 8.1 Candidate filtering (YouTube adapter)

| Var | Default | Effect |
|---|---|---|
| `YOUTUBE_MAX_RESULTS` | 20 | search.list `maxResults` per hunt (1–50; more = more quota per search). |
| `YOUTUBE_MIN_DURATION_S` | 60 | Lower duration bound; unknown duration rejects (R1). |
| `MEDIA_VIDEO_MAX_DURATION_S` | 600 | Hard upper cap (R1). Canonical name; `YOUTUBE_MAX_DURATION_S` alias deprecated. |
| `YOUTUBE_MIN_VIEWS` | 10000 | View-count floor (R8). |
| `YOUTUBE_MIN_SUBSCRIBERS` | 1000 | Channel subscriber floor (R9, §7 decision 2026-12-09). |
| `YOUTUBE_MIN_CHANNEL_AGE_DAYS` | 90 | Channel-age floor (R9, e11s03 D2). |
| `YOUTUBE_MIN_RELEVANCE` | 0.5 | Minimum `nameCoverage` relevance score. |
| `YOUTUBE_MIN_TOPICAL` | 0.15 | Minimum topical-fit score. |
| `YOUTUBE_MIN_JUDGE_WORDS` | 20 | Title+description word floor before judging. |
| `YOUTUBE_BLOCK_COMMERCIAL` | `true` | Drop commercial-looking titles/descriptions. |
| `YOUTUBE_COMMERCIAL_BLOCKLIST` | *(empty)* | Comma-separated extra regexes appended to the builtin commercial patterns. |
| `YOUTUBE_BLOCKED_IDS` | *(empty)* | Comma-separated video IDs that never attach. |
| `YOUTUBE_LICENSE_MODE` | *(removed)* | Ignored; Creative Commons video filtering was removed and YouTube always runs a single `videoEmbeddable=true` search. |

### 8.2 Ranking & resolver

| Var | Default | Effect |
|---|---|---|
| `YOUTUBE_RELEVANCE_WEIGHT` | 0.6 | Relevance share of the composite rank score. |
| `YOUTUBE_QUALITY_WEIGHT` | 0.3 | Quality share of the composite rank score. |
| `YOUTUBE_RANK_WEIGHT` | 0.1 | Search-rank share of the composite score. |
| `MEDIA_VIDEO_MAX_DURATION_S` | 600 | Also the resolver choke-point cap (§4). |
| `MEDIA_VIDEO_CARD_TARGET_S` | 120 | Above target: score penalty + embed trim window (R2). |
| `MEDIA_VIDEO_LICENSE_MODE` | *(removed)* | Ignored; videos always use `embeddable` mode. |
| `MEDIA_FLAG_VIDEO_FIRST` | `true` | Prefer video over image on intro slots. |
| `MEDIA_VIDEO_PREFER_THRESHOLD` | *(unset)* | Score above which video beats any image unconditionally. |
| `MEDIA_FLAG_SEMANTIC_JUDGE` | `false` | Semantic judge toggle (separate from R10's video judge). |
| `MEDIA_FLAG_AMBIENT_BG` | `false` | Ambient-background pass toggle. |

### 8.3 Quota & budget

| Var | Default | Effect |
|---|---|---|
| `YOUTUBE_DAILY_SEARCH_BUDGET` | 100 | Daily search.list budget (each search = 1 search = 2 API units). |
| `YOUTUBE_INGEST_BUDGET_SHARE` | 0.85 | Fraction of the daily budget for background ingest/backfill work; the rest is interactive. |
| `YOUTUBE_PRIORITY_FLOOR` | 0.5 | Priority threshold for budget-shaping decisions. |

### 8.4 Video status gates (t_8005c6a8)

The adapter's `videos.list` enrichment now fetches `part=status` and drops
candidates **before** scoring/attach:

| Gate id | Condition | Why |
|---|---|---|
| `embeddable` | `status.embeddable === false` | A non-embeddable video cannot render in the card deck; attaching one is a user-visible defect. |
| `region_restricted` | any `status.regionRestriction` key (block OR allow list) | Region-locked videos break for users outside the allow/block set; absence of the field passes (D4 posture: absent status passes). |

Rejections bump `yt_search_round` funnel counters, so production bleed is
observable in the same window as the R9 watch (`yt_search_round` counters).

### 8.5 Historical backfill

The historically low-quality `yt:` intro attachments (pre-policy) are
repopulated by `scripts/backfillIntroVideos.ts` (`npm run
media:backfill[:dry]`), which re-runs the ingest cascade — every gate above
included — on slide-0 slots that have no media (tier 1) or only an image
(tier 2, `--include-image-only`). The job is idempotent (live slot
re-check before each cascade), dry-run capable, respects the ingest budget
with a clean stop, and aborts cleanly on quota/fetch failure.

## First adapter call timing (t_2f1703be)

- The first adapter call starts immediately; only subsequent calls preserve the minimum spacing.
- Adapter timeout cleanup runs in `finally`, including when a search rejects.
- Focused regression tests cover immediate first-call timing, subsequent-call spacing, and timeout cleanup.

## Changelog

- 2026-12-09 — Created (DRAFT). Full pipeline audit findings (§2) and
  requirements R1–R11 drafted from the video-sourcing/Gemini-curation audit;
  pending user approval before Gate 2 planning and any code.
- 2026-12-09 — Gate 1 APPROVED. `YOUTUBE_MIN_SUBSCRIBERS` pinned to 1000;
  R1 strict unknown-duration rejection confirmed; decisions log (§7) added.
- 2026-12-10 — e11s03 Gate-2 APPROVED (D1-D6 pinned; story spec + task ledger
  in the e11 capsule). Implementation pending critic pass.
- 2026-12-10 — R9 amended: lexical Wikipedia-topic overlap requirement
  REMOVED (BUG-2026-12-10T16-35-00Z); ruling + evidence in §7. Relevance
  enforced via `nameCoverage` ≥ `YOUTUBE_MIN_RELEVANCE` + Gemini judge (R10)
  + channel floor.
- 2026-12-10 — t_8005c6a8: §8 knob reference added; new `embeddable` /
  `region_restricted` status gates (videos.list `part=status`); intro-video
  backfill job `npm run media:backfill[:dry]` repopulates pre-policy
  slide-0 attachments through the current gates.
- 2026-12-20 — Removed Creative Commons YouTube video search (`cc_only` /
  `videoLicense=creativeCommon` and the cc→embeddable fallback). CC-filtered
  results were consistently irrelevant and doubled search quota; YouTube now
  always runs a single `videoEmbeddable=true` search and `videoLicenseMode()` /
  `getYouTubeLicenseMode()` always return `'embeddable'`.

- 2026-12-20 — t_2f1703be: Start the first media adapter call immediately, retain subsequent-call spacing, and clean up timeouts in `finally` with focused regression coverage.

- 2026-12-22 — ADR-0019: cascade ordered Wikimedia Commons → YouTube → other sources (Pixabay no longer parallel with YouTube); `YOUTUBE_DAILY_SEARCH_BUDGET` default 80 → 100, `YOUTUBE_INGEST_BUDGET_SHARE` 0.7 → 0.85; background upgrade pass re-evaluates served cards on the cooldown clock, replacing only when strictly better.
