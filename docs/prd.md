# SmartScroll — Product Requirements Document (PRD)

> **Status:** This document describes the product **as implemented** in this repository (v2).
> It supersedes the original PRD, which described an earlier design (Redis telemetry queue,
> Google/Apple/Magic-Link escalation, search console, rabbit-hole bridge cards, 4-format card
> shuffling, and an "attention velocity" CTR formula) that was never built or was replaced.

## 1. Executive Summary

**SmartScroll** is a B2C educational web application that redirects the dopamine loop of
infinite scrolling toward light, frictionless, verbatim-sourced learning. Users scroll a
full-screen, vertically snapping feed of **topics** (historical mysteries, scientific
phenomena, biographical intrigue, cultural lore). Each topic is a horizontally swipable
**deck of micro-cards** — a narrative hook, a chronological series of fact cards, and a key
takeaways summary — so a single thumb gesture moves users *deeper* into a story, not just
further down a list.

Core properties:

- **Zero-friction onboarding.** The feed is scrollable the moment the page loads. There is
  no signup, no search bar, and no configuration. An intro card teaches the two gestures
  (swipe **down** for a new topic, swipe **left** for deeper facts).
- **Anonymous device identity.** A silent handshake mints a 365-day device JWT on first
  load. There is no email, no OAuth, and no password. Saved topics and deck progress
  persist per-device (localStorage + server bookmark sync).
- **Trust-preserving content.** All text is verbatim Wikipedia/source prose — extracted,
  sanitized, and chunked — never LLM-rewritten or summarized. The app contains no
  generative-AI calls. Every media asset carries a license badge and a visible attribution
  sheet, and only public-domain / Creative-Commons media is served.
- **User-shaped feed.** Anonymous interaction telemetry (impressions, swipes, dwell,
  citation clicks, saves) feeds a recommendation engine that promotes genuinely engaging
  topics to the top of the *shared* feed and injects unranked new topics as exploration
  controls. The north-star metric is **Depth Conversion Rate (DCR)**.

## 2. Core Constraints & Guarantees

* **No generative AI.** Card text is extracted from source prose with deterministic rules
  (sanitization, protected sentence splitting, pronoun resolution, fingerprint dedupe).
  The `@google/genai` dependency exists in `package.json` but is not called anywhere.
* **No living people / pop culture.** Harvest rejects articles matching contemporary-person
  and entertainment patterns (e.g. "born 19xx/20xx", "living people", "reality television",
  "influencer", "tiktoker"). Notable *historical* figures are allowed (Biographical
  Intrigue is one of the four narrative groups).
* **No stubs or disambiguation pages.** Server harvest requires a summary extract ≥ 110
  characters (client discovery requires ≥ 120) and rejects "is a stub", list pages, and
  `_(disambiguation)` titles.
* **No repeated topics.** The feed engine dedupes by card ID *and* normalized title. When
  the pool is exhausted for a user it triggers a background harvest and returns an empty
  batch — it never recycles a topic the user has already seen.
* **Bounded micro-content.** Fact cards target 160–220 characters, split only at sentence
  boundaries, never mid-clause, and never with ellipses. Decks are capped (19 fact cards
  + hook + summary).
* **License-verified media only.** Public domain / CC0 / CC-BY. Non-permissive files are
  rejected at every layer (gallery harvest, Commons search, resolver). Attribution is
  stated exactly as known — never an invented archive.
* **Resilient media.** Images and videos stream through server proxies with retry/backoff;
  dead URLs are logged and automatically re-resolved to live replacements; client error
  shields degrade cards to styled text-only layouts instead of broken media.

## 3. System Architecture & Data Flow

Stack: **React 19 + Vite + Tailwind v4** SPA served by an **Express + tsx** backend
(`server.ts`), **PostgreSQL** (Drizzle ORM, e.g. Cloud SQL) for durable records, and
**JSON file stores** (`data/`) for the hot in-memory caches. There is **no Redis and no
message broker**: the telemetry buffer is an in-memory queue inside the server process.

```
+------------------------------------------------------------------------+
|                          SERVER (Express + tsx)                        |
|                                                                        |
|  CONTENT POOL (in-memory, persisted to data/contentPool.json)          |
|  * 120–180 cards; 24h rotation harvest (evict-oldest)                  |
|  * 9 hand-curated seed topics                                          |
|  * 16 MediaWiki categories across 4 narrative groups                   |
|  * Pre-narrated sources (APOD / DPLA / LoC / Wikipedia-DYK), 6h cadence |
|                                                                        |
|  FEED ENGINE (/api/feed)                                               |
|  * dedupe by ID + title → Trending Pool vs Control Pool                |
|  * slot matrix + category multiplexing                                 |
|                                                                        |
|  MEDIA RESOLVER (tiered cascade) + media-failure log                   |
|  * image/video/Wikimedia proxies, dead-media re-resolution pass        |
|                                                                        |
|  TELEMETRY QUEUE (in-memory)                                           |
|  * 60s / 150-event batch flush → PostgreSQL                            |
|  * DCR session tracking                                                |
+------------------------------------------------------------------------+
        ^  feeds, media, telemetry            |  cards, bookmarks, users
        |                                     v
+----------------------+            +------------------------------------+
|   CLIENT (React SPA) |            |   PostgreSQL (Drizzle ORM)         |
| * snap feed UI       |            | * users (device JWT identities)    |
| * topic decks        |            | * topics / cards                   |
| * localStorage       |            | * telemetry_events                 |
|   (session, progress,|            | * user_bookmarks                   |
|   device id + JWT)   |            +------------------------------------+
+----------------------+
        |  also talks to open APIs via server middleware
        v
+---------------------------------------------------------------+
|  EXTERNAL SOURCES                                             |
|  * en.wikipedia.org (REST summary, Action API parse/images)    |
|  * commons.wikimedia.org (video/image search, license checks)  |
|  * NASA (APOD, Image & Video Library)                         |
|  * Smithsonian Open Access (CC0)                              |
|  * DPLA (key-gated) / Library of Congress "Free to Use"       |
|  * YouTube Data API v3 (CC videos, key-gated, quota-tracked)  |
+---------------------------------------------------------------+
```

### 3.1 API surface (implemented in `server.ts`)

| Endpoint | Purpose |
|---|---|
| `POST /api/feed` | Recommendation feed. Body: `{ curationType, seenIds, seenTitles, limit }`. Returns `SmartScrollCard[]` with slot indices. |
| `POST /api/auth/device-handshake` | Mints/refreshes the 365-day anonymous device JWT; upserts the `users` row. |
| `POST /api/telemetry/event` / `POST /api/telemetry/batch` | Enqueue events into the in-memory buffer (flushed to Postgres every 60s or at 150 events). |
| `GET /api/telemetry/dcr` | North-star Depth Conversion Rate stats. |
| `GET/POST /api/bookmarks` | Device-scoped saved topics (server-synced). |
| `POST /api/media/resolve` | Runs the media cascade server-side for live/discovery topics (keeps the YouTube key off the client). |
| `GET /api/proxy-image` | Image proxy with UA, retry/backoff on 429/5xx, 7-day immutable cache; 404/410 → failure log. |
| `GET /api/proxy-video` | Video streaming proxy with HTTP Range support. |
| `GET/POST /api/wikimedia` | Allow-listed Wikimedia/Wikidata middleware (policy User-Agent; SPARQL via POST). |
| `POST /api/media/failure` | Client-reported definitively-dead media URL → failure log. |
| `POST /api/metrics/event` | Legacy impression/swipe recorder (also feeds the telemetry queue). |
| `GET /api/feed/health`, `POST /api/feed/refresh` | Pool/metrics diagnostics; manual harvest trigger. |

## 4. Product Features & User Experience

### 4.1 Feature 1: The Feed — Vertical Topics, Horizontal Depth

The interface is a two-axis snap-scroll (TikTok-style vertical, Instagram-style horizontal):

- **Vertical axis = topics.** Full-screen rows with `snap-mandatory`. The first row is the
  **IntroCard** (wordmark, tagline, the three-step how-to, and the two trust principles:
  "No AI Summarization" and "Creative Commons Media"). Scrolling within **2 topics of the
  bottom** prefetches the next batch of 8 from `/api/feed`; a terminal "Unearthing New
  Narratives" loading slide appears immediately and auto-advances when the batch lands.
- **Horizontal axis = the topic deck.** Each topic row is a deck: **Card 0 = Narrative
  Hook** (headline + lead media + 1–2 sentence overview), **Cards 1..N = Statement
  Twist fact cards** (160–220-char verbatim micro-content, chronologically ordered),
  **Card N+1 = Summary Card** (3 deterministic key takeaways, estimated read time, a
  "Next Topic →" trigger, and an "Up Next" teaser for the following topic).
- **Persistent chrome.** A top header (category pill, topic title, source link labeled
  with the actual origin — Wiki/NASA/DPLA/LOC — and a deck progress bar) and a bottom
  dock (Back / Topic↓ + scaling dot indicators / Next, becoming "Done ✓" on the final
  card) are fixed with zero layout shift.
- **Progress resume.** Per-topic deck position is persisted in localStorage (capped at
  100 entries); returning to a topic resumes at the exact saved slide.
- **Keyboard navigation** (arrows / j / k) for desktop.
- **No search.** There is no search console or topic query UI; discovery is entirely
  driven by the automatic feed engine. (The old PRD's search card and rabbit-hole bridge
  cards were never implemented.)

### 4.2 Feature 2: Content Pipeline — Harvest, Structuring, Media

#### 4.2.1 The Content Pool

An in-memory pool of **120–180 cards** (`POOL_SIZE_MIN`/`POOL_SIZE_MAX`), persisted to
`data/contentPool.json`, seeded by **9 hand-curated seed topics** (Antikythera Mechanism,
Ada Lovelace, Hypatia, Ibn Battuta, Mansa Musa, Kola Superdeep Borehole, Tunguska,
Voynich Manuscript, Roman Empire Auction).

A **24-hour rotation timer** (`POOL_REFRESH_INTERVAL_HOURS`) evicts the oldest cards down
to the minimum and harvests up to 36 new ones by walking **16 MediaWiki categories**
across the four narrative groups:

| Narrative group | MediaWiki categories |
|---|---|
| `HISTORICAL_MYSTERY` | Historical mysteries, Anomalies, Lost cities and towns, Unsolved problems in history, Archaeological mysteries |
| `SCIENTIFIC_PHENOMENON` | Fringe science, Accidental discoveries, Unexplained phenomena, Cryptids |
| `BIOGRAPHICAL_INTRIGUE` | Lists of unusual deaths, Impostors, Hermits, People who disappeared mysteriously |
| `CULTURAL_LORE` | Common misconceptions, Mythological objects, Literary hoaxes, Urban legends |

**Pre-narrated sources** top up the pool on a separate **6-hour cadence**
(`PRE_NARRATED_REFRESH_HOURS`, cap `PRE_NARRATED_CAP` = 40): NASA APOD, DPLA
(key-gated), Library of Congress "Free to Use", and the Wikipedia main-page "Did you
know". These run through the identical text rules; their facts are text-dominant by
design (single-image sources).

#### 4.2.2 Text Extraction (deterministic, no LLM)

For each harvested Wikipedia article:

1. **Summary** via REST API (image, extract, canonical title). Reject if < 110 chars,
   stub, or contemporary-person/pop-culture pattern.
2. **Hook section selection** via a 10-word header dictionary
   (`misconception, discovery, controversy, legend, myth, purpose, hoax, legacy, curse,
   origin`) — generic section names ("Career", "History", …) are never used as titles.
3. **Fact extraction** in three stages: genesis sentences from the summary → sentences
   from the hook section → backfill from the summary, with pronoun resolution,
   fingerprint dedupe, and overview-overlap rejection.
4. **Chronology engine:** each fact is classified into a deterministic narrative arc —
   **Background → Key Event → Outcome** (keyword heuristics with a positional prior) —
   and the deck is ordered accordingly.
5. **Micro-content modularization:** text is chunked to 160–220 chars at strict
   sentence boundaries; over-long sentences are rewritten into two complete sentences;
   ellipses are never emitted.
6. **Takeaways + read time:** up to 3 key takeaways (hook sentence, highest-density
   fact, final/outcome fact) and an estimated read time (~200 wpm) are computed for the
   summary card.

#### 4.2.3 Media: Tiered Cascade + Per-Fact Binding

Each card's **hook media** is resolved by a tiered cascade
(`server/mediaResolver.ts`), all subject to an **800×600 minimum quality threshold**
and permissive-license verification:

1. **Tier 1** — verified topic-specific videos (curated) / exact-match Wikimedia Commons
   video search (license-checked).
2. **Tier 2** — NASA Image & Video Library (space/astrophysics topics only).
3. **Tier 3** — YouTube Data API v3 Creative-Commons videos (≤ 10 min; scored for name
   coverage + topical precision + views/likes; commercial/promo content blocklisted;
   daily quota tracked in `data/youtubeQuota.json`).
4. **Tier 4** — Smithsonian Open Access (CC0) → high-res Wikipedia/Commons image.

**Per-fact media** (mixed-media): each fact card is paired with a *distinct* archival
image from the article's own gallery, matched by **sentence-level keyword relevance**
against the image filename + caption (≥ 2 overlapping tokens), falling back to
positional pairing. No two cards in a deck share a media URL; facts without a match
become text-dominant pacing cards. A **~75/25 pacing cadence** (every 4th fact) and a
**15% pacing-card probability** at harvest keep the rhythm visually varied.

**Reliability plumbing:**

- Images/videos stream through server proxies (`/api/proxy-image`, `/api/proxy-video`)
  with UA headers, 429/5xx backoff-retry, and Range support.
- **Media-failure log** (`data/mediaFailures.json`): definitive failures (upstream
  404/410, or client-reported after both proxied + direct fail) are queued; a bounded
  re-resolution pass (budget 12/pass) swaps dead media for live replacements on each
  harvest. Pre-narrated cards re-fetch from their originating source.
- **Client error shield:** failed media unmounts the viewer; the card degrades to a
  text-dominant layout with a category-tinted mesh gradient. A license badge and an
  attribution sheet are always available.

### 4.3 Feature 3: The Recommendation Engine (`/api/feed`)

Given the client's `seenIds` / `seenTitles`:

1. **Dedupe** the pool by card ID and normalized title; drop everything the user has
   seen. If nothing remains, trigger a background harvest and return an empty batch
   (topics never repeat in a session).
2. **Partition** eligible cards into a **Trending Pool** (≥ 1 impression, sorted by
   Final Rank Score) and a **Control Pool** (0 impressions — brand-new/unranked cards).
3. **Slot matrix** (when the trending pool has ≥ 20 cards):
   - Slot 1 — random sample from the top 5% of trending (visual media preferred)
   - Slot 2 — random sample from the 5–10% bracket
   - Slot 3 — random Control Pool card (exploration infusion)
   - Slot 4 — random sample from the 10–20% bracket
   - Slot 5 — another Control Pool card
   - Slots 6+ — **category multiplexing**: cycle through the four narrative groups so
     the discovery zone stays varied.
   If the trending pool is < 20 cards, a gating fallback round-robins across all four
   narrative groups instead.

**Ranking math** (`server/metricsStore.ts`) — replaces the old PRD's "attention
velocity" CTR formula:

$$
\text{Engagement Score} = \frac{\text{swipes} + 1}{\text{impressions} + 2}
\qquad
\text{Final Rank Score} = \frac{\text{Engagement Score}}{(\text{days since added} + 1)^{1.2}}
$$

Laplace smoothing keeps new cards from ranking at 0/0; the time-fatigue decay decays
old cards so the pool stays fresh. Scores live in `data/metrics.json` (in-memory,
debounced atomic writes) and are mirrored to the `cards` table on each telemetry flush.

### 4.4 Feature 4: Auto-Authentication, Persistence & Sharing

- **Device handshake:** on load, the client POSTs to `/api/auth/device-handshake` with
  any stored token/deviceId; the server upserts a `users` row and mints a **365-day
  JWT** (`type: 'anonymous_device'`). The JWT is stored in localStorage. There is **no
  Google/Apple/Magic-Link escalation** — the old PRD's identity-escalation feature was
  never built.
- **Bookmarks:** the save toggle writes to localStorage *and* syncs to
  `user_bookmarks` (keyed by deviceId); server bookmarks merge back on load.
- **Deck progress:** per-topic slide index + completion in localStorage (capped,
  LRU-evicted).
- **Shareable story cards:** a Share button on every card bakes a **9:16 portrait PNG**
  (html2canvas) with the card text, branded gradient, watermark, and a QR code linking
  to the source article, then uses the Web Share API (download fallback).

### 4.5 Feature 5: Telemetry & the North-Star Metric

**Event types:** `IMPRESSION`, `SWIPE`, `DWELL` (capped 0.1–30 s), `DEEP_DIVE_EXPAND`,
`CITATION_CLICK`, `TOPIC_SAVE`.

Flow: client queue (flushes every 15 s, at 20 events, or on `beforeunload`; re-queues on
network failure) → server in-memory buffer (flushes every 60 s or at 150 events, plus on
shutdown) → PostgreSQL `telemetry_events` + aggregated `cards` score updates. Impression
and swipe events also update the in-memory metrics registry immediately so ranking
responds within the same session.

**North-star metric — Depth Conversion Rate (DCR):** the share of active device sessions
that produce at least one *depth* event (`DEEP_DIVE_EXPAND`, `CITATION_CLICK`, or
`TOPIC_SAVE`). Exposed at `GET /api/telemetry/dcr`.

**Honesty note:** engagement figures embedded in card payloads (`globalDailyReaders`,
`citationsCount`, `historicalRevisions`, `attentionVelocity`) are **synthetic
placeholders** for harvested/live cards. The current UI does *not* display them (the
header shows category, title, source, and deck progress only); they exist only as
legacy fields in the card model.

## 5. Data Schemas

### 5.1 PostgreSQL (Drizzle ORM, `src/db/schema.ts`)

```sql
-- Anonymous device identities (JWT-backed)
CREATE TABLE users (
    id            SERIAL PRIMARY KEY,
    device_id     TEXT NOT NULL UNIQUE,
    created_at    TIMESTAMPTZ DEFAULT NOW(),
    last_active_at TIMESTAMPTZ DEFAULT NOW()
);

-- Harvested / pre-narrated topics (card.id doubles as topic id)
CREATE TABLE topics (
    id            TEXT PRIMARY KEY,          -- sha256(pageTitle_section) or source id
    title         TEXT NOT NULL,
    category      TEXT NOT NULL,             -- narrative group / source label
    extract       TEXT,                      -- hook section text
    section_title TEXT,
    word_count    INT DEFAULT 0,
    section_count INT DEFAULT 0,
    media_url     TEXT,
    media_type    TEXT,                      -- 'video' | 'image' | 'text_dominant'
    media_source  TEXT,
    metadata      JSONB,                     -- { curationType, slotIndex, narrativeGroup, ... }
    created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- Delivered cards with ranking scores
CREATE TABLE cards (
    id                TEXT PRIMARY KEY,
    topic_id          TEXT NOT NULL REFERENCES topics(id),
    card_type         TEXT NOT NULL,         -- 'statement_twist', ...
    content           JSONB NOT NULL,        -- full SmartScrollCard
    total_impressions INT NOT NULL DEFAULT 0,
    total_swipes      INT NOT NULL DEFAULT 0,
    engagement_score  REAL NOT NULL DEFAULT 0.5,
    final_rank_score  REAL NOT NULL DEFAULT 0.5,
    updated_at        TIMESTAMPTZ DEFAULT NOW()
);

-- Batched telemetry events
CREATE TABLE telemetry_events (
    id         SERIAL PRIMARY KEY,
    device_id  TEXT NOT NULL,
    card_id    TEXT,
    topic_id   TEXT,
    event_type TEXT NOT NULL,   -- IMPRESSION|SWIPE|DWELL|DEEP_DIVE_EXPAND|CITATION_CLICK|TOPIC_SAVE
    dwell_ms   INT,
    metadata   JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Saved topics per device
CREATE TABLE user_bookmarks (
    id         SERIAL PRIMARY KEY,
    device_id  TEXT NOT NULL,
    topic_id   TEXT NOT NULL REFERENCES topics(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
);
```

### 5.2 JSON file stores (`data/`)

| File | Contents |
|---|---|
| `contentPool.json` | The full in-memory card pool (persisted on every mutation). |
| `metrics.json` | Per-card `{ impressions, swipes, createdAt }` for ranking. |
| `mediaFailures.json` | Definitively-dead media URLs awaiting re-resolution. |
| `youtubeQuota.json` | Daily YouTube Data API quota accounting. |

### 5.3 Client card model (`src/types/index.ts`)

`FeedCard` carries: `cardType` (`narrative` | `statement` | `summary`), `arcStage`
(`background` | `event` | `outcome`), `extractText` (160–220-char verbatim chunk),
media payload (`mediaUrl` / `videoUrl` / `youtubeVideoId` + `mediaTier` 1–4 +
attribution/caption), `sourceUrl`, and legacy synthetic engagement fields.
`TopicDirectoryItem` wraps a deck (`cards[]`) plus `takeaways[]`,
`estimatedReadSeconds`, `sourceLabel`, and category.

## 6. The First-Session Loop (as built)

1. **Intro card (row 0).** Wordmark, tagline ("Guilt-free scrolling through interesting,
   odd topics — where your deep dives dynamically promote the best stories to the top of
   a living feed"), the three-step gesture tutorial, and the two trust principles.
   "Start Exploring ↓" jumps to the first topic.
2. **First topic deck.** The user lands on a Narrative Hook card (lead media + headline
   + overview). Swiping **left** reveals chronologically ordered fact cards
   (Background → Key Event → Outcome), each with its own archival image or a text-only
   pacing beat. The header progress bar and footer dots track position; the first swipe
   past the hook records a `SWIPE` (the core ranking signal).
3. **Summary card.** The deck ends with 3 key takeaways, estimated read time, a
   "Next Topic →" button, and an "Up Next" teaser — closing the loop back to the
   vertical feed, where the recommendation engine has already been reshaping the queue
   from the user's behavior.

## 7. Known Gaps vs. Original PRD (intentional or open)

- **No Redis** — the in-memory queue + Postgres flush is the implemented design.
- **No OAuth escalation** — anonymous device identity only; cross-device sync is not
  supported.
- **No search / custom feeds / rabbit-hole branching** — discovery is fully automatic.
- **Synthetic engagement numbers** — `globalDailyReaders` etc. are placeholders; the UI
  hides them. Real per-card engagement exists only as impressions/swipes/DCR.
- **No DOM virtualization** — rows/decks are real DOM; the feed relies on prefetching
  instead of recycling.
- **Depth thresholds** are the summary-length + stub + contemporary-person rules above,
  not the original 1,500-word / 10-link requirement.
