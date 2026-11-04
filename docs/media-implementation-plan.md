# Media Implementation Plan — SmartScroll

**Status: IMPLEMENTED** — all work items shipped in commits `4159778` (media pipeline +
refresh logic) and `949d1ca` (media implementation update), plus the attribution plumbing
fixes. This document has been reconciled with the code; every claim below is traceable to
the files named. `docs/media.md` is the living source of truth for architecture; this plan
records what was actually built.

**Goal:** fix the 8 media defects (audited in `docs/media.md` §6) with minimal, surgical
changes. No redesign of the feed engine, card UI, or pool sizing.

**Verification protocol:** `npm run dev` (Vite on 5173, Express on `PORT` — default 3000,
root `server.ts`), then `curl http://localhost:3000/api/feed?chunk=0&limit=5` and inspect
the `mediaTier`, `mediaUrl`/`videoUrl`, and `attribution` fields.

---

## 0. Scope and Non-Goals

| In scope | Out of scope |
| :--- | :--- |
| `server/mediaResolver.ts` (all 4 tiers + verified table) | `server/feedEngine.ts` slotting logic (media-agnostic) |
| `server/contentPool.ts` `refreshContentPool` + `evictOldest`/`trimPool` | `src/components/cards/*` visual design |
| Root `server.ts` (rotation timer) | Per-chunk media ratios / cadence rules (deliberately not enforced — see `docs/media.md` §2) |
| `src/components/media/SmartScrollMediaViewer.tsx` (error shield) | Audio tier (`.ogg`) — remains deferred |
| `src/components/cards/StatementTwistCard.tsx` mixed-media rendering (W7) | `src/components/cards/*` visual design beyond W7 |
| `docs/media.md` (retire stale §6 gaps) | |
| `.env.example` | |

**Already correct (do not touch):**

* Pool sizing 80–120, `sectionHash` dedup, 17-category round-robin harvest.
* 15% pacing cards (`isTextDominant`) short-circuit to a Tier 4 text-dominant card using
  the Wikipedia `fallbackImageUrl`; no video search is attempted.
* 3.5–4.0 s per-call timeouts on every external fetch (`AbortController` + `fetch` signal;
  no shared helper).
* NASA tier stopword rejection and keyword-relevance check.
* No cadence/ratio enforcement in the feed engine (by design).

---

## W1 — Pool Rotation: Evict-Oldest + 24h Timer (`server/contentPool.ts`, root `server.ts`)

**Fixes:** `docs/media.md` §6.8 (no rolling freshness).

**Change 1 — `contentPool.ts`:**

* `refreshContentPool()`: at the top, if `cardPool.length > POOL_SIZE_MIN` (80), call
  `evictOldest(POOL_SIZE_MIN)` to guarantee headroom for up to 24 new cards. Log:
  `[ContentPool] Evicted ${n} oldest cards from pool. Remaining: ${cardPool.length}`.
* `trimPool()`: replace the `splice(0, overflow)` (newest-first) bug with
  `evictOldest(POOL_SIZE_MAX)` so overflow always removes the **oldest** cards.
* Harvest logic unchanged (adds up to 24, capped by `POOL_SIZE_MAX = 120`).

**Change 2 — root `server.ts`:**

* Add a `setInterval` calling `refreshContentPool()` every `POOL_REFRESH_INTERVAL_HOURS`
  (env, default 24), `.unref()`'d so it never holds the process open.
* Add `POOL_REFRESH_INTERVAL_HOURS` to `.env.example` (default `"24"`).

**Acceptance:**

- [x] After a refresh with a full pool: oldest cards gone, newest retained, size ≤ 120.
- [x] Server log shows the evict line on each scheduled/manual refresh.

**Doc updates:** `docs/media.md` §3 updated (evict-oldest + 24h rotation); §6.8 marked
CLOSED.

---

## W2 — License Verification via `extmetadata` (`server/mediaResolver.ts`)

**Fixes:** `docs/media.md` §6.2 (unverified licenses), §6.3 (blanket attribution).

**Change:** `searchWikimediaVideo()` and `searchWikimediaImage()` (the Tier-1 video and
Tier-4 image searches) now request `iiprop=url|mime|thumburl|extmetadata` (image search:
`url|thumburl|extmetadata`, `gsrlimit=3`). A shared `commonsLicense(page)` helper parses
`extmetadata.LicenseShortName` + `extmetadata.Artist` and tests against
`PERMISSIVE_LICENSE = /public domain|cc0|cc by(-sa)?/i`:

* **Permissive** → accept; attribution = `artist ? \`${artist}, ${license}, via Wikimedia Commons\` : \`${license}, via Wikimedia Commons\``.
* **Non-permissive / missing** → skip that result, continue to the next; if none pass,
  return `null` and cascade to the next tier.

**Acceptance:**

- [x] No harvested card carries `All rights reserved` or a blank attribution.
- [x] Attribution names a real artist or "Public Domain" / "CC0".

**Doc updates:** `docs/media.md` §6.2 + §6.3 marked CLOSED; pipeline table notes
`extmetadata` verification.

---

## W3 — YouTube Duration Cap (`server/mediaResolver.ts`)

**Fixes:** `docs/media.md` §6.4 (up-to-1-hour YouTube videos).

**Change:** in the YouTube tier (`searchYouTubeCreativeCommons`), after the key-gated
search (`videoLicense=creativeCommon&videoEmbeddable=true&maxResults=6`), batch-query
`videos?part=contentDetails&id=<ids>` and parse each ISO-8601 `duration`
(`PT1H2M3S` → seconds via `parseIso8601Duration`). Candidates exceeding
`YOUTUBE_MAX_DURATION_SEC = 600` (**10 minutes — deliberate user-spec deviation from the
original 180 s draft**) are dropped with a warning log; the next candidate is tried.

**Acceptance:**

- [x] With `YOUTUBE_API_KEY` set, no YouTube card on the feed exceeds 10 minutes.
- [x] Without a key, the tier is skipped entirely (unchanged).

**Doc updates:** `docs/media.md` §6.4 marked CLOSED (10-minute cap); pipeline table
updated.

---

## W4 — Client Embed Error Shield (`src/components/media/SmartScrollMediaViewer.tsx`)

**Fixes:** `docs/media.md` §6.7 (no client-side takedown handling).

**Change:** for cards with a `youtubeVideoId`, the viewer:

* Keeps a module-level session blacklist `brokenYouTubeEmbeds: Set<string>` keyed by
  **video ID** (not URL).
* Adds a `window` `message` listener (origin-checked against `https://www.youtube.com`)
  that reacts **only to actual `onError` events** (`payload.event === 'onError'` /
  `payload.info === 'onError'`). Any error code blacklists the ID and swaps to fallback.
  (The earlier draft whitelisted codes 100/101/150; the shipped code is deliberately
  broader — any player error falls back. A prior bug treated *any* `data` of 2 or 5 as an
  error, but those are `onStateChange` state codes — 2 = paused, 5 = cued — and could
  blacklist working embeds; that false positive is fixed.)
* Fallback priority: `videoThumbnailUrl` → `mediaUrl` poster (both through the image
  proxy) → gradient. Direct `<video>` sources also fall back to a `/api/proxy-video`
  proxy URL if the direct fetch fails.

**Acceptance:**

- [x] A deleted/region-blocked YouTube embed swaps to the poster within the same render
  cycle; the ID is not retried this session.
- [x] Pausing/playing a working embed does **not** trigger the fallback.

**Doc updates:** `docs/media.md` §6.7 marked CLOSED; §4.2 documents the shield.

---

## W5 — Verified Topic Video Table: Verify or Purge (`server/mediaResolver.ts`)

**Fixes:** `docs/media.md` §6.1 (off-topic verified videos).

**Process:** for each entry in `VERIFIED_TOPIC_VIDEOS`, open the video URL and confirm
the footage depicts the topic. Keep only verified matches; off-topic entries are deleted
so the topic falls through to Tiers 2–4 (verified archival imagery).

**Shipped table (3 entries):**

| Topic | Verdict | Video | Attribution | Tier |
| :--- | :--- | :--- | :--- | :--- |
| Moon | **Kept** | `Moon_Phases_2019_-_Northern_Hemisphere_-_4K.webm` | NASA SVS, Public Domain | 2 |
| Antikythera Mechanism | **Kept** | `Lego_Antikythera_Mechanism.webm` (operational reconstruction) | Mogi Vicentini, CC BY-SA 3.0, via Wikimedia Commons | 1 |
| Analytical Engine | **Kept** | `Babbage_Difference_Engine.webm` | Science Museum London, CC BY-SA 2.0, via Wikimedia Commons | 1 |
| Tunguska Event | **Purged** (off-topic aurora) | *None* — falls back to Tiers 2–4 | — | — |
| Voynich Manuscript | **Purged** (off-topic CD-ROM) | *None* — falls back to Tiers 2–4 | — | — |

(The original draft table held a different Antikythera clock clip; the shipped table
substitutes the Lego reconstruction and adds the Analytical Engine entry.)

**Acceptance:**

- [x] Every remaining entry's footage matches its topic.
- [x] Purged topics still receive a visual (Tier 4 image) — no blank cards.

**Doc updates:** `docs/media.md` §6.1 marked CLOSED; §4.1 table rewritten to the shipped
entries.

---

## W6 — Env & Docs Hygiene

* [x] `.env.example`: `YOUTUBE_API_KEY` (optional, with a comment) and
      `POOL_REFRESH_INTERVAL_HOURS` (default `"24"`).
* [x] `docs/media.md`: §6 gap list rewritten as a closed/status table; pipeline table,
      pool section, and client playback section updated to match shipped behavior.
* [x] `src/types/index.ts`: `FeedCard` carries `youtubeVideoId?`, `videoUrl?`,
      `videoThumbnailUrl?`, `mediaUrl?`, `leadAttribution?` (attribution plumbing —
      viewer, `NarrativeHookCard`, and `ArticleModal` all read `leadAttribution` with a
      `mediaAttribution` fallback).

---

## W7 — Fact Cards: Mixed Text / Video / Image with No Media Repeats (`src/components/cards/StatementTwistCard.tsx`, `src/components/TopicRow.tsx`)

**Fixes:** Fact (statement) cards rendered as text-only screens; the card's resolved
media (video or image) was never shown.

* Fact cards form a mix of **text-only, video, and image** cards:
  * `mediaType === 'text_dominant'` (15% pacing cards) → text-only.
  * Card with its own resolved media (direct video, YouTube embed, or image) →
    renders the shared `SmartScrollMediaViewer` above the statement text (video with
    native player controls, or high-res image).
  * Card with no media → text-only.
* **No content repeats:** a fact card never falls back to the topic card's media.
  `TopicRow` computes a media key per card (`videoUrl`, else `youtubeVideoId`, else
  `mediaUrl`); if it matches the topic card or any earlier fact card in the topic,
  `suppressMedia` is passed and the card renders text-only.
* New `isActive` prop (wired in `TopicRow` from `activeFactIndex`) pauses the video
  when the fact card is not the active snap, matching `NarrativeHookCard` behavior.
* The full-bleed washed background uses only the card's own `mediaUrl` (legibility
  backdrop), never the topic's lead image. It is always kept — even when the media
  box is dedupe-suppressed — so the card never renders without a backdrop.

**Acceptance:** Swiping a topic yields a mix of text-only, video, and image fact
cards; no fact card shows the topic card's media or another fact card's media; the
statement text still fits the remaining viewport via the existing fit loop.

---

## Execution Order

1. **W2** (license verification) — unblocks safe harvesting.
2. **W5** (verified table) — same file, trivial once W2's helper exists.
3. **W3** (YouTube cap) — same file, independent.
4. **W1** (rotation) — independent, different file.
5. **W4** (client shield) — independent, client-only.
6. **W6** (env/docs) — last, reflects final state.
7. **W7** (fact card mixed media) — client-only, independent.

All seven complete.

---

## Verification Protocol (post-implementation)

1. `rm data/contentPool.json`, start the app (`npm run dev`; Express on port 3000 by
   default).
2. `curl http://localhost:3000/api/feed?chunk=0&limit=5` — confirm:
   * every card has a non-null visual payload (`mediaUrl` and/or `videoUrl`);
   * no attribution is `All rights reserved` or blank;
   * any `youtubeVideoId` card has a duration ≤ 10 minutes.
3. Trigger `POST /api/feed/refresh` twice with a full pool — confirm oldest cards are
   evicted and pool size stays ≤ 120.
4. In the browser, confirm a broken YouTube embed (test with a deleted ID) falls back to
   the poster image without a blank flash.

## Definition of Done

* All 8 gaps in `docs/media.md` §6 are closed or explicitly marked out-of-scope (audio).
* Every card on the feed has a visual payload with verified, specific attribution.
* Pool refresh evicts oldest, never newest; 24-hour rotation timer runs in `server.ts`.
* No YouTube embed on the feed exceeds 10 minutes.
* Client survives a deleted/region-blocked YouTube embed gracefully.
* Fact (statement) cards form a mix of text-only, video, and image cards; a fact card
  never repeats the topic card's or an earlier fact card's media (media-key dedupe in
  `TopicRow`; text-dominant pacing cards render text-only).
* `docs/media.md` §6 reflects the closed state; `.env.example` documents both new vars.
* 3.5–4.0 s timeouts on all external fetches; failures cascade, never crash a card.
