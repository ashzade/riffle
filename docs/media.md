# Media Architecture: Tiered Resolution Pipeline

This document describes how SmartScroll cards get their media payload: the content
pool, the four-tier resolution pipeline, feed-engine behavior that touches media,
and the client playback rules. Every claim here is traceable to
`server/contentPool.ts`, `server/mediaResolver.ts`, `server/feedEngine.ts`,
`server/metricsStore.ts`, or `src/components/media/SmartScrollMediaViewer.tsx`.

It supersedes the older PRD text (fixed 20-card ratio matrix, cadence rules,
Wikidata P18/P10 + Smithsonian tiers). See `docs/media-audit.md` for why that
text was removed.

---

## 1. Core Constraints

| Constraint | Status |
| :--- | :--- |
| Every card delivers a visual or video payload | **Guaranteed at ingest** — `resolveMediaForCard` ends in an image fallback (Tier 4). Client note: fact cards may render text-only (text-dominant pacing cards, media dedupe — see §4.2); the resolved payload is retained in data and may still appear as a background wash. |
| No AI/LLM text generation | Wikipedia text is extracted unmodified from section HTML (`extractText`). Known deviation: seed cards in `src/data/seedTopics.ts` carry hand-written text. |
| Direct `.mp4`/`.webm` prioritized over iframe embeds | **True** — YouTube is only reached when no direct-file tier produced a result, and only when an API key is configured. |
| Permissive licensing (PD, CC0, CC BY, CC BY-SA) | **Verified at ingest** — MediaWiki `extmetadata` is parsed and filtered against permissive license regex; non-permissive items are rejected. |

**Out of scope by design:** per-chunk media ratios, cadence rules, and per-topic
video guarantees. The old PRD specified all three; none are implemented, and this
document no longer presents them as requirements.

---

## 2. Media Mix: Observed, Not Enforced

* At harvest, `contentPool.ts` marks **15% of new cards** as text-dominant pacing
  cards (`isPacingCard = Math.random() < 0.15`). Pacing cards skip video search
  (Tier 2 is bypassed in `mediaResolver.ts`); a still image is still resolved.
  On the client, fact cards with `mediaType: 'text_dominant'` render as text-only
  (the resolved image may still appear as a background wash).
* The feed engine enforces **no per-chunk ratio and no cadence rules** — no
  back-to-back limits, no max-consecutive-video, no slot 1–2 restrictions.
* The resulting mix **emerges** from pool composition and which tier each card
  happens to resolve to.
* Seed cards carry no `mediaTier` and render as Tier 4 (image) until they are
  superseded by harvested cards.

---

## 3. Content Pool & Refresh Cycle

* The pool holds **80–120 cards** (`POOL_SIZE_MIN = 80`, `POOL_SIZE_MAX = 120`)
  and is persisted to `data/contentPool.json`.
* Each card's media fields (`mediaType`, `mediaTier`, `videoUrl`, `image`,
  `videoThumbnail`, `attribution`, `addedAt`) are resolved **once, at ingest**, by
  `resolveMediaForCard` and persisted with the card.
* `refreshContentPool()` evicts the oldest cards down to 80 (`evictOldest(80)`)
  before harvesting up to 24 new cards (capped by `POOL_SIZE_MAX = 120`). Post-harvest
  trimming removes oldest cards if the pool exceeds the max.
* New cards are deduped by `sectionHash`. Category selection rotates
  round-robin through **17 Wikipedia categories** grouped in four narrative
  groups (`NARRATIVE_GROUPS`: Historical Mysteries, Scientific Phenomena,
  Biographical Intrigue, Cultural Lore).
* **24-Hour Scheduled Rotation**: `server.ts` runs a background interval
  (`POOL_REFRESH_INTERVAL_HOURS = 24`, default 24h) that periodically invokes
  `refreshContentPool()` with evict-oldest rotation to ensure day-to-day variety.

Refresh trigger points (all in `server.ts`):

1. Pool initialization if card count < 40.
2. Scheduled 24-hour background rotation timer in `server.ts`.
3. `POST /api/feed/refresh` (manual trigger).

---

## 4. Media Resolution Pipeline

Resolution order in `mediaResolver.ts → resolveMediaForCard`:

| Tier | Source | Gating / Filters | Output |
| :--- | :--- | :--- | :--- |
| **1** | `VERIFIED_TOPIC_VIDEOS` (authentic topic matches) | Keyword match on section header or article title; verified public domain/CC clips only | Direct `.webm`/`.mp4` + static thumbnail |
| **2** | Wikimedia Commons video search (`generator=search`, `srnamespace=6`) | Verified permissive license via `extmetadata` (`public domain\|cc0\|cc by(-sa)?`); stopword exclusion | Direct `.webm`/`.mp4` + author/license attribution |
| **3** | NASA Images API (`q` search) | Gated to distinctive space keywords; stopword rejection of generic terms | Direct `.mp4` (NASA thumbnail) |
| **3b** | YouTube Data API v3 search (`creativeCommon`, `videoEmbeddable=true`) | **Key-gated:** requires `YOUTUBE_API_KEY`; checked via batch `videos?part=contentDetails` to enforce max duration <= 10 min (600s) | iframe embed URL |
| **4a** | Smithsonian Open Access API (`api.si.edu/openaccess/api/v1.0/search`) | **Key-gated:** requires `SMITHSONIAN_API_KEY`; queries CC0 photography and museum collection artifacts | `<img>` + Smithsonian CC0 attribution |
| **4b** | Wikimedia Commons image fallback | Verified permissive license via `extmetadata`; formatted artist + license | `<img>` + verified attribution |

* Every attempt runs under a **3.5–4.0 second timeout** (`fetch` with AbortController); failures cascade to the next tier.
* YouTube and Smithsonian tiers are **never reached** without configured API keys. Candidates exceeding 10 minutes (600s) are dropped with a warning log and fall back to Tier 4 image.
* Attribution is dynamically parsed from MediaWiki `extmetadata`: artist and license name are extracted (e.g. `Jane Doe, CC BY-SA 4.0, via Wikimedia Commons` or `NASA SVS, Public Domain`).

### 4.1 Verified Topic Video Table (shipped data)

| Topic | Video | Attribution | Status |
| :--- | :--- | :--- | :--- |
| Moon | `Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm` | NASA SVS, Public Domain | Retained (verified match) |
| Antikythera Mechanism | *None* | *Falls back to Tier 4 archival museum scan* | Discarded off-topic clock |
| Tunguska Event | *None* | *Falls back to Tier 4 expedition archive* | Discarded off-topic aurora |
| Voynich Manuscript | *None* | *Falls back to Tier 4 Beinecke Library scan* | Discarded off-topic CD-ROM |

All retained entries strictly verify that the footage depicts the actual topic. Off-topic entries fall back to Tiers 2–4.

### 4.2 Client Playback

| `mediaTier` | Rendering (`SmartScrollMediaViewer.tsx`) |
| :--- | :--- |
| 1, 2, 3 (direct file) | `<video>` — `autoplay muted loop playsInline` with native player controls (`controls`; state synced via `onPlay`/`onPause`/`onVolumeChange`) |
| 3b (YouTube) | iframe embed with `enablejsapi=1`; cross-origin `postMessage` listener captures `onError` (codes 100, 101, 150) |
| 4 (image) / fallback | `<img>` with shimmer loading and verified attribution |
| Fact card (`StatementTwistCard.tsx`) | Mix of text-only / video / image: `text_dominant` pacing cards and cards whose media duplicates the topic card or an earlier fact card (media-key dedupe in `TopicRow`) render text-only (no media box); otherwise the shared viewer renders the card's own video (native controls) or image above the statement text. The background wash always uses the card's own `mediaUrl`, even when the media box is suppressed. |

**Takedown & Embed Error Shield**: If a YouTube embed triggers an error (code 100 for deleted/private, 101/150 for disabled embedding), the video ID is immediately recorded in a session-level blacklist `Set` (`brokenYouTubeEmbeds`) and the viewer swaps instantly to the card's thumbnail image or gradient fallback.

### 4.3 Pre-Narrated Sources (bypass the cascade)

`server/preNarrated.ts` (docs/more-media.md, plan: docs/pre-narrated-sources-plan.md)
ingests three editorially-narrated open feeds — **NASA APOD**, **Library of Congress
"Free to Use"**, and the **Wikipedia main page "Did you know"** section — directly
into the pool as standard cards. These cards **never enter the tiered cascade**:
their media *is* the source's own asset (Tier 4 image, source attribution), and
their facts are text-dominant (single-image sources must not repeat the hook media).

| Source | Endpoint | Gating | Notes |
| :--- | :--- | :--- | :--- |
| NASA APOD | `api.nasa.gov/planetary/apod?count=10` | `NASA_API_KEY` (falls back to `DEMO_KEY`, which serves only placeholder entries — the source logs and yields 0 cards until a real key is set) | Images only; 800×600 on API-reported dimensions; hook capped at 15 words |
| DPLA | `api.dp.la/v2/items?q=*&rows=15` | **Key-gated** (`DPLA_API_KEY`) — skipped entirely when unset | First image `related`/`objects` entry (IIIF) |
| LoC Free to Use | `loc.gov/free-to-use/{category}/?fo=json` | none | 3 verified categories; masonry `title` + `alt` + static image; one retry on truncated JSON bodies |
| Wikipedia DYK | main page `#mp-dyk` section + REST summary per entry | none | The PRD's `featuredfeed` Atom endpoint is not served by the public Action API; the main-page section is the same curated content. Hook = verbatim "Did you know" statement; body = 2–3 summary sentences |

All four run the shared `buildPreNarratedCard` normalizer (same `sanitizeText` /
sentence / pronoun / fingerprint rules as the Wikipedia harvest) and carry
`metadata.sourceOrigin = 'pre_narrated'`. In `refreshContentPool` they top the
refresh up to 24 new cards; a separate 6 h timer (`refreshPreNarrated`,
`PRE_NARRATED_REFRESH_HOURS`) rotates them on the PRD cadence. Dead-media
re-resolution re-fetches APOD (by date) and DPLA (by uuid) from the source;
LoC/DYK items degrade to a text-dominant pacing card.

---

## 5. Feed Generation (Media-Relevant Facts)

* **Metrics** (`metricsStore.ts`): every card tracks `impressions` and `swipes`.
  * Engagement Score = `(swipes + 1) / (impressions + 2)` (Laplace smoothing)
  * Final Rank Score = `Engagement Score / (daysSinceAdded + 1)^1.2` (time fatigue)
* **Slotting** (`feedEngine.generateFeed`):
  * Slot 1 — random from the **top 5%** of the trending (ranked) pool; expected
    to be a video/image card.
  * Slot 4 — random from the **10–20%** band of the trending pool.
  * Slots 3 and 5 — **control infusions**: random from the unranked pool, not
    from trending cards.
  * Slots 6+ — remainder of the pool.
* **Deduplication:** the client sends `seenIds`; the server drops matches, plus
  a `sectionHash` blocklist for cross-request dedup.
* Slotting does **not** consider media tier, media type, or any ratio.

---

## 6. Deviations & Gaps Status

1. **Verified-topic relevance:** **CLOSED** — Off-topic video assignments purged. Only verified topic matches (e.g. Moon phases) are retained; others fall back to verified archival images.
2. **Unverified licenses:** **CLOSED** — MediaWiki `extmetadata` is queried and checked against `PERMISSIVE_LICENSE = /public domain|cc0|cc by(-sa)?/i`.
3. **Blanket Commons attribution:** **CLOSED** — Per-file `extmetadata` extracts specific `Artist` and `LicenseShortName` values, formatting authentic attribution strings.
4. **YouTube duration cap:** **CLOSED** — Batch queries `videos?part=contentDetails` and parses ISO-8601 durations; videos exceeding 10 minutes (600 seconds) are dropped.
5. **Seed cards:** Retained as baseline offline content; rendered with high-res archival museum imagery.
6. **No audio tier:** `.ogg` audio remains deferred / out of scope.
7. **YouTube error handling:** **CLOSED** — Client `postMessage` listener intercepts error codes 100, 101, and 150, adds the video to `brokenYouTubeEmbeds`, and falls back to thumbnail image.
8. **Pool rotation:** **CLOSED** — 24-hour background interval in `server.ts` with `evictOldest(80)` ensures continuous rolling freshness without exceeding `POOL_SIZE_MAX = 120`.
