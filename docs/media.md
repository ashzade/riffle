# Media Architecture: Adapter-Based Resolution Pipeline

This document describes how Riffle cards get their media payload: the
adapter-based resolution cascade, per-fact media, pool maintenance loops,
feed-engine behavior that touches media, and client playback rules. Every
claim here is traceable to `server/mediaResolver.ts`, `server/mediaSources/*`,
`server/mediaScoring.ts`, `server/mediaIndex.ts`, `server/contentPool.ts`,
`server/feedEngine.ts`, `src/utils/mediaCadence.ts`, `src/components/TopicRow.tsx`,
`src/components/media/RiffleMediaViewer.tsx`, or `src/services/mediaSignal.ts`.

Historical: the older PRD specified a fixed 20-card media schedule
(10 video / 7 image / 3 text) and a ~75/25 cadence. Both were retired —
see `docs/media-audit.md` (why the PRD text was removed) and
`docs/mixed-media.md` §3.3 (the current rule: every card gets at least an
image; `text_dominant` is a pure fallback, never a pacing percentage).

---

## 1. Core Constraints

| Constraint | Status |
| :--- | :--- |
| Every card delivers a visual or video payload | **Guaranteed as far as sources allow** — the cascade ends in the Wikipedia lead image (Tier 4) and only a genuine miss becomes `text_dominant` (`pacingReason: 'no_media'`). The weak-media upgrade loop re-attempts misses on a backoff schedule. |
| No AI/LLM text generation | Wikipedia text is extracted unmodified from section HTML. Known deviation: seed cards in `src/data/seedTopics.ts` carry hand-written text; optional AI curation (`server/aiCurator.ts`) is flag-gated and strictly grounded. |
| Direct `.mp4`/`.webm` prioritized over iframe embeds | **True** — direct-file sources (Commons, NASA, ESA, Internet Archive, LoC, Pixabay) are scored in the cheap fan-out or the video hunt; YouTube (iframe) is only reached when no direct video clears the preference floor (§5.2). |
| Permissive licensing | **Verified at ingest** — `normalizeLicense()` allowlists public domain / CC0 / CC BY / CC BY-SA / GFDL / OGL (non-commercial is accepted for this non-commercial product and flagged in attribution); unknown or all-rights-reserved licenses are rejected. **Videos are relaxed**: with `MEDIA_VIDEO_LICENSE_MODE=embeddable` (default) a standard-licensed embed (non-CC YouTube) also passes — videos are judged on relevance, not license. Images stay strict. Set `=cc_only` to revert. |
| Dead / reported media never served | Every candidate is checked against the failure log and the reported-media store by all canonical keys (`src/utils/mediaIdentity.ts`); reported assets are stripped from the pool synchronously. |

**Out of scope by design:** per-chunk media ratios and cadence rules. The
old PRD specified those plus per-topic video guarantees; the first two are
still not enforced (the mix **emerges** from pool composition, see §7), but
video now gets two explicit levers — video-first selection at resolution
(§5.2) and a per-batch video quota in the feed (§8).

---

## 2. Media Types and Tiers

```
RiffleMediaType = 'video' | 'image' | 'text_dominant'
RiffleMediaTier = 1 | 2 | 3 | 4
```

| Tier | Meaning | Sources |
| :--- | :--- | :--- |
| **1** | Direct file, highest precision | Wikimedia Commons (search + entity P18/P10/depicts/category lookups); Wikipedia in-article videos |
| **2** | Direct file, domain-specialized | NASA Image & Video Library, ESA, Internet Archive |
| **3** | YouTube iframe embed | `youtube` adapter (search.list, key-gated), `youtube_curated` adapter (curated channels/videos from `data/youtubeSources.json`) |
| **4** | Image fallback | Wikipedia lead/in-article images, Smithsonian, Openverse, LoC, museums, Europeana, iNaturalist, Pexels (ambient only) |

Card media fields (persisted with the card in `data/contentPool.json`):
`mediaType`, `mediaTier`, `mediaSource`, `imageUrl`, `videoUrl`,
`videoThumbnailUrl`, `youtubeVideoId`, `youtubeStart`, `leadAttribution`,
plus resolution bookkeeping: `qid`, `instanceOf`, `mediaTrace` (truncated),
`mediaAttempts`, `mediaLastOutcome`, `mediaResolvedAt`, `nextUpgradeAt`,
`pacingReason`, `youtubePriority`.

---

## 3. Resolution Pipeline

`server/mediaResolver.ts → resolveMediaForCard(title, category, isTextDominant,
fallbackImageUrl, topicContext, opts)` resolves a card's hook media **once, at
ingest** (and on the maintenance passes in §6). Cascade order:

1. **Explicit text-dominant request** — short-circuits with
   `pacingReason: 'cadence'` (no caller currently passes this; text-only is a
   resolution fallback, not a pacing decision). Optional ambient Pexels loop
   behind `MEDIA_FLAG_AMBIENT_BG`.
2. **Final-result cache** — 30 min TTL, 500 entries. Results whose trace
   contains a timeout/error are **not** cached (flaky sources re-run).
3. **Manual verified table** (`VERIFIED_TOPIC_VIDEOS`) — 2 curated direct
   videos that override everything: Antikythera Mechanism (Lego
   reconstruction, Commons) and Moon (NASA SVS 4K phases). Off-topic entries
   were purged in the W5 audit; the rest fall through to live search.
4. **Persistent asset index** (`data/mediaIndex.json`) — a previously
   verified, still-alive asset is served with zero API spend.
5. **Cheap adapters in parallel** — all registered adapters except `youtube`
   whose `applies()` matches the topic (see §4), under an overall deadline
   (8 s ingest / 5 s interactive) with per-adapter timeouts and query-rung
   caps (3 ingest / 2 interactive).
6. **Entity lookups** — Wikidata QID + P18/P10/depicts/Commons category
   (cached on disk); the entity's own media is queried from Commons and
   prepended as highest-precision candidates.
7. **Hard gates + cross-tier scoring** (`server/mediaScoring.ts`) — the single
   choke point; see §5.
8. **Winner selection + video hunt** — see §5.2. In video-first mode
   (default) a cheap video that clears `MEDIA_VIDEO_PREFER_THRESHOLD` (0.6)
   wins outright and no hunt spend happens; otherwise the video hunt runs —
   **YouTube + Pixabay in parallel** (Tier 3) — even when a good image
   exists, with spend gated as in §5.3. If the hunt comes up empty, the best
   cheap candidate is kept. (Legacy mode, `MEDIA_FLAG_VIDEO_FIRST=0`: the
   hunt runs only when the best cheap candidate is below `MEDIA_GOOD_ENOUGH`
   (0.55).)
9. **Image fallback** — the topic's Wikipedia lead image, else a last-chance
   Commons image (Tier 4).
10. **Genuine miss** — `text_dominant` with `pacingReason: 'no_media'`.

Every attempt appends a structured `ResolutionTrace` step
(`{ tier, source, status: hit|empty|timeout|error|quota|skipped, candidates,
rejected, ms }`), persisted on the card (truncated) and appended to
`logs/media_resolution.jsonl` for the funnel report
(`scripts/media-funnel-report.ts`).

---

## 4. Adapter Registry

15 adapters are registered (`server/mediaResolver.ts`); each implements
`MediaSourceAdapter` (`server/mediaSources/index.ts`) with `applies()`
routing, a rate limiter, a timeout, and a kill switch
(`MEDIA_SOURCE_<ID>=0`). `requiredEnv` adapters skip silently when their key
is unset.

| Adapter | Tier | Kinds | Routing (`applies`) | Key |
| :--- | :-: | :--- | :--- | :--- |
| `commons` | 1 | video, image | always (general source); query ladder: clean → +disambiguator → alias → Commons category; extra Featured-pictures rung | — |
| `nasa` | 2 | video, image | space topics only (`isSpaceTopic`); word-boundary relevance gate | — |
| `archive` (Internet Archive) | 2 | video, image | history / events / science / culture regex | — |
| `esa` | 2 | image, video | space / Earth-science types | — |
| `smithsonian` | 4 | image | general | `SMITHSONIAN_API_KEY` |
| `wikipedia` | 4 (in-article video = 1) | image, video | always — article-embedded media with section context | — |
| `openverse` | 4 | image | always (general CC image net) | optional (higher rate limit) |
| `loc` | 4 | image, video | US / world history regex | — |
| `museums` (Met, AIC, Rijksmuseum, Cleveland) | 4 | image | art / artifact regex | — |
| `europeana` | 4 | image | history / culture | `EUROPEANA_API_KEY` |
| `inaturalist` | 4 | image | species / taxa | — |
| `pexels` | 4 | video | **never in the cascade** (`applies() = false`) — invoked explicitly for ambient backgrounds | `PEXELS_API_KEY` |
| `youtube` | 3 | video | **excluded from the parallel fan-out** — called conditionally by the resolver (video hunt) | `YOUTUBE_API_KEY` |
| `pixabay` | 3 | video | **excluded from the parallel fan-out** — video hunt, runs in parallel with YouTube; direct `.mp4` files, permissive license | `PIXABAY_API_KEY` |
| `youtube_curated` | 3 | video | curated file non-empty + topic match ≥ 0.2 (cheap `playlistItems`/`videos` calls; no-key path for plain video ids) | optional |

Wikidata entity types route topics to specialized adapter sets
(`routeByType` in `server/mediaSources/index.ts`): astronomical bodies →
NASA/ESA; taxa → iNaturalist; artworks → museums/Smithsonian; humans/places/
events → LoC/Archive; unknown types get the general net (Commons, NASA,
Smithsonian, Wikipedia, Openverse). Commons and Wikipedia are always kept as
a floor.

---

## 5. Scoring and Gates

### 5.1 Hard gates (`passHardGates`, applied identically to every adapter)

- **License** — `normalizeLicense()` allowlist (see §1). Note: the normalizer
  also accepts bare "CC" / "Creative Commons" labels — previously those fell
  through to *reject*, which silently killed **every** YouTube candidate at
  the gate (the adapter's `CC (Creative Commons)` label matched no allowlist
  regex), so the whole Tier 3 was dead despite 200+ logged hits. Videos may
  additionally pass on the `embeddable` verdict (non-CC) when
  `MEDIA_VIDEO_LICENSE_MODE=embeddable` (default).
- **Resolution floor** — kind-specific: images 800×600, videos 640×360
  (`MIN_MEDIA_*` / `MIN_VIDEO_*` env); unknown dimensions pass (the client
  error shield is the backstop).
- **Duration** — videos > 600 s (`YOUTUBE_MAX_DURATION_S`) rejected.
- **Dead / reported** — any canonical key in the failure log or reported
  store → rejected.

### 5.2 Cross-tier score

```
score = 0.5·relevance + 0.2·quality + 0.2·visual + 0.1·kindBonus(video)
```

(weights: `MEDIA_WEIGHT_RELEVANCE/QUALITY/VISUAL/KIND_BONUS`). Relevance is
token coverage of the topic (name + disambiguator) in the candidate's
title/description. `visual` (interestingness) starts at 0.5 and adjusts for
MIME type, aspect ratio (landscape 1.2–2.0 preferred), pixel count, a
logo/flag/map/diagram blocklist (−0.45), Commons quality tags (+0.2), and
clip length (≤90 s +0.1). The asset index's accumulated history
(`getAssetIndexAdjustment`: demote failing, promote strong-dwell) is added on
top — the Phase 8 learning loop shapes live picks. An optional semantic judge
(`MEDIA_FLAG_SEMANTIC_JUDGE`) demotes top-K candidates whose text is far
below the median similarity to the article summary.

**Video-first selection** (`MEDIA_FLAG_VIDEO_FIRST`, default on): after
gating, candidates are split by kind. A video that clears
`MEDIA_VIDEO_PREFER_THRESHOLD` (0.6) beats the best image regardless of raw
score — this is the "prioritize video on every topic intro" rule. The floor
keeps the W5 hazard out: a video that can't hold the topic (weak name
coverage / visual) loses to a good image. Without a clearing video, the
resolver spends on YouTube to find one (§5.3) and, if that comes up empty,
keeps the best cheap candidate. In legacy mode (`=0`) the top-scoring
candidate wins with only the mild kind bonus — a high-relevance, high-visual
image beats a weak video.

### 5.3 Video-hunt policy (YouTube + Pixabay)

The hunt runs in parallel (latency = the slower of the two) and the merged
candidates are gated + scored together; the winner rules of §5.2 apply.

**YouTube**

- **Key-gated**; no key → the adapter returns nothing.
- **License** — `YOUTUBE_LICENSE_MODE = embeddable` (default): CC search
  first, then an embeddable search if the CC search yields nothing
  acceptable. Non-CC picks are labeled in attribution; the gate accepts
  them (see §5.1). `cc_only` reverts to permissive-only.
- **Filters** — 60–600 s (30 s minimum for strong candidates: coverage ≥ 0.8
  and quality ≥ 0.5), name relevance ≥ 0.5, topical precision ≥ 0.15 when
  judgeable, ≥ 10 k views, commercial/promo blocklist, blocked-id list,
  dead/reported.
- **Spend** — daily budget of 80 searches (`YOUTUBE_DAILY_SEARCH_BUDGET`)
  split 70 % ingest / 30 % interactive; each `search.list` call actually
  issued consumes a slot (enforced — previously the counter was never
  advanced, so the cap was illusory and the API quota could be silently
  exhausted). Interactive resolves additionally require
  `youtubePriority ≥ 0.5` (`YOUTUBE_PRIORITY_FLOOR`). Quota exceeded
  → blocked until UTC midnight; 429 → 60 s cooldown. Hit results cache 12 h,
  true empties 2 h; timeouts/5xx are never cached as misses.
- Long videos get an embed `start` window (10 % in, ≥ 90 s of content) so the
  interesting part plays.

**Pixabay**

- **Key-gated** (`PIXABAY_API_KEY`); free tier is 100 req/hour and
  10 k/day — the **hourly** limit is the binding one, so spend is gated by a
  daily budget (default 80, `PIXABAY_DAILY_BUDGET`) **and** a rolling
  hourly window (default 90, `PIXABAY_HOURLY_LIMIT`); 429 → 60 s cooldown.
- **License** — the Pixabay Content License is permissive (free for
  commercial use, attribution appreciated): every hit passes the gate and is
  credited as `Pixabay / <user>`.
- **Filters** — 30–600 s (short clips allowed for strong matches: coverage
  ≥ 0.8), name/tag relevance ≥ 0.5, `isGRated` + `isLowQuality` flags,
  dead/reported. Quality comes from popularity (views/likes).
- Like YouTube, interactive resolves require `youtubePriority` above the
  floor (`PIXABAY_PRIORITY_FLOOR`, falls back to `YOUTUBE_PRIORITY_FLOOR`).
  Hit results cache 12 h, true empties 2 h.
- Returns **direct `.mp4` files** (720p preferred) — no iframe, no embed
  fragility; a Pixabay pick is a direct-file video even though it sits in
  Tier 3 (search-based precision, stock-library provenance).

---

## 6. Content Pool & Maintenance Loops

### 6.1 Pool (`server/contentPool.ts`)

- Holds **120–180 cards** (`POOL_SIZE_MIN` / `POOL_SIZE_MAX`), persisted to
  `data/contentPool.json`; evict-oldest rotation.
- **24 h scheduled refresh** (`POOL_REFRESH_INTERVAL_HOURS`): evicts down to
  120, then harvests up to **36 new cards** (≤ 9 per narrative group) by
  walking 17 Wikipedia categories in 4 narrative groups (`HISTORICAL_MYSTERY`,
  `SCIENTIFIC_PHENOMENON`, `BIOGRAPHICAL_INTRIGUE`, `CULTURAL_LORE`) with
  `cmcontinue` deep-walk, topic-quality pre-scoring, and a 5-fact floor.
  Refresh also triggers on pool < 40 at boot and on `POST /api/feed/refresh`.
- **Pre-narrated sources** (`server/preNarrated.ts`, 6 h timer): NASA APOD,
  DPLA (key-gated), LoC Free to Use, Wikipedia "Did you know" — ingested as
  standard cards whose media *is* the source's own asset (Tier 4 image,
  text-dominant facts). They **never enter the tiered cascade** and are
  exempt from the upgrade pass.
- **Seed cards** (`src/data/seedTopics.ts`) run through the full cascade at
  boot; their hand-curated per-fact media is preserved across restarts.

### 6.2 Per-fact media

`assignFactMedia` pairs each fact with a **distinct in-article image**
(`fetchArticleMedia`, up to 12): section match (≥ 2 token overlap) → keyword
match on filename/caption (≥ 2) → least-used cycling that never repeats the
immediately preceding card's asset. Facts with no gallery at all become
`text_dominant`. **Facts are image-only — the video cascade is never run
per-fact** (only the hook card resolves video).

### 6.3 Background passes (`server.ts` timers)

| Pass | Schedule | Budget | Behavior |
| :--- | :--- | :--- | :--- |
| `reresolveFailedMedia` | 30 s after boot + after each refresh + on user reports | 12 replacements/pass | Re-runs the cascade for cards/facts whose media is dead or reported; user-reported slots get priority; pre-narrated cards re-fetch from their source instead |
| `upgradeWeakMedia` | every 24 h (`MEDIA_UPGRADE_INTERVAL_HOURS`) | 50 cards/pass, concurrency 2 | Re-resolves Tier-4 / `text_dominant` cards; applies only if **strictly better** (lower tier, or image→video); exponential backoff 2^attempts days (cap 30), max 6 attempts; only a genuine `empty` consumes an attempt |
| `backfillFactMedia` | boot + every 24 h | 200 cards/pass | Re-images media-less facts from the article gallery, honoring the consecutive-repeat rule |
| Versioned pool cleanup | boot (async) | — | Re-validates cards below `CURRENT_QUALITY_VERSION`; drops topics under the 5-fact floor |

### 6.4 Text-only fallback (`src/utils/mediaCadence.ts`)

`applyTextOnlyFallback` (applied at serve time in `feedService.ts` /
`wikipediaService.ts` and at ingest) marks **media-less** cards
`text_dominant` and repairs legacy data: a `text_dominant` card that still
carries an image is promoted back to an image card. It never demotes a card
that has any usable media.

---

## 7. Media Mix: Observed, Shaped by Two Levers

- **No ratio and no cadence** exist in the code. The enforced media rules
  are the feed variety rule (never 3+ consecutive same media type, §8) and
  the per-batch video quota (§8). Video coverage at the *intro* level is
  shaped by video-first selection (§5.2) plus the relaxed video license
  gate (§5.1).
- The mix emerges from pool composition. Observed (2026-11-16, before the
  video-first change):
  - Pool (125 cards): **15 video (12 %) / 85 image (68 %) / 25 text (20 %)**;
    tiers 14×T1, 1×T2, 100×T4.
  - Facts (1,139): 2 video / 827 image / 310 text.
  - Resolution log (675 resolutions): 29 % video / 64 % image / 8 % text;
    video mostly from Commons, some NASA.
- The pool's video share (12 %) currently lags the resolver's video outcome
  rate (29 %) because the pool is dominated by older cards; the upgrade pass
  converges it slowly (50/pass, 6 attempts max).

---

## 8. Feed Generation (Media-Relevant Facts)

`server/feedEngine.ts → generateFeed` (batch of 10, `DEFAULT_BATCH_SIZE`):

- **5-pool partition**: anchor (1, slot 1, highest final score, dislikes
  excluded) → skipped resurfacing (≤ 2, slots 4 & 8) → new arrivals (≤ 2,
  added since last visit, ≤ 14 days) → wildcards (≤ 2, above-median quality,
  below-median affinity) → probation (~5 % of dampened) → matched remainder.
  Saturated feeds (≥ 75 % seen) shift budget toward resurfacing.
- **Variety rules** (`enforceVarietyRules`, `feedConfig.ts`):
  - ≤ **2 consecutive topics from the same category**.
  - ≤ **2 consecutive topics with the same dominant media type**
    (`MAX_CONSECUTIVE_SAME_MEDIA_TYPE`).
- **Video quota** (`FEED_VIDEO_QUOTA`, default 1): after the batch is built
  and variety-ordered, if it contains fewer than N video topics and unseen
  video topics exist in the pool, the lowest-scored non-anchor slots are
  swapped for the highest-scored unseen video topics, and the variety rules
  re-run. This guarantees the resolver's video-first work actually surfaces.
  `stats.videoCount` in the feed response reports the batch's video share.
- Slotting does **not** target any media ratio beyond the quota; a batch's
  video count is whatever the pool's video share yields (≈ 1–2 per 10 today).

---

## 9. Client Playback & Safety

- **Direct video** (Tiers 1–2 files): `<video autoplay muted loop playsInline>`
  with native controls; streams directly with `referrerpolicy="no-referrer"`,
  falling back to `/api/proxy-video` (Range-aware) on error.
- **YouTube** (Tier 3): iframe with `enablejsapi=1`; a cross-origin
  `postMessage` listener catches error codes 100/101/150, blacklists the id
  for the session, and swaps to the thumbnail instantly.
- **Images** (Tier 4): `<img>` with shimmer loading + verified attribution.
- **Consecutive-duplicate suppression** (`TopicRow.tsx`): a slide whose media
  key (direct video > `yt:<id>` > image URL, normalized across Wikimedia
  thumb/original variants) equals the **immediately preceding** slide's key
  renders text-only. Non-adjacent reuse of an asset is allowed and preferred.
  `cleanCard` mirrors this rule at ingest.
- **Reporting**: one-tap report strips the asset from the pool synchronously
  (`reportedMediaStore`) and triggers a replacement; the client
  `mediaSuppression` store rebuilds the deck in place.
- **Signals** (`src/services/mediaSignal.ts`): `media_view` (dwell),
  `media_complete`, `media_fail`, `media_retry`, `media_report` are batched to
  `POST /api/media/signal` and feed the asset index's promote/demote
  adjustments (§5.2).

---

## 10. Environment Knobs

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `MEDIA_GOOD_ENOUGH` | 0.55 | Score below which YouTube is consulted (legacy mode) |
| `MEDIA_FLAG_VIDEO_FIRST` | on | Video-first selection: a video ≥ the prefer threshold beats any image; YouTube is consulted whenever no cheap video clears it (`0` reverts) |
| `MEDIA_VIDEO_PREFER_THRESHOLD` | 0.6 | Score floor a video must clear to beat the best image |
| `MEDIA_VIDEO_LICENSE_MODE` | `embeddable` | `cc_only` = permissive licenses only; `embeddable` = also accept non-CC YouTube embeds (videos only; images stay strict) |
| `FEED_VIDEO_QUOTA` | 1 | Minimum video topics per feed batch (`0` disables) |
| `MEDIA_WEIGHT_RELEVANCE/QUALITY/VISUAL/KIND_BONUS` | 0.5 / 0.2 / 0.2 / 0.1 | Cross-tier scoring weights |
| `MEDIA_FLAG_SEMANTIC_JUDGE` | off | Top-K summary-similarity demotion |
| `MEDIA_FLAG_AMBIENT_BG` | off | Pexels ambient loops for text-dominant cards |
| `MEDIA_SOURCE_<ID>` | on | Per-adapter kill switch (`=0` disables) |
| `MIN_MEDIA_WIDTH/HEIGHT` | 800 / 600 | Image resolution floor |
| `MIN_VIDEO_WIDTH/HEIGHT` | 640 / 360 | Video resolution floor |
| `YOUTUBE_API_KEY` | — | Enables the YouTube hunt source |
| `YOUTUBE_LICENSE_MODE` | `embeddable` | `cc_only` \| `embeddable` |
| `YOUTUBE_DAILY_SEARCH_BUDGET` | 80 | Daily `search.list` calls |
| `YOUTUBE_INGEST_BUDGET_SHARE` | 0.7 | Ingest vs interactive split |
| `YOUTUBE_PRIORITY_FLOOR` | 0.5 | Min `youtubePriority` for interactive spend |
| `YOUTUBE_MAX_RESULTS` / `YOUTUBE_MIN_DURATION_S` / `YOUTUBE_MAX_DURATION_S` | 20 / 60 / 600 | Search size and duration bounds |
| `YOUTUBE_MIN_RELEVANCE` / `YOUTUBE_MIN_TOPICAL` / `YOUTUBE_MIN_VIEWS` | 0.5 / 0.15 / 10000 | Candidate filters |
| `YOUTUBE_BLOCK_COMMERCIAL` / `YOUTUBE_BLOCKED_IDS` | true / — | Promo blocklist / permanent id block |
| `PIXABAY_API_KEY` | — | Enables the Pixabay hunt source (free: 100 req/hour, 10 k/day) |
| `PIXABAY_DAILY_BUDGET` | 80 | Daily search calls |
| `PIXABAY_HOURLY_LIMIT` | 90 | Rolling 1 h call window (free-tier hourly cap) |
| `PIXABAY_PRIORITY_FLOOR` | 0.5 | Min `youtubePriority` for interactive spend (falls back to `YOUTUBE_PRIORITY_FLOOR`) |
| `PIXABAY_MIN_DURATION_S` / `PIXABAY_MAX_DURATION_S` | 30 / 600 | Clip duration bounds |
| `PIXABAY_MIN_RELEVANCE` | 0.5 | Tag/name relevance floor |
| `SMITHSONIAN_API_KEY` / `EUROPEANA_API_KEY` / `PEXELS_API_KEY` | — | Key-gated adapters |
| `MEDIA_UPGRADE_BUDGET` / `MEDIA_UPGRADE_MAX_ATTEMPTS` | 50 / 6 | Weak-media upgrade pass |
| `MEDIA_UPGRADE_INTERVAL_HOURS` | 24 | Upgrade + fact-backfill cadence |
| `POOL_REFRESH_INTERVAL_HOURS` | 24 | Pool rotation cadence |
| `PRE_NARRATED_REFRESH_HOURS` | 6 | Pre-narrated rotation cadence |
| `DPLA_API_KEY` | — | DPLA pre-narrated source |

---

## 11. Known Gaps

1. **No per-fact video path** — `docs/media-improvements.md` Phase 3.4 planned
   per-fact video when an article-embedded or Commons clip matches a fact's
   section; `assignFactMedia` is image-only, so video appears only on the
   hook card (slide 0) of a topic.
2. **No per-topic video guarantee** — video-first (§5.2) + the feed video
   quota (§8) push video onto every intro that *can* have one, but a topic
   with no relevant video anywhere stays an image; there is no hard "every
   intro must be video" rule.
3. **Pool video share lags resolver hit rate** (12 % vs 29 % as of 2026-11-16)
   — the upgrade pass is the main convergence mechanism; video-first + the
   license relaxation should accelerate it (measure via `npm run media:funnel`
   and the pool's `mediaType` distribution).
4. **No audio tier** — `.ogg` audio remains deferred / out of scope.
5. **Baseline not recorded** — the Phase 0 success metrics in
   `docs/media-improvements.md` (video coverage +50 % relative, relevance
   ≥ 90 %, etc.) have no recorded baseline numbers yet; the funnel report
   (`scripts/media-funnel-report.ts`) produces them on demand.
