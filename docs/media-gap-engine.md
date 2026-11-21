# Media Gap Engine — where media is fetched, and from what queue

Reads with `docs/media-fetching.md` (the cascade itself: sources, gates, scoring)
and `docs/v2/phase_4_reader_experience_chapter_keep_reading_retired_landing.md`
(chapters). This document covers **what decides which slots get filled, when, and
where the result is written**.

---

## 1. Why this exists

`docs/media-fetching.md` describes *how* one asset is resolved. It never said
*which* slots are asked for, and the numbers showed the hole. Measured on the dev
archive with `GET /api/media/coverage` (944 archive topics, 474 in the serving
index, 105 pool cards):

| Surface | Before | After one hydration pass |
| :--- | :--- | :--- |
| Pool hook media | 96 / 105 (91 %) | 96 / 105 — the pool was already cared for |
| Pool fact media | 604 / 766 (79 %) | 701 / 766 (92 %) |
| Archive hook media | 439 / 474 (93 %) | 444 / 474 |
| Archive fact slides | 2 006 / 3 640 (55 %) | 2 205 / 3 640 (61 %) |
| Archive chapter media | **0 / 2 648 (0 %)** | **92 / 2 648 and climbing** |

The "after" column is not the engine at full strength — it is one boot pass plus
one `POST /api/admin/chapters/hydrate` call on a laptop with an exhausted YouTube
quota. The point is the shape: the chapter surface went from *never written* to
*written*, and every number moves without a deploy.

Three structural causes, none of them in the cascade:

1. **Only the pool is repaired.** `upgradeWeakMedia`, `backfillFactMedia` and
   `reresolveFailedMedia` all iterate `cards` — the ~100 hot JSON cards. The feed
   and ARCHIVE endpoints serve the Postgres archive (474 active topics, 4 572
   slides), so four fifths of the deck surface had no repair path at all.
2. **The upgrade loop could not make progress.** Its result handler *deleted* a
   target as soon as its attempt budget was spent. A card that exhausted its
   budget was re-collected from scratch on the next pass, re-queued at
   `attempts = 0`, and expired again — the same handful of cards was retried
   forever while coverage sat flat. The same deletion happened on any thrown
   error, so a network blip could burn a card for a day.
3. **Chapter media was resolved per chapter, inside the response, and thrown
   away.** `GET /api/topics/:id/chapters` ran a full cascade for one chapter per
   request and attached the result only to the payload — `topic_chapters` was
   never written, so the next reader paid the same cascade for the same chapter,
   hence 0 / 2 648.

The gap engine fixes the queue semantics; the demand signals fix *what* gets
queued; the store writes fix *where* results land.

---

## 2. What counts as a gap

A **gap** is one media slot on a **live** topic (in the serving index, not
retired). Slots are addressed as `topicId:kind:slotIndex` and that key is the
dedupe unit — the same deck served twenty times produces one target per empty
slot, not twenty.

| `kind` | `slotIndex` | Written through |
| :--- | :--- | :--- |
| `hook` | `0` | `ArchiveStore.setSlideMedia` → slide 0 + `topics.media_url` + `deckExtras.hook` |
| `fact` | `n + 1` (slide 0 is the hook) | `ArchiveStore.setSlideMedia` → slide row + `deckExtras.facts[n]` |
| `chapter` | chapter index | `ArchiveStore.setChapterMedia` → `topic_chapters.media_url` |

Priorities (`server/mediaGaps.ts`):

| Priority | Source | Why |
| :--- | :--- | :--- |
| 100 `PRIORITY_DEMAND` | a reader was just served this deck / chapter batch | someone is looking at it now |
| 60 `PRIORITY_HOOK_SWEEP` | archive sweep, hook slot | the lead card of every deck |
| 40 `PRIORITY_FACT_SWEEP` | archive sweep, fact slides | the body of the deck |
| 20 `PRIORITY_CHAPTER_SWEEP` | archive sweep, chapters | read on demand, so it trails the deck |
| 15 `PRIORITY_SUMMARY_SWEEP` | archive sweep, the closing summary slide | only queued when a deck has no fact holes left |

---

## 3. Where a target comes from

### 3.1 Demand (reader-facing, fire-and-forget)

* `POST /api/feed` → `noteServedCardsForMedia(feedResult.cards)`
  (`server.ts`, right after the feed is built). For each served card: the hook if
  `row.hasMedia` is false, plus up to `MEDIA_GAP_FACT_SLOTS` media-less fact
  slides, all at priority 100. Pool-held cards are skipped — the pool passes own
  them, and queueing them would duplicate work.
* `GET /api/topics/:id/chapters` → `noteServedChapters(topicId, chapterIndex[])`.
  The stored rows are consulted (not the client payload), so a stale or forged
  payload cannot re-queue a chapter that already has an asset.

Neither call is awaited by the response: a demand signal costs the reader one
`Map` insert.

### 3.2 Sweep (background, worst-gap-first)

`collectArchiveGaps()` reads `ArchiveStore.getActiveTopics()` (one query),
excludes pool ids, and derives:

1. active topics whose hook slot is empty, ranked by `qualityScore`;
2. topics with the most media-less slides, ranked by `rankDeckMediaGap()` with
   `MEDIA_DECK_GAP_WEIGHTS` (hook 4, fact 3, summary 1) — the emptiest deck is
   worked before the highest-scoring one that happens to be nearly full;
3. up to `MEDIA_GAP_CHAPTER_SLOTS` media-less chapters per topic (only while
   `MEDIA_FLAG_CHAPTER_MEDIA` is on).

`rankDeckMediaGap(slides)` lives in `server/mediaGaps.ts`, so the sweep and any
future caller share one ranking function.

The queue is capped (`MEDIA_GAP_QUEUE_CAP`, 400) and persisted to
`DATA_DIR/mediaGapQueue.json` (debounced 2 s, flushed on SIGINT/SIGTERM), so a
restart keeps both the pending slots and their attempt history.

---

## 4. How a pass spends its budget

`runMediaGapPass()` runs every `MEDIA_GAP_INTERVAL_MIN` (15 min), first pass 30 s
after boot, never concurrently with itself:

1. **Top up**: if the queue is shorter than the budget, run the sweep.
2. **`pickReadySlots(topics, slotsPerTopic, skipIds)`**: drop pool-owned topics
   and anything on cooldown, group by topic, rank groups by
   `priority → fewest attempts → key`, take `topics` groups × `slotsPerTopic`
   slots, hook before fact before chapter *within* a topic.
3. **Fill** those groups `MEDIA_GAP_CONCURRENCY` topics at a time.

The budget is expressed in **topics, not slots**, because coverage is a count of
*topics with media*: 12 topics × 3 slots moves the metric twelve times as much as
36 slots on 3 topics. `MEDIA_GAP_TOPICS_PER_PASS` (12) and
`MEDIA_GAP_SLOTS_PER_TOPIC` (3) are the two knobs.

### 4.1 Cost of one topic

`fillTopic()` resolves **once per topic**, not once per slot:

* the hook slot uses `resolveMediaForCard()` (video-preferred, the full cascade,
  cached and failure-windowed inside `mediaResolver`);
* `fact` + `chapter` slots share **one** `searchMediaCandidates()` fan-out and
  walk the ranked list, skipping anything already used in the deck
  (`usedDeckKeys()` — the same `extractMediaKeys` identity the pool uses, so
  `//commons/…Foo.jpg` and `//thumb.commons/…/800px-Foo.jpg` count as one).

So four gaps on one topic cost one cascade plus one fan-out. Every filled asset
keeps its real `mediaSource` / `mediaAttribution` — nothing borrows a neighbouring
slide's image, and nothing falls back to a generic image.

### 4.2 Cooldowns

A slot is re-queueable only after its window:

* fresh target → eligible immediately;
* attempted, `attempts < MEDIA_GAP_MAX_ATTEMPTS` (4) → `MEDIA_GAP_COOLDOWN_HOURS`
  (12 h);
* budget spent → `MEDIA_TERMINAL_RECHECK_DAYS` (30 d), **kept in the queue** with
  its attempt history (the old behaviour deleted the target, which is what froze
  the coverage figure).

Targets are never deleted for *failing*. Deletion happens only when the slot no
longer exists (topic retired, deck rewritten under us), because retrying a slot
that can never land is the bug that froze coverage before.

---

## 5. Where results are written

`server/archiveStore.ts`:

* `setSlideMedia(topicId, slideIndex, SlideMediaWrite)` — `UPDATE topic_cards` +
  in-memory deck copy. Slide 0 additionally syncs `topics.media_url` /
  `media_type` / `media_source` and `metadata.deckExtras.hook` (the serving index
  reads the row, the card builder reads both row and extras). A `slideIndex` that
  matches no row returns **false** — a missing slide is a failed fill.
* `setChapterMedia(topicId, chapterIndex, SlideMediaWrite)` — `UPDATE
  topic_chapters`. Before this, nothing ever wrote those columns.

`server/mediaGaps.ts` owns `rankDeckMediaGap(slides)` (one ranking function for
the sweep, weighted by `MEDIA_DECK_GAP_WEIGHTS`) and `writeSlide`/`writeChapter`,
the only two places the engine writes — which is what makes a shadow run a
one-line switch.
`server/contentPool.ts` (`persistCard`) re-persists a card whose deck gained media
on a pool write, which is what keeps the pool and the archive rows from drifting
apart after a fill.

### 5.1 Chapter media: one fan-out per batch, and it is persisted

`applyChapterMediaEnrichment(topicTitle, category, holes)` runs **one**
`searchMediaCandidates()` for the whole batch and hands out distinct assets in
order, so consecutive chapters never repeat. The chapters route calls it for the
media-less chapters of the batch it is about to return (skipping any whose cache
entry is still fresh), attaches the result to the response *and* writes it with
`setChapterMedia`, so the second reader of that chapter costs nothing.

`hydrateMissingChapterMedia()` (`POST /api/admin/chapters/hydrate`) walks stored
chapters the same way when you want the desert drained now rather than per visit.

---

## 6. Observability

| Endpoint | Purpose |
| :--- | :--- |
| `GET /api/media/coverage` | Pool + archive coverage (hooks, slides by type, chapters) with percentages, plus queue state. This is the number the engine is meant to move. |
| `GET /api/media/gaps?preview=1` | Live queue: kind, priority, attempts, `lastAttemptAt`. |
| `POST /api/media/gaps/run` `{topics, slots}` | Operator trigger (bypasses the interval gate). |
| `POST /api/admin/chapters/hydrate` | Backfill stored chapter media now (`?limit=&topics=`). |
| `GET /api/feed/health` | `media.gaps` carries the same payload as `/api/media/gaps`. |

The `/api/media/*` trio is enough to watch the engine; the queue is also on
`/api/feed/health` under `media.gaps` so a health check does not need a second
call.

Logs use the `[MediaGaps]` prefix; every line also goes to
`logs/riffle-backend.log` via the console tee (`server/logSink.ts`).

---

## 7. Flags and kill switches

The media layer is flag-first (`server/mediaConfig.ts`, `readBoolEnv` — `1`/`0`,
`true`/`false`, `on`/`off`):

| Flag | Default | Off means |
| :--- | :--- | :--- |
| `MEDIA_FLAG_MEDIA_GAPS` | `true` | no pass runs, demand signals are ignored — **the whole engine is inert** |
| `MEDIA_FLAG_CHAPTER_MEDIA` | `true` | chapter responses and hydration carry no media |
| `MEDIA_FLAG_UPGRADE_PASS` | `true` | pool `upgradeWeakMedia` (hook media) does not run |
| `MEDIA_FLAG_FACT_UPGRADES` | `true` | pool `backfillFactMedia` (per-fact media) does not run |
| `MEDIA_FLAG_UPGRADE_PERSIST` | `true` | **shadow run**: the pool passes resolve and log, then restore the cards — nothing is written |
| `MEDIA_FLAG_MEDIA_GAPS_PERSIST` | `true` | **shadow run**: the gap pass resolves and logs every would-be fill, writes no rows |

The pool passes default **on** because the engine deliberately skips pool cards
(§3.1) — turning them off would leave the hot cards' media to the demand queue
alone. They are still separate switches so a change can be measured against
exactly one write path, and `MEDIA_FLAG_UPGRADE_PERSIST` /
`MEDIA_FLAG_MEDIA_GAPS_PERSIST` let either path be shadow-run (resolve + log,
write nothing) before it is trusted with production rows.

`MEDIA_POOL_SAFETY_SWEEP_HOURS` (24) drives the pool safety sweep.

---

## 8. Tests

`tests/mediaGaps.test.ts` (14 tests) runs fully offline: the resolver stub
(`__setSearchImplForTesting`) decides what the batch
search "finds", the YouTube key is cleared, `clearMediaGapQueueForTesting` isolates the queue,
`MEDIA_GAP_INTERVAL_MIN=0`, and the archive store is forced in-memory
(`setArchiveStoreForTesting(new ArchiveStore(false))`) so no test opens the
Postgres pool. It covers per-slot dedupe, hook/fact/chapter queueing, sweep
discovery of archive-only decks, the coverage gauge, both store write paths
(including the missing-slide rejection), cooldown behaviour, queue persistence,
and pass fairness + the min-interval gate.

---

## 9. Environment knobs

| Var | Default | Effect |
| :--- | :--- | :--- |
| `MEDIA_FLAG_MEDIA_GAPS` | `1` | engine master switch |
| `MEDIA_FLAG_CHAPTER_MEDIA` | `1` | chapter media on/off |
| `MEDIA_GAP_INTERVAL_MIN` | `15` | pass cadence (also the min gap between passes) |
| `MEDIA_GAP_TOPICS_PER_PASS` | `12` | topics touched per pass (the budget) |
| `MEDIA_GAP_SLOTS_PER_TOPIC` | `3` | per-topic fairness cap |
| `MEDIA_GAP_CONCURRENCY` | `3` | topics resolved in parallel |
| `MEDIA_GAP_COOLDOWN_HOURS` | `12` | retry window for a failed slot |
| `MEDIA_GAP_MAX_ATTEMPTS` | `4` | attempts before the slow clock |
| `MEDIA_TERMINAL_RECHECK_DAYS` | `30` | slow re-check clock for an exhausted slot |
| `MEDIA_GAP_QUEUE_CAP` | `400` | persisted queue size |
| `MEDIA_GAP_FACT_SLOTS` | `3` | media-less fact slides queued per served deck |
| `MEDIA_GAP_CHAPTER_SLOTS` | `2` | media-less chapters queued per swept topic |
| `MEDIA_DECK_GAP_WEIGHTS` | `fact:3,summary:1,hook:4` | sweep ranking weights |
| `MEDIA_POOL_SAFETY_SWEEP_HOURS` | `24` | pool safety re-verification cadence |

---

## 10. File map

| File | Role |
| :--- | :--- |
| `server/mediaGaps.ts` | the queue: gap model, demand signals, sweep, `rankDeckMediaGap`, pass, cooldowns, persistence, chapter fan-out, coverage gauge |
| `server/mediaResolver.ts` | `resolveMediaForCard()` (the cascade), `searchMediaCandidates()` (the shared fan-out every batch path uses) |
| `server/archiveStore.ts` | `setSlideMedia`, `setChapterMedia`, `getActiveTopics` (`hasMedia`, `contentNote`), `getTopicChapters` |
| `server/contentPool.ts` | pool-side loops (upgrade, fact backfill, safety sweep), `persistCard` re-persist |
| `server.ts` | `/api/feed`, `/api/topics/:id/chapters`, `/api/admin/chapters/hydrate`, `/api/media/*`, timers |
| `server/mediaConfig.ts` | every knob and flag above |
| `docs/media-fetching.md` | the cascade: sources, tiers, gates, scoring |

Tests: `tests/mediaGaps.test.ts`.
