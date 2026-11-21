# Media Fetching: Where, How, and Why

This document is the single source of truth for how Riffle cards obtain their
media (videos, images, or text-dominant pacing), how that media is delivered to
the browser, and the failure/reporting loops that keep the feed clean.

Companion docs: `docs/media.md` (tiered pipeline overview), `docs/media-reporting.md`
(report UX), `docs/mixed-media.md` (media cadence), `docs/media-audit.md`.

---

## 1. The Big Picture

Media is resolved **server-side, once at ingest**, and persisted with the card
in `data/contentPool.json`. The client never talks to Wikimedia/NASA/YouTube
directly for resolution — it only (a) receives resolved payloads from the
server and (b) streams the actual bytes through same-origin proxy routes.

```
                        ┌─────────────────────────────────────────────┐
 Wikipedia category     │  server/mediaResolver.ts                    │
 harvest + seed topics ─►  resolveMediaForCard() cascade              │
 (server/contentPool.ts)│  1. verified topic videos                   │
                        │  2. Wikimedia Commons video (Tier 1)        │
                        │  3. NASA video, space-gated (Tier 2)        │
                        │  4. YouTube Creative Commons (Tier 3)       │
                        │  5. Smithsonian Open Access (Tier 4, img)   │
                        │  6. Wikipedia / Commons image (Tier 4)      │
                        └─────────────────────────────────────────────┘
                                       │ persisted on card
                                       ▼
                        ┌─────────────────────────────────────────────┐
 Browser               │  Express routes (server.ts)                  │
 RiffleMediaViewer ◄───│  /api/proxy-image  /api/proxy-video          │
   getProxiedImageUrl  │  /api/media/resolve  /api/media/failure      │
                       │  /api/report  /api/reported-media            │
                       └─────────────────────────────────────────────┘
                                       │ on failure / user report
                                       ▼
                        ┌─────────────────────────────────────────────┐
                        │  mediaFailureLog + reportedMediaStore       │
                        │  → reresolveFailedMedia() swaps in a live   │
                        │    replacement; reported media is stripped   │
                        │    globally (disk + Firestore)              │
                        └─────────────────────────────────────────────┘
```

Media slots exist at two levels:

- **Card (hook) media** — `imageUrl`, `videoUrl`, `videoThumbnailUrl`,
  `youtubeVideoId`, `mediaType`, `mediaTier`, `mediaSource`, `leadAttribution`.
- **Per-fact media** — each `RiffleFact` carries `mediaUrl`, `mediaType`,
  `mediaAttribution`, `mediaCaption`, etc.

`RiffleMediaType = 'video' | 'image' | 'text_dominant'` and
`RiffleMediaTier = 1 | 2 | 3 | 4` are defined in `server/types.ts`.

---

## 2. Where Media Comes From (the sources)

| Tier | Source | What | License policy |
| :--- | :--- | :--- | :--- |
| 1 | Wikimedia Commons (`commons.wikimedia.org/w/api.php`, `generator=search`, `filetype:video`, namespace 6) | Direct `.webm`/`.mp4`/`.ogv`/`.ogg` streams | `extmetadata.LicenseShortName` must match `/public domain\|cc0\|cc by(-sa)?/i`; non-permissive rejected |
| 2 | NASA Image & Video Library (`images-api.nasa.gov`) | Direct `.mp4` (prefers `~medium.mp4`, then `~orig.mp4`) | NASA / public domain; attribution from `secondary_creator` |
| 3 | YouTube Data API v3 | `videoLicense=creativeCommon&videoEmbeddable=true` embeds, ≤ 10 min | CC-licensed only; commercial/promo content blocked |
| 4 | Smithsonian Open Access (`api.si.edu/openaccess`) | Museum photography / archival artifacts | CC0 |
| 4 | Wikipedia lead image / Wikimedia Commons image search | Still images (final fallback) | Commons: permissive-licensed only; Wikipedia lead: unverified, attributed exactly as "Via Wikipedia" |

All upstream fetches send a descriptive `User-Agent`
(`Riffle/1.0 (Educational Public Domain Archive Viewer; …)`) and carry a 3.5–4 s
abort timeout.

---

## 3. How It's Fetched: `resolveMediaForCard()`

**File:** `server/mediaResolver.ts` — entry point `resolveMediaForCard(title, category, isTextDominant, fallbackImageUrl?, topicContext?)`.

### 3.1 Cascade order and gating

1. **Text-dominant pacing card** (`isTextDominant === true`) — short-circuits
   immediately: returns the topic's own Wikipedia lead image as a background
   wash (or nothing if it's known-dead). No search is spent.
2. **In-memory cache** — key = `title␁category␁fallbackImageUrl`, TTL 30 min
   (`RESOLVED_MEDIA_CACHE_TTL_MS`, capped at 500 entries). Cache hits are
   re-validated against the dead/reported sets before use.
3. **Verified topic videos** (`VERIFIED_TOPIC_VIDEOS`) — hand-curated,
   strictly on-topic direct streams (e.g. Antikythera mechanism, NASA Moon
   phases 4K). Matched by keyword substring against the lowercased title;
   skipped if the asset is dead/reported. (The Babbage engine entry was
   removed when Commons deleted the file — the cascade deliberately falls
   through to live search instead of serving a dead URL.)
4. **Wikimedia Commons video (Tier 1) + NASA video (Tier 2) in parallel**
   (`Promise.all`). NASA only runs when the topic is space-gated:
   `/(astronomy|astrophysics|cosmic|telescope|supernova|nebula|galaxy|apollo|lunar|mars|jupiter|saturn|asteroid|comet|solar)/i`
   against `category + title`.
   - **Wikimedia relevance gate:** at least one title token (length > 2) must
     appear in the candidate filename.
   - **NASA relevance gate:** distinctive tokens (length > 3, minus a stopword
     list of generic words like "earth", "space", "orbit") must appear in the
     item title; the collection href is then fetched to find the `.mp4`.
5. **YouTube Creative Commons (Tier 3)** — see §3.2.
6. **Smithsonian Open Access (Tier 4)** — requires `SMITHSONIAN_API_KEY`;
   searches `q=<title> AND online_media_type:Images`, takes the first row with
   an image whose title matches a search token.
7. **Strict image fallback (Tier 4)** — the passed `fallbackImageUrl`
   (Wikipedia lead image, "Via Wikipedia"), else a permissive-licensed
   Wikimedia Commons image search (`gsrnamespace=6`, limit 3).

Every returned URL is checked against `isMediaDeadOrReported()` (failure log +
reported-media store, across all canonical keys — §5.3) before being accepted,
and the result is cached.

### 3.2 Quality thresholds

- **Resolution floor:** assets whose *original* dimensions are below
  800×600 are rejected (`meetsQualityThreshold`; tunable via `MIN_MEDIA_WIDTH`
  / `MIN_MEDIA_HEIGHT`). Unknown dimensions pass through — the client error
  shield is the final legibility backstop.
- **YouTube duration gate:** 60 s ≤ duration ≤ 600 s
  (`YOUTUBE_MAX_DURATION_SEC = 600`, per user spec).

### 3.3 YouTube candidate scoring

`searchYouTubeCreativeCommons(title, topicContext?)` searches up to
`YOUTUBE_MAX_RESULTS` (default 20) CC videos, fetches `videos` details for all
returned ids, then scores **every** candidate and returns the single best —
not the first under 10 min. Per-candidate gates:

1. **Blocked ids** (`YOUTUBE_BLOCKED_IDS`) and dead/reported `yt:<id>` → drop.
2. **Duration gate** (above).
3. **Commercial gate** — regex blocklist of promo/discount/sponsorship/pricing
   phrases (built-in + `YOUTUBE_COMMERCIAL_BLOCKLIST`); any match drops the
   video so the feed never serves a product ad for an educational topic.
4. **Relevance gate 1 — name coverage:** fraction of the topic's name tokens
   present in the video title+description ≥ `YOUTUBE_MIN_RELEVANCE` (0.5).
5. **Relevance gate 2 — topical precision** (only when an article extract is
   available and the video has ≥ `YOUTUBE_MIN_JUDGE_WORDS` words): fraction of
   the video's own vocabulary found in the topic's article extract ≥
   `YOUTUBE_MIN_TOPICAL` (0.15). This is the veto for same-name-different-thing
   videos whose titles match perfectly.

Score = `0.6·relevance + 0.3·quality + 0.1·rankBonus` (weights env-tunable).
Quality = `0.7·(log10(views+1)/8) + 0.3·(likeRatio/0.05)`. Rank bonus rewards
YouTube's own ordering. Candidates failing the strict topical gate get their
relevance capped at topical precision. Selection: prefer strict-passers; if
none, degrade to name-only passers; prefer candidates above the
`YOUTUBE_MIN_VIEWS` (10,000) floor, else use the best available (niche topics
keep their best video rather than losing media entirely).

### 3.4 YouTube quota & rate-limit protection

The cascade fans out in parallel, so YouTube access is hard-protected:

- **Serialized queue** — all YouTube API calls run through a promise queue
  (~1 QPS).
- **429 handling** — one retry after 1.5 s, then a 60 s global cooldown;
  calls during cooldown return null (cascade degrades to images).
- **403 `quotaExceeded`** — blocks YouTube until next UTC midnight.
- **Invalid API key (400)** — blocks for 24 h.
- **Daily search budget** — every `search.list` (100 units of the 10,000/day
  project quota) counts against a persisted daily budget
  (`data/youtubeQuota.json`, default 80/day, `YOUTUBE_DAILY_SEARCH_BUDGET`).
  When spent, YouTube is skipped for the rest of the UTC day — the cascade
  degrades to images. This is the multi-user guarantee: 100 people resolving
  different topics cannot burn the whole project quota.
- **Result memoization** — per-title cache: 12 h TTL for hits, 2 h for misses
  (capped 500 entries), re-validated against dead/reported keys on read.
- **Key** — `YOUTUBE_API_KEY` / `VITE_YOUTUBE_API_KEY`; if absent/placeholder,
  Tier 3 is skipped silently.

### 3.5 Where resolution is invoked

| Caller | When |
| :--- | :--- |
| `contentPool.buildSeedCards()` | Every seed topic at pool build; a random 15% of seed topics are pacing cards (`Math.random() < 0.15` — never a fixed topic) |
| `contentPool` discovery harvest | Every newly harvested Wikipedia topic, with the article summary as `topicContext` |
| `POST /api/media/resolve` (`server.ts`) | Client-side discovery fallback (infinite scroll) and replacement fetches; keeps the YouTube key server-side |
| `contentPool.reresolveFailedMedia()` | Failure/report loop, §5.4 |
| `contentPool.upgradeWeakMedia()` | Pool pass: re-resolve a weak hook on the archive tier, on a backoff clock |
| `contentPool.backfillFactMedia()` | Pool pass: per-fact media for cards whose gallery came up short |
| `mediaGaps.runMediaGapPass()` | **The gap engine** — demand from served decks + an archive sweep, every `MEDIA_GAP_INTERVAL_MIN` |
| `mediaGaps.applyChapterMediaEnrichment()` | One ranked fan-out per chapter batch in `GET /api/topics/:id/chapters`, persisted to `topic_chapters` |

*Which* slots get asked for, in what order, and where the result is written is a
separate concern: **[`docs/media-gap-engine.md`](media-gap-engine.md)**. That
document covers the queue, the priorities, the cooldowns, the flags and the
coverage gauge; this one stops at "given a topic and a context, what asset comes
back?". Two rules are shared by every caller and are worth restating here:

- **Never fabricate.** If no candidate clears the gates, the slot stays
  text-dominant. A missing asset is a correct answer; a wrong one is not.
- **Nothing user-visible awaits the cascade** except the one-chapter path, which
  is capped and cached — media that arrives late (or on the next visit) is fine,
  media that blocks the feed is not.

---

## 4. Per-Fact Media (Wikipedia page gallery)

**File:** `server/contentPool.ts` — `fetchPageGallery()` + `assignFactMedia()`.

- `fetchPageGallery(pageTitle, excludeLeadUrl, limit=10)` pulls the page's
  images (`prop=images`), filters out UI icons/logos/flags
  (`GALLERY_FILENAME_BLOCKLIST`), then batch-queries `imageinfo` and keeps
  only `image/*` files with a permissive license, ≥ 800×600 original, not
  reported, and not the page's lead image (that belongs to the hook card).
  Each entry carries attribution (artist · license · via Wikimedia Commons) and
  a caption from `ImageDescription` or the filename.
- `assignFactMedia(facts, gallery)` pairs facts with **distinct** images:
  each fact is scored against every unused image by token overlap between the
  fact text and the image's filename+caption; a match needs ≥ 2 overlapping
  tokens, otherwise positional pairing (fact i → first unused image at/after
  index i) applies. Facts with no image become `text_dominant`.

---

## 5. Delivery, Failure, and Reporting

### 5.1 Same-origin proxying (client)

`src/utils/imageProxy.ts` — `getProxiedImageUrl()` rewrites any external
`http(s)://` URL to `/api/proxy-image?url=<encoded>` (local paths and `data:`
URIs pass through). This eliminates iframe sandbox restrictions, CORS errors,
and referrer stripping. `RiffleMediaViewer` (`src/components/media/RiffleMediaViewer.tsx`)
renders:

- **Video mode** — direct `.mp4`/`.webm` via `/api/proxy-video` (supports HTTP
  Range/206 for scrubbing), or a YouTube iframe for Tier 3.
- **Image mode** — poster/`mediaUrl` via `/api/proxy-image`.

**Proxy behavior (`server.ts`):**

- `/api/proxy-image` — fetches upstream with Wikimedia-friendly headers and
  3 retries (Wikimedia 429-throttles by IP; retries keep transient throttles
  from surfacing as hard failures), a 15 s body-read cap, and
  `Cache-Control: public, max-age=604800, immutable`. Upstream **404/410**
  (definitive: file gone) is recorded in the failure log; 429/5xx are not.
- `/api/proxy-video` — forwards the client `Range` header; streams the body.

**Client error shield:** the viewer preloads the poster (the only failure
signal in video mode, since no `<img>` mounts) — if both the proxied and the
direct URL fail, it POSTs `/api/media/failure` and renders a category gradient
with an explicit "media unavailable" state (never a silent black frame). A
Retry button cache-busts with `?retry=<n>`. Broken YouTube embeds are
blacklisted for the session (`brokenYouTubeEmbeds`).

### 5.2 Failure log (known-dead URLs)

**File:** `server/mediaFailureLog.ts` — `data/mediaFailures.json`.

- Records only **definitive** failures (upstream 404/410 from the proxy, or
  client-reported). Transient failures (timeouts, 429) must not be recorded.
- Entries: `{ count, firstAt, lastAt, sources: ['proxy' | 'client'] }`,
  pruned after a 14-day TTL, debounced persistence.
- The resolver consults `getFailedUrls()` at every decision point, so a
  known-dead URL is never re-issued.

### 5.3 Reported media (user blocklist)

Two stores, one canonical-identity model:

- **Server:** `server/reportedMediaStore.ts` — `data/reportedMedia.json`
  (authoritative, loaded synchronously at import) + best-effort mirror to
  Firestore `reported_media` (bidirectional sync at init; disabled under
  `NODE_TEST_CONTEXT` / `DISABLE_REMOTE_FIRESTORE_SYNC=1`).
- **Client:** `src/services/mediaSuppression.ts` — localStorage
  (`riffle_suppressed_media`, max 2000) + in-memory sets, hydrated from
  `/api/reported-media` and Firestore (`initGlobalMediaSuppression()` in
  `App.tsx`, with a real-time listener so reports propagate across active
  sessions immediately). Suppressed cards are stripped to `text_dominant` by
  `stripSuppressedMedia()` in `topicDeck.ts` / `freshFeedCache.ts`; the server
  strips reported media from the pool in `feedEngine` and pool refreshes.

**Canonical identity (`src/utils/mediaIdentity.ts`)** — reporting *any*
representation of an asset suppresses *all* of them. `extractMediaKeys(url)`
expands to: the raw URL, the unwrapped proxy URL (`/api/proxy-image?` /
`/api/proxy-video?`), the URL minus tracking params (`utm_*`, `retry`),
`yt:<videoId>` (from `i.ytimg.com`, `youtube.com`, `youtu.be`, embeds), and
`commons-file:<filename>` (Wikimedia thumbnail → original file).
`mediaReportDocId()` derives a deterministic Firestore-safe doc id
(`rm_` + SHA-256 prefix).

### 5.4 The self-healing loop

1. **User taps Report** (info sheet in `RiffleMediaViewer`) →
   `reportMediaToServer()` fires **after** local suppression already ran:
   `POST /api/report` (never blocks on the request) + Firestore write.
2. **Server** (`/api/report`): logs to `logs/reported_media.log`, records all
   keys in the reported store (disk sync + Firestore async), records asset
   URLs/`yt:` ids in the failure log, strips the reported asset from the live
   pool (`stripReportedMediaFromPool()`), and triggers
   `reresolveFailedMedia(targets)`.
3. **Re-resolution** (`contentPool.reresolveFailedMedia`): walks priority
   targets first (fresh reports never starve), then the whole pool, with a
   per-pass budget (`MEDIA_REPLACE_BUDGET`). Each dead slot re-runs
   `resolveMediaForCard` (no fallback image — it wants a *new* asset); a
   replacement is applied only if it is real media and not the same dead/reported
   asset. Pre-narrated cards refetch their archive image instead. Slots that
   can't be replaced are cleared to `text_dominant` (the topic is never
   dropped). Replaced failure URLs are cleared from the failure log and the
   pool is persisted.
4. **Client replacement:** after reporting, the viewer calls
   `fetchReplacementMedia()` (`POST /api/media/resolve`) and applies the result
   only if `isReplacementUsable()` — it must carry real media and none of its
   keys may match the reported asset or the suppression list.

### 5.5 API endpoint summary

| Route | Direction | Purpose |
| :--- | :--- | :--- |
| `GET /api/proxy-image?url=` | client → upstream | Stream images same-origin; logs 404/410 |
| `GET /api/proxy-video?url=` | client → upstream | Stream video with Range support |
| `POST /api/media/resolve` | client → server | Run the full cascade for `{ title, category?, fallbackImageUrl?, context? }` |
| `POST /api/media/failure` | client → server | Record a definitively dead URL; triggers re-resolution |
| `GET /api/reported-media` | client → server | All reported media keys (`no-store`) |
| `POST /api/report` | client → server | Global report: blocklist + strip + replace |

---

## 6. Caches at a Glance

| Cache | Where | TTL / size |
| :--- | :--- | :--- |
| `resolvedMediaCache` | server (mediaResolver) | 30 min, 500 entries, per title+category+fallback |
| `ytResultCache` | server (mediaResolver) | 12 h hits / 2 h misses, 500 entries, per title+context |
| YouTube daily budget | `data/youtubeQuota.json` | resets at UTC midnight, default 80 searches/day |
| `data/mediaFailures.json` | server | 14-day entry TTL |
| `data/reportedMedia.json` + Firestore | server | permanent |
| `riffle_suppressed_media` | client localStorage | permanent, max 2000 keys |
| Image proxy responses | browser | `max-age=604800, immutable` |

## 7. Environment Knobs

| Var | Default | Effect |
| :--- | :--- | :--- |
| `MIN_MEDIA_WIDTH` / `MIN_MEDIA_HEIGHT` | 800 / 600 | Resolution floor for images & video |
| `YOUTUBE_API_KEY` / `VITE_YOUTUBE_API_KEY` | — | Required for Tier 3 |
| `YOUTUBE_MAX_RESULTS` | 20 | Search result window (1–50) |
| `YOUTUBE_MIN_DURATION_S` / `YOUTUBE_MAX_DURATION_S` | 60 / 600 | Duration window |
| `YOUTUBE_MIN_RELEVANCE` | 0.5 | Name-coverage floor |
| `YOUTUBE_MIN_TOPICAL` | 0.15 | Topical-precision floor |
| `YOUTUBE_MIN_JUDGE_WORDS` | 20 | Min video words before topical gate applies |
| `YOUTUBE_MIN_VIEWS` | 10000 | Quality floor (degrades gracefully) |
| `YOUTUBE_RELEVANCE_WEIGHT` / `QUALITY_WEIGHT` / `RANK_WEIGHT` | 0.6 / 0.3 / 0.1 | Score blend |
| `YOUTUBE_DAILY_SEARCH_BUDGET` | 80 | Hard daily search cap (0–100) |
| `YOUTUBE_BLOCKED_IDS` | — | Comma-separated permanently blocked video ids |
| `YOUTUBE_BLOCK_COMMERCIAL` | true | Toggle the promo-regex gate |
| `YOUTUBE_COMMERCIAL_BLOCKLIST` | — | Extra comma-separated phrases |
| `SMITHSONIAN_API_KEY` / `VITE_SMITHSONIAN_API_KEY` | — | Required for Smithsonian Tier 4 |
| `DISABLE_REMOTE_FIRESTORE_SYNC` | — | `1` disables server↔Firestore report sync |

## 8. File Map

| File | Role |
| :--- | :--- |
| `server/mediaResolver.ts` | The cascade: all sources, gates, scoring, caches, quota protection |
| `server/mediaGaps.ts` | The queue: gap model, demand signals, archive sweep, pass budget, cooldowns, persistence, coverage gauge (**docs/media-gap-engine.md**) |
| `server/mediaConfig.ts` | Every knob and flag below, plus the scoring weights and the AB variants |
| `server/archiveStore.ts` | `setSlideMedia` / `setChapterMedia` — the write path maintenance passes use |
| `server/contentPool.ts` | Ingest-time resolution calls, `fetchPageGallery`/`assignFactMedia`, `reresolveFailedMedia` |
| `server/mediaFailureLog.ts` | Persistent known-dead URL log |
| `server/reportedMediaStore.ts` | Global reported-media blocklist (disk + Firestore) |
| `server/mediaReportLog.ts` | `logs/reported_media.log` audit trail |
| `server.ts` | Proxy, report, failure, resolve, reported-media routes |
| `server/feedEngine.ts` | Strips reported media before serving feeds |
| `src/utils/mediaIdentity.ts` | Canonical media keys (shared browser + Node) |
| `src/utils/imageProxy.ts` | External URL → same-origin proxy rewrite |
| `src/utils/mediaCadence.ts` | Positional every-4th-card text-dominant pacing |
| `src/services/mediaSuppression.ts` | Client suppression store, reporting, replacement checks |
| `src/services/wikipediaService.ts` | Client discovery: calls `/api/media/resolve` (5 s timeout), applies in place |
| `src/services/feedService.ts` | Applies media cadence to fact cards |
| `src/components/media/RiffleMediaViewer.tsx` | Playback, error shield, retry, report UX |
