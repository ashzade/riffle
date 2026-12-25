# How the Riffle Feed Works

This document describes how Riffle selects topics and subtopics, scores and orders each feed batch, and reacts to user metrics and telemetry events based on the current implementation.

---

## 1. Topic & Subtopic Taxonomy and Selection

### Taxonomy (`src/data/curationConfig.ts`)

Topics are organized in a two-level hierarchy used consistently across harvesting, filtering, and display:

- **9 Narrative Groups (top-level topics):**
  - `HISTORICAL_MYSTERY` — Historical Anomalies & Mysteries
  - `SCIENTIFIC_PHENOMENON` — Scientific Phenomena & Oddities
  - `BIOGRAPHICAL_INTRIGUE` — Biographical Intrigue & High Drama
  - `CULTURAL_LORE` — Cultural Myths, Hoaxes & Lore
  - `CRIME_AND_DECEPTION` — Crimes, Cons & Cover-ups
  - `DISASTERS_AND_FAILURES` — Disasters & Near-Misses
  - `LOST_INGENUITY` — Lost Knowledge & Ancient Ingenuity
  - `CELESTIAL_ODDITIES` — Cosmic Oddities
  - `INTERNET_FOLKLORE` — Internet Folklore
- **Subtopics (`DISCOVERY_CATEGORIES`):** Each narrative group owns a disjoint list of canonical MediaWiki `Category:...` entries (e.g., `Category:Ghost ships` under `HISTORICAL_MYSTERY`, `Category:Confidence tricks` under `CRIME_AND_DECEPTION`).
- **Group harvest exclusions (`GROUP_EXCLUSION_PATTERNS`):** Group-scoped regex filters skip sensitive or list titles during harvesting. Currently configured for `INTERNET_FOLKLORE`: `/addiction/i`, `/disorder/i`, `/sex position/i`, `/list of/i`.

### Building the Eligible Candidate Set (`server/servingIndex.ts`, `server/feedEngine.ts`)

On each `POST /api/feed` request:

1. **Serving set:** Combines the hot in-memory content pool with compact rankable stubs for all active permanent-archive topics (`getServingCandidates`). Only the cards returned in the batch are lazily hydrated with full slide decks (`hydrateServingCards`).
2. **Reported media stripped:** Reported/suppressed media is removed before ranking (`stripReportedMediaFromCard`).
3. **Title deduplication:** Pool cards and archive stubs are deduplicated by normalized title key.
4. **Hard eligibility gates:** Every candidate must pass:
   - **Fact floor:** Must meet `MIN_FACTS` (5–10 fact decks; no single-card verbatim bypass).
   - **Safety gate (`cardSafetyVerdict`):** Fail-closed check using stored categories and Wikidata vitality signals (prevents unverified or living biographies from surfacing).
   - **Generic topic filter:** Excludes blocked generic titles (`isServerGenericTopicExcluded`).
   - **Seen & muted exclusions:** Excludes any ID or normalized title in `seenIds`, `seenTitles`, or server-tracked `downvotedIds` for the `deviceId`.
5. **Reader topic/subtopic filter (`topicFilter`, behind `FF_TOPIC_ONBOARDING`, default OFF):**
   - Persisted client-side in `localStorage` under `riffle:topic_prefs` as `{ groups, categories? }`.
   - Absent or `groups: []` ("show everything") means **unfiltered**.
   - When active, matching is **strict**: the card's `narrativeGroup` must be in `filter.groups`; if that group also has refined subtopic picks (`categories[group]`), the card's `parentCategory` must match one of the canonical `DISCOVERY_CATEGORIES` names. Unknown stored names are ignored; selecting all or zero valid subtopics treats that group as unrefined (all subtopics match).
   - **Shared deep-link exception:** A `sharedTopicId` bypasses `topicFilter` only (it still must pass the fact floor, safety gate, and seen/downvote exclusions).
   - **Soft-boost experiment (`FF_TOPIC_ONBOARDING_SOFT_BOOST`, default OFF):** When enabled alongside an active `topicFilter`, non-matching cards stay eligible (preventing narrow-selection exhaustion) and matching cards receive a configurable score boost (`topicOnboardingBoostMultiplier`, default `1.5×`).
   - **Exhaustion:** If an active strict filter yields 0 eligible cards, the server returns `exhaustion.groupsWithCards` (only groups with ≥1 servable card) and the client suppresses unfiltered Wikipedia fallback discovery.

---

## 2. Feed Scoring & Sort Order

Every batch uses a deterministic PRNG seed (`batchSeed`, or a default hash of `deviceId`, seen/skipped counts, `limit`, `curationType`, and active `topicFilter` fingerprint) so cards do not randomly reshuffle across identical requests.

### Step A: Scoring Each Eligible Card (`server/qualityScore.ts`, `server/thumbsDownAlgorithm.ts`)

1. **Global Quality (`server/qualityScore.ts`, `server/metricsStore.ts`):**
   - **Default mode (`FF_EVERGREEN_DCR_RANKING` ON by default, ADR-0017):** Uses a Bayesian posterior anchored to an intrinsic editorial readiness prior (40% media readiness, 30% deck depth, 20% article quality score, 10% hook length) **scaled onto the empirical DCR scale** via `baseline * (0.85 + 0.3 × intrinsicPrior)` (`baseline` is the impression-weighted catalog average DCR, clamped to `[0.04, 0.50]`, defaulting to `0.12` when `< 5` rated cards or `< 100` total impressions exist). Blends with `k = 20` pseudo-impressions against observed DCR conversion rates (`goDeeper` `0.28`, `completion` `0.24`, `saves` `0.22`, `shares` `0.14`, `positiveFeedback` `0.06`, `dwell` `0.06`; excludes `sourceClicks`), applies a gentle decay exponent (`0.05`), and multiplies by the calibrated disapproval **dampener** (`[0.25, 1.0]`).
   - *Legacy alternative (`FF_EVERGREEN_DCR_RANKING=false`):* Uses empirical-Bayes smoothed rates `(count + k × catalogAvg) / (impressions + k)` with `k = 30` (falling back to Laplace `(count + 1) / (impressions + 2)` only when no catalog priors are available) across:
     - `goDeeper`: weight `0.22`
     - `activeDwell`: weight `0.20` (50% `hook_viewed_3s` rate + 50% average dwell clamped to `45s`)
     - `saves`: weight `0.18`
     - `positiveFeedback`: weight `0.13`
     - `completion`: weight `0.12`
     - `shares`: weight `0.10`
     - `returnVisit`: weight `0.05` (over distinct visitors, not impressions)
     - `sourceClicks`: weight `0.05` (external Wiki/source/citation clicks; excluded from DCR)
   - Normalizes by total positive weight sum, applies freshness decay `quality / (daysSinceAdded + 1)^0.3` (lowered from `1.2` in ADR-0017), and multiplies by the calibrated disapproval **dampener** (`[0.25, 1.0]`).

2. **Personal Relevance (`[0, 1]`):**
   - Personalization strength `α_eff` ramps linearly from `0` (cold user) up to `0.5` at `8` signals (`personalizationK`, lowered from `15`; quiet signals count `0.5` each).
   - `personalRelevance = 0.6 × categoryAffinity + 0.4 × relatedOverlap`
     - `categoryAffinity`: positive signal weight per `narrativeGroup` (including `+0.5` for long dwells `≥15s` and `+0.5` for `RELATED_TOPIC_CLICK`), scaled against the user's **top unpenalized category** (`weight / normalMax`), soft-penalized by downvotes (30-day half-life) and repeated quick skips (`≥3` distinct `<2s` skips in a category, `0.15` per extra skip capped at `0.6`, respecting the `0.3×` floor).
     - `relatedOverlap`: fraction of the card's `relatedTopics` that the user has previously engaged with (including `RELATED_TOPIC_CLICK`, excluding downvoted cards).

3. **Final Score Blend:**
   - `finalScore = globalQuality × (1 - clamp01(α_eff) × (1 - clamp01(personalRelevance))) × sessionDampenMultiplier`
   - Zero-relevance cards are penalized at most **50%** (at full `α_eff = 0.5`), never zeroed.

4. **Trend + Live Boost (`FF_WIKIMEDIA_TREND_BOOST` / `FF_WIKIMEDIA_LIVE_BOOST`, both default ON):**
   - Trend: boosts matching non-dampened cards from a daily-cached Wikimedia Topviews spike (latest day vs. mean of previous 7 days), max `1.2×` (`TREND_BOOST_MAX_MULTIPLIER`, clamp 1.0–1.5).
   - Live: boosts topics with ≥3 distinct editors in the last 60 minutes of the `recentchange` EventStream (`news = log2(distinct editors)`), max `1.35×` (`LIVE_BOOST_MAX_MULTIPLIER`, clamp 1.0–2.0). Stream reconnects are live-only — no resume cursor is verified, so edits during downtime are missed.
   - Combined trend × live multiplier caps at **2.0×**; both share a boosted-slot budget (default 4, `TREND_BOOST_MAX_SLOTS`, clamp 0–5). Dampened cards are never boosted; a missing live snapshot falls back to trend-only.

### Step B: Pinned Lead Slots (`server/feedEngine.ts`)

Before assembling the pool-balanced batch (assuming the card is eligible this session):

- **Slot 0:** Shared `?t=` deep-link topic (`sharedTopicId`), if present.
- **Next pinned slot (Slot 0 or Slot 1):** Today's Topic (`dailyFeatures` for the current UTC date — deterministically chosen from illustrated, non-retired, recently unfeatured servable topics).

### First-Session Opening Batch (`FF_FIRST_SESSION_CURATION`, default OFF)

After pinned-card assembly (Step B), a brand-new visitor gets a curated opening batch of at most **6** cards instead of the normal pool composition. The gate requires all of: the flag on, no active `topicFilter`, `lastVisitAt == null`, and `seenIds` / `seenTitles` / `skippedIds` / `tailCategories` all empty, and no device-signal history for the `deviceId`. Any history takes the normal Step C path.

`pickFirstSession` picks, in order:

1. **Video first** — the best-scored video card from a narrative group not already used by a pinned card (pinned cards still lead the batch).
2. **Group-diverse strict pass** — the best-scored remaining cards from narrative groups not used yet. The strict pass excludes text-only, dampened, and anchor-excluded cards.
3. **Relaxation** — only to fill the batch: first relaxing group diversity (still strict on media/dampening/anchor), then relaxing all of those.

`finalizeFeedResponse` still runs the video quota and variety rules after `pickFirstSession`.

### Step C: 5-Pool Batch Composition (`FF_POOLS_VARIETY_RESURFACING`, default ON)

Remaining slots (default batch size `10` on initial load, `6` on load-more) are filled in this order, each ranked by `finalScore` (with deterministic shuffle tie-breaking):

1. **Returning-visitor New Arrivals** (when `lastVisitAt` is supplied): Unseen non-skipped topics published after `lastVisitAt` lead the batch (category-separated) and are pinned.
   - Otherwise, **Anchor (index 0):** Top-ranked fresh card that is not `anchorExcluded` (`relativeDislike >= 2.0` with `>= 50` impressions).
2. **Skipped / Resurfaced:** Up to `2` topics (expands to `ceil(limit × 0.3)` when ≥75% of the catalogue is seen), placed at preferred 0-indexed slots `[3, 7]` (Slots 4 and 8). Auto-caps to `1` slot (non-saturated) once both resurfaced and first-time cohorts have `≥30` views and resurfaced go-deeper rate lags first-time by `≥20%`.
3. **Mid-feed New Arrivals:** Up to `2` (or `3` when saturated) topics published within the last `14` days (when not already prioritized at the top).
4. **Wildcards:** Up to `2` unseen topics with `globalQuality >= median` and `userCategoryAffinity < median` (cold-user fallback: above-median quality from a different category than the head card).
5. **Probation:** Small chance (`0.05 × limit`, max 1 per batch when batch ≥ 6 slots) to re-test a dampened topic mid-feed for recovery.
6. **Matched Fresh:** Fills remaining open slots by `finalScore`. Matched, new-arrival, wildcard, and probation picks are interleaved round-robin into open slots, then topped up with any leftover eligible cards.

### Step D: Video Quota & Variety Rules

1. **Video Quota (`FEED_VIDEO_QUOTA`, default `1`):** Guarantees at least 1 video topic per batch (when unseen video candidates exist) by replacing the lowest-scored non-protected slot with the highest-scored unseen video card.
2. **Variety Guard (`enforceVarietyRules`):**
   - **Max 1 consecutive** topic from the same normalized display category (`parentCategory` stripped of `Category:`, else `narrativeGroup`).
   - **Max 2 consecutive** topics with the same dominant media type (`video` / `image` / `text`).
   - Pinned slots (deep-link, Today's Topic, prioritized new arrivals, swapped-in video slots) never move. Repair uses forward-swapping, falling back to a frequency-greedy reorganization if one category dominates supply, then re-fixes media runs.

### Step E: Client-Side Behavior (`src/App.tsx`, `src/services/freshFeedCache.ts`)

- **Warm-start cache (`FF_FRESH_FEED_CACHE`, default ON):** Stores up to `10` unseen non-resurfaced topics in `localStorage` (`riffle:fresh_cache`, 24h TTL) and pops `2` immediately on repeat opens before fresh server results arrive.
- **Unfiltered fallback discovery:** On load-more, if the server returns fewer than `6` topics and **no** `topicFilter` is active, the client tops up from live Wikipedia discovery categories and then random historical topics, running `separateByCategory` client-side against the current feed tail.

---

## 3. Metrics & Events That Impact the Feed

All events flow through `telemetryQueue` (`src/services/telemetryService.ts` → `POST /api/telemetry/batch` → `server/telemetryQueue.ts`; legacy `POST /api/metrics/event` routes through the same queue).

### Events Affecting Ranking & Personalization

| Event | Global Quality Impact | Per-Device Personalization Impact | Anti-Gaming / Notes |
| --- | --- | --- | --- |
| `IMPRESSION` | `impressions`, `visitors`, `returnVisitors` | `visits`, `lastVisitAt`, per-device `quickSkip` (`0 < visibleMs < 2s`) | Drops fast flicks `< 1000ms` from global impressions; max 60/day per `(device, card)`. `≥3` distinct quick-skipped cards in a category apply a weak negative (`0.15` per extra, cap `0.6`). Carries `hookViewed3s` flag. |
| `HOOK_VIEWED_3S` | `hookViewed3s` (half of active dwell engagement) | None | Slide 0 held ≥ 3s. |
| `DWELL` | `activeDwellMs` / `dwellSamples` | `+0.5` category weight & `α_eff` ramp on long reads `≥15s` (once per card) | Client caps at 30s/event; scorer clamps avg at 45s. Bypasses one-shot dedup. |
| `DEEP_DIVE_EXPAND`, `GO_DEEPER_OPEN` | `goDeeper` (weight `0.22`) | `+2` category weight, adds to engaged set | 5-min dedup, max 5/day per `(device, card)`. Counts in DCR. |
| `RELATED_TOPIC_CLICK` | `goDeeper` (weight `0.22`) | `+0.5` category weight, `+0.5` `α_eff` ramp, adds to engaged set | 5-min dedup, max 5/day. Counts in DCR and go-deeper analytics. |
| `TOPIC_COMPLETE`, `GO_DEEPER_COMPLETE` | `completion` (weight `0.12`) | `+1` category weight, adds to engaged set | 5-min dedup, max 3/day. `TOPIC_COMPLETE` counts in DCR. |
| `TOPIC_SAVE` | `saves` (weight `0.18`) | `+1` category weight, adds to engaged set | 5-min dedup, max 5/day. Counts in DCR. Also hard-excluded client-side from future feeds. |
| `SHARE` | `shares` (weight `0.10`) | `+1` category weight, adds to engaged set | 5-min dedup, max 3/day. Counts in DCR. Also hard-excluded client-side. |
| `MORE_LIKE_THIS` | `positiveFeedback` (weight `0.13`) | `+2` category weight, adds to engaged set | 5-min dedup, max 5/day (vote switches allowed up to daily cap). |
| `LESS_LIKE_THIS` | **Layer B** weighted downvote + dampener | Permanently mutes card; **Layer A** soft category/tag penalty (`0.35`, 30d half-life, `0.3×` floor) + **session dampening** (`0.5×` for next `10` slots on cards sharing ≥2 tags) | 1 active vote per `(device, card)`. Global vote weight = `voterReliability × fitFactor × recency` (90d half-life). `fitFactor`: `0.5` if category is below user's median affinity (`0.25` for `"not_for_me"` reason, `1.0` for `"low_quality"` / normal). Smoothed against catalog baseline μ (`k = 30`); `dampener = max(0.25, 1 / (1 + 0.6 × max(0, relativeDislike - 1)))`. |
| `FEEDBACK_CLEAR` | Reverses vote delta & removes weighted downvote | Removes downvote context & session dampening | Allows clean undo. |
| `DISLIKE_REASON` | Updates stored downvote `fitFactor` (`0.25` vs `1.0`) | None | Only when optional reason prompt is enabled (`FF_DISLIKE_REASON_PROMPT`, default OFF). |
| `WIKI_CLICK`, `SOURCE_CLICK`, `CITATION_CLICK` | `sourceClicks` (weight `0.05`) | Dedup/cap gate only | Max 5/day. **Excluded** from DCR and from `evergreenDcrRanking`. |
| `SWIPE` | `swipes` (stored in DB/legacy score) | Gate only (60/day) | Not used in the active `feedEngine` quality formula. |

### Client-Side History Affecting Eligibility (`src/services/topicProgress.ts`)

Stored in `localStorage` (`riffle:topic_history`, capped at 120 entries):

- **Hard-excluded (`seenIds` / `seenTitles`):** completed, progressed past Slide 1 (`lastIndex > 1`), saved, shared, downvoted, viewed in the current session, inside the `24h` resurface cooldown, or already resurfaced `2` times (`MAX_RESURFACE_COUNT`).
- **Eligible for resurfaced slots (`skippedIds` / `skippedTitles`):** stopped at Slide 0 or 1 (`lastIndex <= 1`), not engaged/saved/shared/downvoted, seen in a prior session ≥ `24h` ago, and resurfaced `< 2` times.

### Events Tracked But Not Affecting Feed Ranking

`DECK_OPENED` (funnel-only; intentionally excluded from `goDeeper` and DCR), `TOPIC_VIEW`, `CARD_VIEW`, `FEED_REASON_SHOWN`, `FEED_REASON_CLICKED`, `ONBOARDING_COMPLETED`, `INTRO_SHOWN`, `INTRO_DISMISSED`, `HELP_OPENED`, `TIP_SHOWN`, `TIP_DISMISSED`, `GESTURE_USED`, `GESTURE_ERROR`, `TOPIC_PICKER_SHOWN`, `TOPICS_SAVED`, `FEED_EXHAUSTED_SHOWN`, `MEDIA_LOAD_FAILED`, and `MISSING_MEDIA_IMPRESSION`.

---

## 4. Key Configuration Defaults & Known Nuances

### Feature Flag Defaults (`src/config/feedConfig.ts`)

- **ON by default:** `introCadenceAndHelpGesture`, `freshFeedCache`, `poolsVarietyAndResurfacing`, `newThumbsDownAlgorithm`, `evergreenDcrRanking`, `wikimediaTrendBoost` (8-day Wikimedia Topviews spike: latest day vs. mean of previous 7 days), `wikimediaLiveBoost` (live recentchange edit activity, combined cap 2.0×).
- **OFF by default:** `thumbsDownShadowMode`, `optionalDislikeReasonPrompt`, `topicOnboarding`, `topicOnboardingSoftBoost`, `firstSessionCuration`.

### Notable Implementation Gaps / Nuances

- **Cross-batch `tailCategories` is forwarded by `/api/feed`:** `server.ts` passes the last 5 sanitized category strings from `req.body.tailCategories` into `generateFeed()`.
- **Resurfacing go-deeper monitoring:** Local `data/analytics.json` currently has 0 resurfaced views (`7` first-time views), so the automatic `1`-slot cap activates only once both cohorts reach `30` views and resurfaced go-deeper rate lags first-time by `≥20%`.
- **`.env.example` comments are stale:** Comments still describe all feed-improvement flags as defaulting OFF, whereas `src/config/feedConfig.ts` enables five of them by default.
- **Editorial review queue:** Cards with `relativeDislike >= 2.5` and `>= 100` impressions are flagged for `GET /api/feed/review-queue` (admin-auth gated).
