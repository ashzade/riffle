# Riffle — Product Requirement Document (PRD)

> This document describes how Riffle **actually works** as implemented in this
> repository. Where a behavior is behind a feature flag, the flag name and
> default are stated. All thresholds live in `src/config/feedConfig.ts` and
> `server/qualityScore.ts` and are tunable at runtime via environment
> variables — no code change required.

## 1. Executive Summary & Core Philosophy

**Riffle** is a B2C educational web app that redirects infinite-scroll
dopamine loops toward low-friction micro-learning. Instead of a social feed,
users get a vertical, TikTok-style snap-scroll of **topics** — real historical
anomalies, scientific phenomena, biographical intrigue, and cultural lore —
each rendered as a horizontal deck of cards: one narrative **hook card**
followed by **5–10 fact cards**, each with its own archival image or video.

### 1.1 Product Surface

* **Tech stack:** React 19 + Vite + Tailwind SPA served by an Express
  (`tsx`) server. The server owns the content pool, feed engine, media
  resolution, and telemetry; the client renders and reports.
* **The feed:** a vertical snap container of topics. Prefetching the next
  batch starts 3 topics (or 3 horizontal cards) before the terminal loading
  slide, so scrolling never blocks.
* **The deck:** each topic is a horizontal swipe of cards. Card 0 is the
  narrative hook (bounded to ~45 words / 260 chars at strict sentence
  boundaries); cards 1..N are facts with per-fact media. Facts that have no
  media render as **text-dominant pacing cards** — text-only is a fallback,
  never a random coin flip.
* **Depth actions:** "Go deeper" (loads more facts for a topic), related-topic
  chips, source/Wikipedia links, save/bookmark, share, and thumbs-up /
  thumbs-down feedback with optional "more like this / less like this"
  signals.
* **Onboarding & retention UX:** a full-screen intro card (14-day return
  cadence), a swipe-right help gesture overlay, unboxed contextual tips
  (capped per session), and a terminal "read today" loading screen.
* **Sharing:** every topic is shareable as a `/?t=<cardId>` deep link with
  server-rendered Open Graph previews; the receiving client reconstructs the
  topic from the pool (graceful fallback if the card was evicted).

### 1.2 North Star Metric — Depth Conversion Rate (DCR)

DCR is the percentage of active scroll sessions that convert from passive
swiping to active depth exploration (deep-dive expansion, citation/source
click, or topic save). It is computed server-side from the telemetry queue
and exposed at `GET /api/telemetry/dcr`, alongside a full analytics
dashboard at `GET /api/telemetry/metrics`.

### 1.3 Target Mindsets

* **The "Guilt-Free Reset" (primary):** a 10-minute break during commutes,
  wind-downs, or work pauses — fast intrigue without outrage or brain fog.
  Deliberately, the ranking model assigns **zero weight to dwell time** so the
  feed optimizes for learning value, not time-in-app.
* **The "Lifelong Knowledge Collector" (secondary):** a continuous,
  high-context stream of non-trivial historical and scientific narrative.

---

## 2. Core Constraints & Guarantees

* **Zero-friction onboarding:** the feed is scrollable on landing. No forms,
  no paywall.
* **Anonymous device identity:** on first launch the client performs a device
  handshake (`POST /api/auth/device-handshake`). The server mints a **365-day
  JWT** bound to a device UUID and persists a `users` row (when the database
  layer is enabled). All personalization and feedback is keyed to this
  anonymous deviceId — no personal advertising profiles.
  *(Note: OAuth "identity escalation" from the original PRD is not
  implemented; bookmarks and signals are device-scoped.)*
* **Authentic content, minimal synthesis:** the overwhelming majority of text
  is **unmodified** source text — Wikipedia sections, pre-narrated archive
  passages, or verbatim sourced paragraphs — passing through a strict
  sanitization pipeline (see §5). An **optional LLM curation step** exists at
  harvest time (env-gated, off by default): it may re-rank and label
  deterministic-pipeline candidates but every emitted sentence must be
  grounded in the source article; ungrounded sentences are discarded, and any
  failure falls back to the fully deterministic pipeline.
* **Narrative philosophy:** the curation engine excludes living contemporary
  pop celebrities and pop-culture gossip, favoring **structural events and
  phenomena over celebrity chronology**.
* **Guaranteed topic depth (as implemented):** a topic must pass a
  **Topic Quality Score** gate (page length, language-link count, 7-day
  pageviews, Featured/Good status) at harvest, and must retain a **hard
  5-fact floor** after cleaning — a card that cannot reach 5 facts is
  rejected, never published short. The original "≥1,500 words / ≥3
  sub-sections / link degree ≥10" thresholds are superseded by this scoring
  gate.
* **Anonymized telemetry:** impressions, swipes, dwell, completions,
  go-deeper, saves, shares, and feedback are queued in memory, batched to the
  database every 60s, and anti-gamed (see §4.2).

---

## 3. System Architecture & Data Flow

```
+-----------------------------------------------------------------------+
|                            SERVER (Express + tsx)                     |
|                                                                       |
|  Content Pool (in-memory, persisted to data/contentPool.json)         |
|  * 120–180 cards; oldest evicted on refresh (24h cadence)             |
|  * Wikipedia category harvest + pre-narrated + sourcing + seeds       |
|  * Media cascade, failure log, reported-media blocklist               |
|                                                                       |
|  Feed Engine (POST /api/feed)                                         |
|  * Ranking: global quality x personal relevance, 5-pool assembly      |
|  * Feature-flagged, env-tunable, audited (feed_decisions)             |
|                                                                       |
|  Telemetry Queue (in-memory) -- 60s batch --> PostgreSQL (optional)   |
|  Media proxies (image/video, disk-cached, Range-aware)                |
|  Wikimedia/Wikidata middleware (allow-listed, policy UA)              |
+-----------------------------------------------------------------------+
            ^                                    |
            | JSON payloads                      | events (batched)
+-----------------------+                        v
|   CLIENT (React SPA)  |               +---------------------------+
| * vertical snap feed  |               |  PostgreSQL (drizzle/pg)  |
| * horizontal decks    |               |  users, topics, cards,    |
| * local seen/skipped  |               |  telemetry, bookmarks,    |
| * live Wikipedia      |               |  feed_decisions           |
|   discovery fallback  |               |  (no-op if SQL_HOST unset)|
+-----------------------+               +---------------------------+
```

### 3.1 Storage Model

* **Primary content store is a JSON file + in-memory pool**
  (`data/contentPool.json`), not the database. The pool is the source of
  truth for feeds; the database is a secondary sync target.
* **PostgreSQL is optional.** When `SQL_HOST` is unset (local dev), the
  drizzle handle is a no-op proxy: bookmarks and telemetry persistence
  silently disable, and everything else runs unchanged.
* **Supporting JSON stores** in `data/`: metrics, user signals, analytics,
  asset index, media failure log, reported media, sourcing config, quotas.
* **Media disk cache** (`data/mediaProxyCache`): immutable public-domain
  media is cached on disk (6h eviction) so repeat views never re-hit the CDN.

### 3.2 API Surface

| Route | Purpose |
| :--- | :--- |
| `POST /api/feed` | Batched recommendation feed (seen/skipped ids+titles, lastVisitAt, batchSeed, limit, deviceId) |
| `POST /api/auth/device-handshake` | Anonymous device JWT minting |
| `POST /api/telemetry/event` · `/api/telemetry/batch` | Telemetry ingestion |
| `GET /api/telemetry/dcr` · `/api/telemetry/metrics` | North star + analytics dashboard |
| `GET/POST /api/bookmarks` | Device-scoped saved topics |
| `POST /api/metrics/event` | Legacy impression/swipe endpoint (routed through the same queue) |
| `GET /api/flags` | Server-side feature-flag state (client syncs at boot) |
| `GET /api/feed/health` · `/api/feed/review-queue` | Pool/metrics diagnostics; editorial review queue |
| `POST /api/feed/refresh` | Manual harvest + pre-narrated + sourcing refresh |
| `GET/POST /api/sourcing/review(-queue)` | Human approve/reject gate for review-mode sources |
| `POST /api/topics/curate` · `GET /api/topics/curated` | Background upgrade of live-discovered topics |
| `GET /api/share/topic` | Resolve `?t=<cardId>` deep links back to cards |
| `GET /api/proxy-image` · `/api/proxy-video` | Media proxies (disk-cached, Range/206 support, 429 backoff) |
| `GET /api/wikimedia` | Allow-listed Wikimedia/Wikidata middleware (browser never speaks to Wikipedia directly; policy UA injected) |
| `POST /api/media/failure` · `/api/media/signal` · `/api/report` · `GET /api/reported-media` | Dead-asset reporting, media engagement signals, global reported-media blocklist |

---

## 4. Content Pipeline

Content enters the pool from **four independent pipelines**, each on its own
cadence, all deduped by card id **and** normalized title:

### 4.1 Wikipedia Category Harvest (24h cadence)

* Walks **18 categories across 4 narrative groups** (Historical Mystery,
  Scientific Phenomenon, Biographical Intrigue, Cultural Lore) using
  `cmcontinue` tokens so successive refreshes walk *deeper* into each
  category instead of re-fetching the first pages.
* Targets **36 new cards per refresh** (≤9 per group); candidates are
  pre-ranked by Topic Quality Score before any expensive HTML/media fetch.
* Each article runs through: REST summary (stub/disambiguation filter,
  contemporary-celebrity filter) → full HTML/section fetch → **deterministic
  snippet pipeline** (structural gate, surprise scoring, MMR selection,
  5–8 facts) → optional grounded LLM curation → per-fact archival media
  assignment → hook section matched against the intrigue header dictionary
  (`misconception, discovery, controversy, legend, myth, purpose, hoax,
  legacy, curse, origin`) → related-topics graph (top-8 body links, refs and
  templates stripped).
* **Pre-narrated sources** top up short harvests: NASA APOD, DPLA
  (key-gated), and Wikipedia "Did you know" — harvested on a separate **6h
  cadence**. These cards are single-image by design; their facts are
  text-dominant pacing cards.
* **Content Sourcing pipeline** (6h cadence): **verbatim** first-paragraph
  passages from Simple Wikipedia, English Wikipedia, and the Cleveland
  Museum of Art, with cheap-first filtering (word count, cue words,
  blocklists — all tunable in `data/sourcingConfig.json` without a release).
  Review-mode sources land in a **human approve/reject queue**
  (`/api/sourcing/review`). Verbatim cards are single-slide: the passage is
  never sanitized, split, or re-chunked.
* **Seed topics:** a hand-curated baseline deck (ancient engineering,
  astrophysics, exploration, economics, cartography…) that guarantees a
  non-empty pool at first boot; every seed also runs the full media
  resolution cascade.
* **Versioned pool cleanup:** cards below the current quality version are
  asynchronously re-validated (structural gate + score per fact), pruned, or
  dropped below the 5-fact floor — with reject-reason stats logged.

### 4.2 Media Resolution & Lifecycle

Every card resolves display media through a **tiered multi-source cascade**
of adapters: Wikimedia Commons, NASA, Smithsonian, Wikipedia, YouTube,
curated YouTube channels, Pixabay, Openverse, Internet Archive, Library of
Congress, museums, plus optional Europeana/ESA/iNaturalist/Pexels. Tiers
(1 = strongest) feed ranking; candidates are relevance-scored and gated,
with a full **resolution trace** persisted per card and logged to
`logs/media_resolution.jsonl`.

* **Per-fact mixed media:** each fact gets its *own* archival image —
  section match first, then filename/caption keyword relevance (≥2 token
  overlap), then least-used cycling. No two *consecutive* rendered cards may
  show the same asset; non-adjacent reuse is allowed and preferred.
* **Quality & license gates:** images must be public-domain/CC-licensed and
  ≥800×600; UI icons, logos, and flags are blocklisted.
* **Self-healing:** dead assets (upstream 404/410 or client-reported) are
  logged and re-resolved on a bounded daily pass; user **reports**
  (`/api/report`) strip the asset globally (disk + Firestore-synced
  blocklist) and trigger immediate replacement; a **weak-media upgrade pass**
  (exponential backoff, budget-capped) re-attempts tier-4/text-only cards so
  topics that had no media at ingest get better assets over time.
* **Client-side:** the browser never loads media directly — everything
  streams through `/api/proxy-image` / `/api/proxy-video` (disk-cached,
  Range-aware, with 429 backoff) so referrer blocks, CORS, and CDN throttles
  never blank a card.

### 4.3 Text Sanitization Pipeline

All non-verbatim text passes: citation/tag stripping
(`[1]`, `[citation needed]`), MediaWiki artifact removal, protected-sentence
splitting, leading-pronoun resolution, phrase-level deduplication against
the hook and against each other (fingerprint + similarity), length gates,
and boilerplate-pattern rejection. Takeaways and estimated read time are
always recomputed from the *final* hook + facts so a takeaway never cites a
pruned fact.

---

## 5. Feed Engine & Recommendation

`POST /api/feed` returns a batch (default 10 topics) assembled from the pool.
Eligibility: passes the 5-fact floor (or is verbatim), not in the client's
`seenIds`/`seenTitles` (deduped by normalized title key), and not
downvoted by this device. When eligible supply runs low, a background pool
refresh is triggered.

### 5.1 Scoring

* **Global quality** is a weighted sum of card events — completion 0.15,
  go-deeper 0.25, saves 0.20, shares 0.10, positive feedback 0.15, negative
  feedback −0.15, return visits 0.10, **dwell 0** (deliberate) — with
  freshness decay `score / (daysSinceAdded + 1)^1.2`.
* **Personal relevance** = 0.6 × category affinity + 0.4 × overlap with the
  user's engaged related-topics. Personalization strength **α ramps with the
  user's signal count** (full strength at 15 signals, max α = 0.5), so new
  users get a pure global feed — no filter bubble on day one.
* **Anti-gaming:** one-shot events are deduped per (device, card) within a
  5-minute window and capped per calendar day (e.g. 3 completions, 60
  impressions).
* **Thumbs-down algorithm** (flag `newThumbsDownAlgorithm`, off by default;
  `thumbsDownShadowMode` computes-and-logs without ranking): Layer A applies
  personal tag penalties with 30-day half-life and short session dampening;
  Layer B calibrates global dampeners against a catalog-wide Bayesian prior
  (k=30), excludes heavily-disliked cards from anchor slots, grants
  ~5% "probation" recovery slots, and feeds an **editorial review queue**
  for topics with sustained high relative dislike.
* **Auditability:** every returned card logs a `feed_decisions` row
  (score components, pool, honest selection reason, cold-start/wildcard
  flags) for dashboarding.

### 5.2 Batch Assembly

Two paths, selected by the `poolsVarietyAndResurfacing` flag (off by
default). Both use a **deterministic seeded PRNG** per batch so Back/Forward
navigation never reshuffles the deck.

**Legacy path** — category-diverse selection (round-robin over narrative
groups with score jitter) with guaranteed budgets: ~20% cold-start cards
(<30 impressions) and ~20% out-of-interest **wildcards** for personalized
users.

**5-pool path** — the batch is partitioned into:

| Pool | Budget | Placement |
| :--- | :--- | :--- |
| **Anchor** | 1 | Slot 1 — fresh, high-quality, relevant, passes dislike exclusion |
| **Skipped (resurfaced)** | ≤2 (up to 30% when saturated) | Slots 4 & 8 — topics the user skipped, after a 24h cooldown, max 2 resurfacings |
| **New arrivals** | ≤2 | added since last visit, ≤14 days old |
| **Wildcard** | ≤2 | above-median quality, below-median affinity — deliberate novelty |
| **Probation** | ~5% | dampened topics given a recovery slot |
| **Matched** | remainder | best-scored fresh cards |

Post-assembly rules (both paths):

* **Variety:** never 3+ consecutive topics from the same category, and never
  3+ consecutive topics with the same dominant media type (swaps respect
  pinned slots).
* **Video quota:** at least 1 video topic per batch when unseen videos exist
  (`FEED_VIDEO_QUOTA=0` disables).
* **Saturation shift:** when ≥75% of the catalog is seen, skipped/new-
  arrival budgets expand to keep the feed feeling fresh.
* **Honesty:** cards carry a `feedReason` ("Because you explored …",
  "Related to …", "Popular with readers", "Something different") shown only
  when the underlying match clears a 0.4 relevance threshold.

### 5.3 Client-Side Local State & Live Discovery

* The client keeps `seenIds`/`skippedIds`/`lastVisitAt` locally and sends
  them with every batch; the **fresh-feed warm-start cache** (flag
  `freshFeedCache`) holds the last 10 topics for 24h. Cached rows are an
  offline / slow-network fallback, not a first paint: while the first live
  `/api/feed` batch is in flight the feed renders the loading screen, so slot
  0 never swaps a cached story out from under the reader. The cached rows are
  revealed if that batch fails, comes back empty, or overruns the boot grace
  period (6s).
* **Live discovery fallback:** when the pool is exhausted, the client
  discovers topics directly from Wikipedia (through the allow-listed
  `/api/wikimedia` middleware), builds the deck locally with the same
  deterministic pipeline, and signals the server
  (`POST /api/topics/curate`) to run the full harvest/upgrade in the
  background — so future views of that topic get the upgraded deck.

### 5.4 Feature Flags

All rollout behavior is server-authoritative via `FF_*` env vars, served at
`GET /api/flags`, and applied by the client at boot. Flags (all default
**off**): `FF_INTRO_CADENCE`, `FF_FRESH_FEED_CACHE`,
`FF_POOLS_VARIETY_RESURFACING`, `FF_NEW_THUMBS_DOWN`,
`FF_THUMBS_DOWN_SHADOW_MODE`, `FF_CONTEXTUAL_TIPS`,
`FF_DISLIKE_REASON_PROMPT`. Every numeric threshold (cooldowns, budgets,
decay, weights) is likewise env-tunable.

---

## 6. Telemetry & Measurement

* Events (impression, swipe, dwell, deep-dive, citation/source click, save,
  share, feedback, onboarding, tips, gestures) are batched from the client
  into the **in-memory telemetry queue**, anti-gamed, and flushed to
  PostgreSQL every 60s (no-op without the DB layer).
* Per-card **metrics records** (impressions, swipes, completions, saves,
  shares, feedback, downvotes) persist in `data/metrics.json` and drive the
  ranking model — this replaces the original Redis queue with a simpler
  in-memory + JSON design.
* **DCR** (North Star) and the analytics dashboard are computed from the
  queue and exposed at `/api/telemetry/dcr` and `/api/telemetry/metrics`.
* Media engagement (view dwell, completion, failure, retry, report) is
  batched to `/api/media/signal` and aggregated into the **asset index**,
  which feeds ranking, demotion, and upgrade ordering.

---

## 7. Scheduled Background Work

| Job | Cadence (env-tunable) |
| :--- | :--- |
| Pool harvest + rotation (evict-oldest) | 24h (`POOL_REFRESH_INTERVAL_HOURS`) |
| Pre-narrated refresh (APOD/DYK/DPLA) | 6h (`PRE_NARRATED_REFRESH_HOURS`) |
| Content sourcing refresh | 6h (`SOURCING_REFRESH_HOURS`) |
| Weak-media upgrade pass | 24h (`MEDIA_UPGRADE_INTERVAL_HOURS`) |
| Fact-media backfill | 24h + once at boot |
| Media re-resolution (dead URLs) | with harvest + on client report |
| Proxy disk-cache eviction | 6h |
| Source/tier outcome summary | daily (7-day rolling window) |
| Telemetry flush to PostgreSQL | 60s |
