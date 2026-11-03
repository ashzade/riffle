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
| Every card delivers a visual or video payload | **Guaranteed** — `resolveMediaForCard` ends in an image fallback (Tier 4). |
| No AI/LLM text generation | Wikipedia text is extracted unmodified from section HTML (`extractText`). Known deviation: seed cards in `src/data/seedTopics.ts` carry hand-written text. |
| Direct `.mp4`/`.webm` prioritized over iframe embeds | **True** — YouTube is only reached when no direct-file tier produced a result, and only when an API key is configured. |
| Permissive licensing (PD, CC0, CC BY, CC BY-SA) | **Assumed, not verified** — see §6 gaps. |

**Out of scope by design:** per-chunk media ratios, cadence rules, and per-topic
video guarantees. The old PRD specified all three; none are implemented, and this
document no longer presents them as requirements.

---

## 2. Media Mix: Observed, Not Enforced

* At harvest, `contentPool.ts` marks **15% of new cards** as text-dominant pacing
  cards (`isPacingCard = Math.random() < 0.15`). Pacing cards skip video search
  (Tier 2 is bypassed in `mediaResolver.ts`); a still image is still resolved.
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
  `videoThumbnail`, `attribution`) are resolved **once, at ingest**, by
  `resolveMediaForCard` and persisted with the card.
* `refreshContentPool()` adds **up to 24 new cards**, capped by headroom to
  `POOL_SIZE_MAX`, then trims oldest cards if the pool exceeds the max.
* New cards are deduped by `sectionHash`. Category selection rotates
  round-robin through **16 Wikipedia categories** grouped in four narrative
  groups (`NARRATIVE_GROUPS`: mythology/history, mystery/curse, science/discovery,
  engineering/technology).

Refresh trigger points (all in `server.ts`):

1. Any `/api/feed` request while the pool is below `POOL_SIZE_MIN` — in practice
   only reachable if the initial build produced fewer than 80 cards.
2. `POST /api/feed/refresh` (manual).

> **Important:** once the pool reaches `POOL_SIZE_MAX = 120`,
> `refreshContentPool()` is a **no-op** (headroom = 0) and there is no removal
> path for cards. The pool is therefore a **one-time build**; day-to-day
> variety comes from `seenIds`/`sectionHash` deduplication and slot
> randomization, not from pool rotation. True 24-hour rotation requires a code
> change — tracked as gap §6.8.

---

## 4. Media Resolution Pipeline

Resolution order in `mediaResolver.ts → resolveMediaForCard`:

| Tier | Source | Gating / Filters | Output |
| :--- | :--- | :--- | :--- |
| **1** | `VERIFIED_TOPIC_VIDEOS` (hardcoded, 4 entries) | Substring match on section header or article title | Direct `.webm`/`.mp4` + static thumbnail |
| **2** | Wikimedia Commons video search (`generator=search`, `srnamespace=6`, 4 results) | Stopword exclusion list (war, disaster, explosion, military, …) | Direct `.webm`/`.mp4` (240p thumbnail) |
| **3** | NASA Images API (`q` search, 4 results) | **Gated:** space-related category, *or* space keywords in section title/header (space, moon, mars, star, galaxy, astronaut, …) | Direct `.mp4`/`.webm` (NASA thumbnail) |
| **3b** | YouTube Data API v3 search (`videoLicense=creativeCommon`, `videoEmbeddable=true`, `videoDuration=short`) | **Key-gated:** requires `YOUTUBE_API_KEY` (server) or `VITE_YOUTUBE_API_KEY`; first embeddable result | iframe embed URL |
| **4** | Wikimedia Commons image search (3 results) | None — final fallback | `<img>` (240p thumbnail) |

* Every attempt runs under a **10-second timeout** (`fetchWithTimeout`); failures
  cascade to the next tier.
* The YouTube tier is **never reached** without a configured API key.
* Attribution is stored per card: Commons → `Wikimedia Commons (CC BY-SA)` ·
  NASA → `NASA` · YouTube → `YouTube (CC)` · verified → per-entry string.

### 4.1 Verified Topic Video Table (shipped data)

| Topic | Video | Attribution (as coded) |
| :--- | :--- | :--- |
| Antikythera Mechanism | `Coventry_lady_Godiva_clock.webm` | Public Domain — Wikimedia Commons |
| Tunguska Event | `Aurora Steve (NASA DSCOVR)` | NASA / DSCOVR |
| Voynich Manuscript | `BNE_MioCid_CDrom-review.webm` | Public Domain — Wikimedia Commons |
| Moon | `Moon_Phases_2019.webm` | Public Domain — Wikimedia Commons |

These four entries **bypass** the Commons stopword filter and the NASA
space-gating by design. Note that three of the four assignments are
topically weak — tracked in §6.1.

### 4.2 Client Playback

| `mediaTier` | Rendering (`SmartScrollMediaViewer.tsx`) |
| :--- | :--- |
| 1, 2, 3 (direct file) | `<video>` — `autoplay muted loop playsInline`, **no poster** (no pre-roll per spec) |
| 3b (YouTube) | iframe embed |
| 4 (image) / fallback | `<img>` |

The viewer has **no** special handling for YouTube error codes 100/101/150 —
no blacklist, no automatic swap to a fallback image. The takedown-handling
specification from the old document is not implemented.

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

## 6. Known Deviations & Gaps (documented, not hidden)

1. **Verified-topic relevance:** three of the four hardcoded assignments are
   topically off (Antikythera → a Coventry clock mechanism; Tunguska → an
   aurora video; Voynich → a CD-ROM review clip). Fix is an editorial pass, not
   a code change.
2. **Unverified licenses:** license status of the four verified clips is
   unverified; attribution strings are hand-written.
3. **Blanket Commons attribution:** Tier 2/4 cards are attributed
   `Wikimedia Commons (CC BY-SA)` without per-file license lookup.
4. **YouTube practicality:** `videoDuration=short` means "under 4 minutes",
   not a 60-second loop; the tier is inert without an API key.
5. **Seed cards:** all render as Tier 4 images; their text is hand-written
   rather than extracted.
6. **No audio tier:** `.ogg` audio support from the old document was never
   built.
7. **No YouTube error handling:** embeds that fail (100/101/150) stay broken on
   the client.
8. **No pool rotation:** once the pool hits 120 cards, refresh is a no-op and
   there is no removal path — the 24-hour rotation described in the old
   document does not exist. Requires a code change (e.g., evict oldest cards
   to make headroom before harvesting).
