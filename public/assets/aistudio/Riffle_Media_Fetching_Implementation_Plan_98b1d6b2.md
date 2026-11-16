# Riffle Media Fetching: Implementation Plan

Goal: fetch more relevant, more interesting media, and fetch it for more cards. Based on `media-fetching.md` and the earlier recommendations. This plan is written from the doc alone, not the code or live metrics, so Phase 0 exists to validate assumptions before heavy investment.

## Success metrics

| Metric | Definition | Target (initial guess, set after baseline) |
| :-- | :-- | :-- |
| Video coverage | % of non-pacing cards with tier 1–3 video | +50% relative |
| Any-real-media coverage | % of non-pacing cards with video or image (not `text_dominant`) | ≥ 95% |
| Relevance | % of sampled cards rated on-topic in manual audit (n≈200) | ≥ 90% |
| Interestingness | % of sampled cards where media is a photo/video, not logo/map/diagram | ≥ 85% |
| Failure rate | media failures + reports per 1,000 impressions | no worse than baseline, ideally −30% |
| YouTube efficiency | YouTube-sourced cards per search unit spent | 3× baseline |
| Resolve latency | p95 `resolveMediaForCard` | ≤ 6 s at ingest, ≤ 5 s on `/api/media/resolve` |

## Guiding principles

1. Every change ships behind a flag (`MEDIA_FLAG_*` env vars) and can be rolled back independently.
2. Never regress the existing safety properties: license gates, dead/reported checks, commercial block, YouTube quota protection.
3. Decisions that discard media (pacing, text-dominant) happen as late as possible; decisions that spend scarce quota (YouTube) happen as late and as selectively as possible.
4. Every new source implements the same adapter interface, so the cascade stays small and testable.

## Phase overview

| Phase | Theme | Est. effort | Depends on |
| :-- | :-- | :-- | :-- |
| 0 | Instrumentation and baseline | 2–3 days | none |
| 1 | Coverage leaks (pacing, permanent misses, NASA gate) | 3–4 days | 0 |
| 2 | Query normalization and cross-tier scoring | 1 week | 0 |
| 3 | Wikidata entity layer and article-embedded media | 1–1.5 weeks | 2 |
| 4 | Interestingness filters | 3–4 days | 2 |
| 5 | YouTube policy, quota efficiency, asset index | 1 week | 0, 2 |
| 6 | New sources via adapters | 2–3 weeks (incremental) | 2, 3 |
| 7 | Delivery reliability | 3–4 days | none |
| 8 | Learning loop | 1–1.5 weeks | 0 |

Phases 7 and 8 can run in parallel with anything after Phase 0. Total: roughly 8–10 weeks for one engineer, much less with two.

---

## Phase 0: Instrumentation and baseline

**Why:** we don't know which gate loses the most candidates, or whether misses are real or timeouts.

**Work**

1. Introduce a `ResolutionTrace` object created inside `resolveMediaForCard()` and passed through each tier. Each tier appends `{ tier, source, status: 'hit' | 'empty' | 'timeout' | 'error' | 'quota' | 'skipped', candidates: n, rejected: [{ reason, id }], ms }`. Rejection reasons: `license`, `resolution`, `relevance_name`, `relevance_topical`, `commercial`, `duration`, `dead`, `reported`, `blocked`, `not_gated`.
2. Persist a compact trace on the card (`mediaTrace`, truncated) and emit one structured log line per resolution to `logs/media_resolution.jsonl`.
3. Add `scripts/media-funnel-report.ts` that aggregates the log into: hit rate per tier, rejection reasons per tier, timeout rate per source, % of cards ending tier 4 / `text_dominant`, and latency percentiles.
4. Add fields to the card model (`server/types.ts`): `mediaResolvedAt`, `mediaAttempts`, `mediaLastOutcome`, `pacingReason`. These are used by Phases 1 and 8.
5. Run the baseline over the whole pool (re-resolve in dry-run mode, results not persisted) and manually audit 200 random cards for relevance and interestingness. Record this as the benchmark.
6. Build a fixed regression set (\~150 topics across categories: people, places, science, art, species, space, abstract concepts) for offline before/after comparison of every later phase.

**Done when:** the funnel report runs, the baseline numbers are recorded in this doc, and the regression set exists in `data/mediaRegressionTopics.json`.

---

## Phase 1: Fix coverage leaks

### 1.1 Pacing decided at serve time

- Remove the `Math.random() < 0.15` text-dominant assignment in `contentPool.buildSeedCards()`. Resolve media for every seed topic.
- Change `src/utils/mediaCadence.ts` so the every-4th pacing slot is filled from cards with the weakest media (no media, tier 4 lead image only) among the next N candidates, instead of the purely positional card. Fall back to positional if no weak card is within the window, so cadence is preserved.
- Keep the text-dominant short-circuit in the resolver for explicit pacing requests, but record `pacingReason` (`cadence`, `no_media`) so we can tell forced pacing from genuine misses.
- Tests: cadence still yields \~25% text-dominant; no card with tier 1–3 video is chosen as a pacing card while a media-less candidate exists in the window.

### 1.2 Upgrade pass for permanent misses

- New `contentPool.upgradeWeakMedia()` job: selects cards where `mediaTier === 4` or `mediaType === 'text_dominant'` (excluding deliberate pacing) and `mediaAttempts < MAX` (default 6), ordered by expected impressions then age.
- Exponential backoff: next attempt after `2^attempts` days (cap 30). Store `nextUpgradeAt`.
- Per-pass budget (`MEDIA_UPGRADE_BUDGET`, default 50 cards) and a concurrency cap of 2 so it never competes with user-facing resolves. Run off-peak (cron or startup + every 6 h).
- Replacement is applied only if strictly better (higher tier, or image to video), reusing the `reresolveFailedMedia` apply rules (real media, not dead/reported).
- Distinguish outcomes: `empty` (genuinely nothing) vs `timeout`/`error`. Only `empty` consumes an attempt; timeouts retry sooner.

### 1.3 Negative-cache hygiene

- In `mediaResolver.ts`, never cache timeout or 5xx results as misses. Cache true empties only, with the existing 2 h TTL for YouTube and 30 min for the resolved cache.
- Raise the Commons/NASA abort timeout at ingest (background, no user waiting) to \~8 s, keeping 4–5 s for `/api/media/resolve`. Make this a parameter of `resolveMediaForCard` (`mode: 'ingest' | 'interactive'`).

### 1.4 NASA gate

- Replace the regex with a word-boundary regex that adds missing terms (black hole, venus, mercury, neptune, uranus, pluto, hubble, webb, iss, voyager, astronaut, rocket, shuttle, orbit, satellite, exoplanet), removes false-positive stems (`mars` becomes `\bmars\b`; `solar` requires `solar (system|eclipse|flare|wind|cycle)` or `\bsun\b`).
- Longer term (Phase 3): gate on Wikidata type or Wikipedia category instead of regex. Or drop the gate: NASA runs in parallel and has its own strict relevance gate.
- Add NASA image results (not just video) as a tier 4 candidate source.

**Done when:** text-dominant share of non-cadence cards is near 0; the upgrade job reduces tier 4 / text-dominant share measurably on a pool copy; NASA hit rate on space topics rises.

---

## Phase 2: Query normalization and cross-tier scoring

### 2.1 Title normalization (`server/mediaQuery.ts`, new)

- `normalizeTopic(title)` returns `{ clean, disambiguator, tokens, aliases }`: strips parentheticals into `disambiguator`, lowercases, removes stopwords, handles diacritics and plurals.
- Aliases come from Wikipedia redirects (`prop=redirects`) and, after Phase 3, Wikidata aliases.
- Query ladder per source: (1) `clean`, (2) `clean + disambiguator`, (3) top alias, (4) parent topic (first Wikipedia category or Wikidata `instance of`/`part of` label). Stop at the first rung that yields an accepted candidate; cap rungs per source to bound latency and quota.
- The name-coverage gates (Commons filename, YouTube title) use `clean` tokens and the disambiguator separately (disambiguator is a bonus, not a requirement).

### 2.2 Unified candidate model

```ts
interface MediaCandidate {
  source: 'verified' | 'commons' | 'nasa' | 'youtube' | 'smithsonian' | 'wikipedia' | /* Phase 6 sources */ string;
  tier: 1 | 2 | 3 | 4;
  kind: 'video' | 'image';
  url: string;
  thumbnailUrl?: string;
  width?: number; height?: number; durationSec?: number;
  title: string; description?: string; categories?: string[];
  license: string; attribution: string;
  features: { relevance: number; quality: number; visual: number; freshness?: number };
  provenance: { query: string; rung: number; rank: number };
}
```

Each source adapter (Phase 6 formalizes this) returns `MediaCandidate[]` with raw features; scoring happens in one place.

### 2.3 Cross-tier scoring

- `scoreCandidate(c, topic)` = `wR·relevance + wQ·quality + wV·visual + wK·kindBonus`, with a mild video bonus (video preferred, but a high-quality, highly relevant image beats a weak video). Weights live in env/config and are tuned against the regression set.
- Cascade becomes: run cheap sources in parallel (verified, Commons, NASA, and later Phase 6 sources), collect candidates, apply hard gates (license, resolution, dead/reported, commercial), score, and only call the expensive source (YouTube) if the best candidate is below `MEDIA_GOOD_ENOUGH` (default tuned from baseline) or is an image-only result.
- Keep the existing YouTube scoring internally and normalize its output into `features`.

### 2.4 Semantic relevance judge (flagged)

- For the top K (3–5) candidates after hard gates, an optional `relevanceJudge()` compares candidate title/description/categories to the article summary. Start with a cheap embedding similarity (precomputed article embedding vs. candidate text); optionally add an LLM yes/no check for borderline scores only, to control cost.
- Cache judge results by `(topic, assetKey)`.
- Flag: `MEDIA_FLAG_SEMANTIC_JUDGE`. Evaluate on the regression set before enabling globally.

**Done when:** regression-set relevance (manual audit) is equal or better with the new scoring; mediocre-first-tier wins drop in the trace report.

---

## Phase 3: Wikidata entity layer and article-embedded media

### 3.1 Entity resolution (`server/wikidataService.ts`, new)

- `resolveEntity(title)`: Wikipedia `prop=pageprops&ppprop=wikibase_item` gives the QID. Then fetch the entity (`wbgetentities`) for: `instance of` (P31), P18 image, P10 video, P373 Commons category, P935 Commons gallery, aliases, sitelinks count.
- Persist `{ qid, instanceOf: [...], commonsCategory }` on the card and cache entities on disk (`data/entityCache.json`, 30-day TTL). This is also the type signal that Phase 6 routing uses.

### 3.2 Commons lookups, highest precision first

1. P10 (video) and P18 (image) if present and permissively licensed.
2. Commons structured-data search: `filetype:video haswbstatement:P180=<QID>`. This relies on Commons depicts statements, which have partial coverage; treat zero results as normal. Verify the syntax against the live API in the spike before building on it.
3. Files in the P373 category (and one level of subcategories), videos first, then images.
4. Existing text search with the normalized query ladder (Phase 2).

### 3.3 Article-embedded media

- New `fetchArticleMedia(pageTitle)`: use the Wikipedia REST `media-list` endpoint if still available, else `action=parse&prop=images` per section (and the newer Core REST media links if needed). Spike first, since Wikimedia has been moving RESTBase endpoints.
- Output: ordered items with `section`, `caption`, `type` (image/video/audio), `showInGallery`. Videos from the article become tier 1 candidates with a high relevance prior (they are in the article by construction).
- Replace the gallery fetch in `fetchPageGallery()` with this, keeping the existing filename blocklist, license, 800×600 and reported checks.

### 3.4 Per-fact media

- Extend `assignFactMedia()`: when facts are generated from article text, tag each fact with its source section; match to media whose `section` equals that section (strong signal), then token overlap on caption (existing logic), then the semantic score if enabled.
- Remove positional pairing as the default. A fact without a good match becomes `text_dominant` (or reuses the card's hook media at most once).
- Allow per-fact video when an article-embedded or Commons clip matches a fact's section.

### 3.5 NASA gate on entity type

- Replace the regex gate with `instanceOf` in a space-related type set (or Wikipedia category ancestry), keeping the widened regex as fallback.

**Done when:** a measurable share of topics get media from QID or article sources; per-fact pairings in the audit sample are on-topic more often than positional pairing.

---

## Phase 4: Interestingness filters

- **Image feature extraction.** For Commons and Wikipedia images, compute `visual` from: MIME type (penalize SVG, PNG diagrams, GIF), aspect ratio (prefer landscape 1.2–2.0), pixel count, filename/category blocklist (logo, flag, map, coat of arms, signature, diagram, chart, icon, locator, stub), and Commons quality signals.
- **Quality tags.** Boost files in Featured pictures, Quality images, and Valued images (via `incategory:` queries or `extmetadata` categories). Fetch these as a separate query rung, not as a hard requirement.
- **Lead image handling.** Do not accept the Wikipedia lead image automatically: run it through the same `visual` score. If it fails (logo, map, portrait for a non-person topic), prefer the best article or category image instead.
- **Video preferences.** Prefer clips ≤ 90 s for Commons/Internet Archive; for YouTube, loosen the 60 s minimum for strong candidates and use embed `start`/`end` to play an interesting window where useful. Keep the 600 s cap.
- **Resolution floor.** Make the floor kind-specific: images 800×600, video 640×360 (env-tunable). Render low-res video with a blurred-fill background in `RiffleMediaViewer`.
- **Text-dominant backgrounds.** Optionally use ambient looping clips for text-dominant cards (see Phase 6, Pexels/Pixabay) instead of a gradient; keep behind `MEDIA_FLAG_AMBIENT_BG` and confirm it fits the product's "public domain archive" positioning first.

**Done when:** the audit shows fewer logos/maps/diagrams as primary media, and the blind A/B (old vs. new picks on the regression set) prefers the new picks.

---

## Phase 5: YouTube policy, quota efficiency, and the asset index

### 5.1 Policy decision (needs a human owner)

Decide whether to continue CC-only or also allow any embeddable video via the official iframe (never proxied or downloaded). Considerations: much higher hit rate and relevance; embedding is generally permitted by YouTube's terms, but the product currently promises a CC/public-domain catalog, and creators can remove videos or change settings. Get a legal/product sign-off, then implement as `YOUTUBE_LICENSE_MODE = cc_only | embeddable` with the non-CC mode labeled in attribution. Default to `cc_only` until decided.

### 5.2 Spend fewer search units

- **Selective spend:** only call `search.list` when no candidate meets `MEDIA_GOOD_ENOUGH` (Phase 2.3) and the card has high expected impressions (rank/position in pool or popularity signal). Add `youtubePriority` to cards.
- **Cheap endpoints:** build a curated channel/playlist list (`data/youtubeSources.json`) and use `playlistItems.list` + `videos.list` (1 unit each) to maintain a local index of candidate videos with `status.license`, duration, and metadata, refreshed daily within budget. Match topics against the local index first; only fall through to `search.list` on a miss.
- **Budget shaping:** split the daily budget into slots (e.g. 70% ingest/upgrade, 30% interactive) so interactive scroll can't be starved.
- **Quota increase:** file a YouTube API quota extension request with the product description.

### 5.3 Persistent asset index (`data/mediaIndex.json` or a small DB table)

- Key: QID (fallback normalized title). Value: ranked list of vetted assets with source, license, score, last verified, failure/report counts, and impression count.
- Write path: after each accepted resolution. Promotion path: an asset with ≥ N impressions and zero failures/reports gets `verified: true`; these replace manual `VERIFIED_TOPIC_VIDEOS` over time (keep the manual list as an override).
- Read path: the resolver checks the index first, and falls back to related QIDs (parent/part-of) so related topics reuse good assets (Moon → lunar eclipse).
- Revalidate index entries on read against dead/reported keys (as the in-memory cache does today).

**Done when:** YouTube-sourced cards per search unit improves; interactive resolves no longer hit the "budget spent" path before evening UTC.

---

## Phase 6: New sources via adapters

### 6.0 Adapter framework (build first)

```ts
interface MediaSourceAdapter {
  id: string;
  tier: 1 | 2 | 3 | 4;
  kinds: ('video' | 'image')[];
  applies(topic: TopicProfile): boolean;       // routing by entity type, category, text
  search(topic: TopicProfile, ctx: { signal: AbortSignal; budget: Budget }): Promise<MediaCandidate[]>;
  rateLimit: { qps: number; dailyBudget?: number };
  requiredEnv?: string[];                       // adapter skips silently if missing
}
```

- A registry in `server/mediaSources/index.ts`; the cascade iterates adapters whose `applies()` is true, runs them in parallel under per-adapter rate limiters (reuse the YouTube queue pattern), collects `MediaCandidate[]`, then scores.
- Migrate existing sources (Commons, NASA, Smithsonian, Wikipedia lead, YouTube) onto the adapters first, with no behavior change, verified by the regression set.
- Shared: per-adapter timeout, structured trace entries, license normalization (`normalizeLicense()` returning `{ ok, spdx, attributionRequired }`), and a source-level kill switch (`MEDIA_SOURCE_<ID>=0`).
- Routing: `TopicProfile = { qid, instanceOf, category, summary, tokens }`. A `routeByType()` table maps Wikidata types to adapter sets (below). Unknown types use general sources only.

### 6.1 Source rollout

Implement in this order (highest expected value per effort first). For each: write the adapter, add a license mapper, add unit tests with recorded fixtures, run the regression set with the adapter on/off, and ship behind its flag. Verify current API terms, auth requirements, and rate limits during each spike, since they change.

| Order | Source | Kind | Route to | Notes |
| :-- | :-- | :-- | :-- | :-- |
| 1 | Openverse (`api.openverse.org`) | images | all topics (general CC image net) | Filter `license_type` to permissive and `category=photograph`; use its aspect ratio/size fields; register for higher rate limits. Covers Flickr, museum and other CC aggregators. |
| 2 | Internet Archive | video, images | history, events, science/tech, culture | Use the search API with `mediatype:movies` and public-domain/CC license filters; prefer collections like Prelinger, NASA and the Moving Image Archive; direct MP4/WebM derivatives. Metadata is noisy, so keep the strict relevance gate and favor short clips. |
| 3 | Library of Congress (`loc.gov` JSON API) | images, film | US/world history, people, places, events | Public-domain items only (check rights fields); good for photographs and early film. |
| 4 | Met Open Access, Art Institute of Chicago, Rijksmuseum (and Cleveland) | images | artworks, artists, artifacts, art movements | Filter to CC0/open-access with images; match via artist/title/QID. Tighten the Smithsonian matcher in the same pass (currently first row with one token match). |
| 5 | Europeana / DPLA | images, some AV | history, culture, European topics | Keys required; filter by license/rights statement; large catalog with variable metadata. |
| 6 | ESA, ESO, Webb and NOAA/USGS imagery | images, video | space and Earth-science types | Confirm each provider's API or feed and license (many are CC BY); attribution required in `leadAttribution`. |
| 7 | iNaturalist / GBIF (+ Biodiversity Heritage Library) | images | species, taxa (P31 taxon) | Use only observations with permissive photo licenses (CC0, CC BY, CC BY-SA); take research-grade; BHL for historic illustrations. |
| 8 | Pexels / Pixabay video | video (ambient) | text-dominant backgrounds only (Phase 4 flag) | Not CC and not topic-specific: use strictly as decorative, never as the card's primary "relevant" media. Needs a product-fit decision. |

### 6.2 Per-source acceptance criteria

- Hard gates applied identically: license, resolution (kind-specific), dead/reported, commercial where relevant.
- Canonical identity: add the source's URL patterns to `src/utils/mediaIdentity.ts` so reports suppress all representations of an asset (extend `extractMediaKeys`, add tests).
- Attribution: each adapter fills `attribution` in the same "artist · license · via Source" format; the viewer renders it unchanged.
- Proxying: add each new host to the image/video proxy allowlist if one exists, with the Wikimedia-style retry/timeout policy; note any hotlinking rules.
- Hit-rate and latency numbers recorded in the funnel report; an adapter that adds < 1% net coverage or has > 10% timeout rate gets disabled.

**Done when:** adapters 1–4 are live; routing by entity type is in place; regression-set coverage and relevance improve against Phase 3 results.

---

## Phase 7: Delivery reliability

- **Direct video for Wikimedia/Commons.** For `<video>` playback from `upload.wikimedia.org`, load directly with `referrerpolicy="no-referrer"` (no CORS needed for plain playback) and fall back to `/api/proxy-video` on error. Keep image proxying for caching and sandbox reasons. Confirm in the browser matrix (iOS Safari, in-app browsers, the iframe sandbox the doc mentions).
- **Prefer transcodes.** When Commons provides pre-transcoded variants (e.g. 480p/720p WebM or VP9), choose by network/viewport instead of the original; fall back to the original.
- **Prefetch.** Preload the poster and begin buffering for the next card's video when idle.
- **Proxy resilience.** Add a small server-side response cache for proxied images (disk/CDN) so Wikimedia 429s don't repeat; add a CDN in front if traffic warrants it. Keep the 404/410-only rule for the failure log.
- **Failure-to-replacement latency.** When the client reports a dead asset, apply the replacement from the asset index (Phase 5.3) immediately before falling back to a full cascade.

---

## Phase 8: Learning loop

- **Signals.** Add client events per media impression: `media_view` (dwell ms, swipe-away under 1 s, completed/loop count for video, retry, failure, report) keyed by canonical asset key, source, and tier. Batch-send to a new `POST /api/media/signal`; store aggregated counters in the asset index.
- **Per-asset use.** Assets with high failure/skip rates are demoted in scoring and eventually evicted from the index; assets with strong dwell are promoted and reused across related topics.
- **Per-source/tier use.** Weekly job summarizes outcome rates per source and tier; use it to adjust adapter weights in the scoring function and to disable underperformers. Keep a human-in-the-loop review at first.
- **Experimentation.** Assign users to scoring-weight variants (A/B by user hash), measuring dwell, completion, report rate, and session length. Ship weights only when a variant wins on dwell without raising reports.
- **Privacy.** Aggregate and drop user identifiers server-side; document in the privacy notes.

---

## Cross-cutting engineering

**Data model changes (`server/types.ts`, `data/contentPool.json`):** `mediaResolvedAt`, `mediaAttempts`, `nextUpgradeAt`, `mediaLastOutcome`, `pacingReason`, `qid`, `instanceOf`, `mediaTrace` (truncated), `youtubePriority`. Write a one-time migration that backfills defaults; all new fields are optional so old cards keep working.

**New env knobs:** `MEDIA_FLAG_*` per feature, `MEDIA_GOOD_ENOUGH`, `MEDIA_UPGRADE_BUDGET`, `MEDIA_SOURCE_<ID>`, per-source API keys, `YOUTUBE_LICENSE_MODE`, scoring weights, kind-specific resolution floors. Add them to the §7 table in `media-fetching.md`.

**Testing**

- Unit: normalization, scoring, gates, license mapper, canonical keys for each new source, cadence selection.
- Contract: recorded-fixture tests per adapter (no live network in CI); a nightly live smoke test against the regression set that alerts on source breakage.
- Offline eval: regression-set runs per phase with before/after funnel and manual audit samples.
- Safety: assert reported/dead assets never surface from any adapter or from the asset index.

**Rollout**

1. Ship Phase 0 to production and gather a week of data.
2. Enable each flag on a pool copy, compare to baseline, then on \~10% of new ingests, then all ingests.
3. Re-resolve existing pool cards in the background via the upgrade job (not in a big-bang migration).
4. Keep rollback simple: flags off restores prior behavior; the asset index and traces are additive.

**Docs:** update `media-fetching.md` (sections 2, 3, 4, 6, 7, 8) and `docs/media.md` as each phase ships; add `docs/media-sources.md` for adapter authoring.

---

## Risks and mitigations

| Risk | Mitigation |
| :-- | :-- |
| Wikidata/Commons structured search or REST endpoints behave differently than assumed (partial coverage, deprecations) | One-day spike per endpoint at the start of Phase 3; fall back to text search and `action=parse` |
| New sources introduce license or attribution mistakes | Central `normalizeLicense()`; allowlist of accepted licenses; attribution audit sample per source before enabling |
| Added fan-out raises latency and rate-limit errors | Per-adapter timeouts and rate limiters; cheap sources in parallel, expensive ones conditional; `interactive` vs `ingest` modes |
| Relevance regresses with looser candidates (Internet Archive, Openverse) | Keep hard relevance gates; semantic judge on top K; per-source disable thresholds |
| LLM/embedding judge cost | Only top K after hard gates, cached, flagged; borderline-only LLM calls |
| Non-CC YouTube embeds conflict with product positioning | Explicit policy decision (Phase 5.1) before enabling; clear labeling |
| Upgrade job competes with user traffic | Low concurrency, off-peak schedule, separate quota slot |
| Scope creep | Each phase has a "done when" and a flag; phases 6.1 items 5–8 are optional and cut first |

## Open decisions

1. YouTube: stay CC-only or allow any embeddable video? (Phase 5.1)
   1. ANSWER: CC as default, if nothing found, ignore CC requirement
2. Are ambient stock clips (Pexels/Pixabay) acceptable for text-dominant cards? (Phase 4, 6.1 #8)
   1. ANSWER: if they are relevant, yes.
3. Which API keys and accounts can be provisioned (Openverse registration, Europeana, Rijksmuseum, Pexels, YouTube quota extension)?
   1. ANSWER: all of them
4. Is there a CDN or object store available for proxy caching? (Phase 7)
   1. ANSWER: No
5. Who owns the manual audit (relevance and interestingness) each phase?
   1. ANSWER: Me, builder.

## Suggested sequencing

- **Weeks 1–2:** Phase 0, Phase 1, start Phase 2 (normalization), Phase 7 quick wins.
- **Weeks 3–4:** Phase 2 (scoring), Phase 3 spikes and implementation, Phase 4.
- **Weeks 5–6:** Phase 5, adapter framework and migration of existing sources (6.0), Openverse.
- **Weeks 7–9:** Remaining sources in order (6.1), Phase 8 signals and A/B.
- **Week 10:** Doc updates, cleanup of manual `VERIFIED_TOPIC_VIDEOS`, final audit versus baseline.
