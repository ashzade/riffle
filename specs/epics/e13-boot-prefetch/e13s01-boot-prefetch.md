# Story e13s01 — Boot prefetch: concurrent boot + warm-row reveal

**Epic:** e13-boot-prefetch · **Source:** `specs/verifications/MOBILE-USER-TEST-2026-12-31.md` findings 3 and 4
**Type:** feature (client boot) · **Status:** backlog

## Problem

Measured on a real mobile drive (390×844, touch):

- `/api/auth/device-handshake` took 1,718 ms and ran twice; `/api/bookmarks` ran twice
  (744 ms / 656 ms); `/api/feed` ran twice. The boot effect `await`s the handshake
  before fetching the feed, serializing two independent round trips.
- "Start scrolling" lands on the "Shuffling new stories" spinner. Cause: warm-start
  topics exist (`initialWarmTopics`, up to 2 from the localStorage fresh cache) but
  `bootFeedPending` renders `NO_TOPICS`, so `scrollToTopic(0)` sees an empty list and
  takes the loader branch.

## Scope

1. **Single bookmarks load.** One shared, in-flight-guarded `loadDeviceSavedIds` path:
   the boot effect's inline `/api/bookmarks` fetch is removed; both boot paths call
   the shared loader. Server `[]` (empty) result must not clobber local saved state
   (current boot copy's guard, preserved). Metadata upsert + `savedMetaVersion` bump
   preserved.
2. **Concurrent feed + handshake.** The first `/api/feed` batch fires concurrently
   with (not after) `initDeviceHandshake`. Bookmark sync joins the shared handshake.
3. **Cached-token fast path.** When a device token is already cached in localStorage,
   `initDeviceHandshake` returns it immediately without a network round trip; the
   network refresh happens only when no token is cached. A 401 on a later authed
   call still re-handshakes once (existing retry path in bookmarkService is
   untouched). In-flight dedupe: concurrent callers share one promise; the promise
   is not cleared in a way that lets a subsequent call re-handshake while a refresh
   is still in flight.
4. **Reveal warm rows immediately.** Remove the `bootFeedPending` gate that renders
   `NO_TOPICS`: warm-start rows paint at first render. The existing
   `warmStartTouchedRef` guard still prevents the live batch from swapping slot 0
   after the user has touched the feed. `scrollToTopic(0)` therefore targets a real
   warm row instead of the loader slide.
5. **Deepen the warm buffer.** `WARM_START_TOPIC_COUNT` 2 → 4;
   `FRESH_CACHE_MAX_ITEMS` 10 → 16 (24 h TTL unchanged). Static seed fallback in
   `initialWarmTopics` unchanged.

## Out of scope

- Finding 2 (row-window / thumbnail sizing / prefetch gating) — separate story;
  needs re-measurement.
- Pre-fetching the filtered feed while the topic picker is open — conflicts with
  the ADR-0013 D10 suppression window; separate decision.
- Finding 1 (onboarding defaults) and finding 5 (topic-boundary affordance).
- Any server-side change.

## Acceptance criteria

- With a cached token, boot issues **zero** `/api/auth/device-handshake` requests
  (test: fetch-call assertion with token pre-seeded in localStorage).
- With no cached token, concurrent `initDeviceHandshake()` callers share exactly
  **one** network handshake.
- Boot fetches `/api/bookmarks` **exactly once** across both boot effects.
- First `/api/feed` request starts without waiting for the handshake to settle
  (test: feed fetch recorded while handshake promise still pending).
- Warm rows render without waiting for `/api/feed`: `topics={bootFeedPending ? ...}`
  gate removed; `scrollToTopic(0)` with warm topics targets a topic row, not the
  loader (source/behavior test).
- Live batch still replaces untouched warm rows and appends after a touch
  (`warmStartTouchedRef` behavior preserved).
- `WARM_START_TOPIC_COUNT === 4` and `FRESH_CACHE_MAX_ITEMS === 16`.
- `npm run typecheck && npm run lint && npm test` green. Mobile re-drive: "Start
  scrolling" lands on a topic card, not the spinner; handshake/bookmarks appear
  once each in the network log.

## Stop conditions

- Do not touch feed ranking/scoring, server routes, or the D10 suppression window.
- Do not remove `prefetchMediaUrls` or the row window (finding 2).
- Do not change `handleTopicPickerDone`'s clear-and-refetch behavior.

## Verify

```
npm run typecheck && npm run lint && npm test
```

## Changelog

- 2026-12-31 — Story created from mobile user test findings 3 and 4
  (`specs/verifications/MOBILE-USER-TEST-2026-12-31.md`). Scope split from finding 2
  (prefetch window/thumbnails) and picker prefetch (ADR-0013 D10 conflict).

- 2026-12-31 — Implemented (feat/e13s01-boot-prefetch): cached-token handshake
  fast path (no re-handshake on cold load; 401 invalidates before re-mint),
  single-flight `loadDeviceSavedIds`, boot feed fetch concurrent with a
  fire-and-forget handshake, `bootFeedPending`/`NO_TOPICS` gate removed,
  warm buffer deepened to 4 topics / 16 cache items. Mobile re-drive
  (390×844, returning-user seed): "Start scrolling" lands on a real warm
  topic (Mansa Musa / Hypatia / Tunguska across runs), no loading slide,
  stable after settle, zero console/network errors. Full suite green.
