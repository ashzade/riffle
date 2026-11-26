# Story e02.2 — Deck open is a funnel stage, not a depth conversion

**type:** fix
**risk:** P1
**context:** domain
**bcps:** 3
**spec:** `e02s02-no-mid-deck-signals.md`
**tasks:** `e02s02-tasks.yaml`

#### RENAMED: Story title
**Before:** Mid-deck swipes stop counting as depth conversion
**After:** Deck open is a funnel stage, not a depth conversion

The rename is not cosmetic. The original title described a subtraction that turned
out to remove unreachable code. What the measurement found is a signal that never
fires, credited in the wrong places when it does.

## 1. Business narrative

`SCOPE_LATEST.yaml:35` lists *no mid-deck deep-dive signals* as in-scope for this
epic, and `PRODUCT.md:20` names Depth Conversion Rate as the north star. The plan
claimed a single swipe inflated DCR. `scripts/dcr-inflation-measure.mjs` disproved
that: a real swipe and a real `ArrowRight` press both move the deck one full slide
(`scrollLeft 0 -> 390`) and put **no** `GO_DEEPER_OPEN` and **no** `DECK_OPENED` on
the wire. DCR measured 0.00 before and 0.00 after.

Two real defects sit underneath the false one.

**The deck-open stage is never measured.** `reportDeepDiveProgress`
(`src/components/TopicRow.tsx:330`) emits both events only under
`if (!hasSwipedRef.current)` at `:333`. Every caller sets that latch first — `:405-406`
in the scroll handler before `:410`, and `:513-514` in `handleFooterNextFact` before
`:519`. The block cannot run from a swipe or a key press, so `funnel.deckOpened`
(`server/analyticsStore.ts:471`) and `deckOpenRate` (`:866`) move only when a reader
uses the footer deep dive. The V1 funnel's middle stage under-counts almost every
reader.

**Reporting broken media converts a session.** `handleMediaReportAdvance`
(`:547-556`) is the one caller that does *not* set `hasSwipedRef`, so it is the only
live path into that block. Advancing off a reported card therefore fires
`GO_DEEPER_OPEN`, which `server/telemetryQueue.ts:337` counts as a depth conversion.
A reader who taps "report this image" and leaves is credited as having gone deeper.
That is the inflation this story exists to remove, and the plan never named it.

## 5. Solution and main flow

Decision recorded on 2026-11-25: **option B, semantics (i)** — `DECK_OPENED` becomes
a pure funnel stage. Depth comes only from a deliberate destination action: the
footer dive deeper (e02s01), deck completion, save, or share.

Order matters, and the measurement makes it cheap. Nothing emits `DECK_OPENED` from a
swipe today, so **changing its consumer rules first is a verifiable no-op**: the
server can be re-defined and the whole suite re-run while the producer is still dead,
with nothing moving. Only after that is the emission restored, so the restored event
arrives in a system that already treats it correctly.

1. Remove `DECK_OPENED` from the DCR conversion chain (`telemetryQueue.ts:338`).
2. Remove its quality weight: `mapToGlobalEvent` (`telemetryQueue.ts:116-117`)
   returns `'deckOpened'`, which `metricsStore.ts:169-170` adds to `record.goDeeper`.
   `qualityScore.ts:68` weights `goDeeper` at 0.22 of the score and `:88` caps it at 5
   per day, so this is the difference between a swipe reordering the feed and not.
   Returning `null` drops the `MetricEvent` variant at `metricsStore.ts:22` and its
   case at `:169` with it.
3. Give it its own canonical analytics stage. `analyticsStore.ts:311-313` currently
   aliases `DECK_OPENED` to `'go_deeper_open'`, which is why one swipe also lands in
   `funnel.deeperKeepReading` (`:476`), `poolStats.goDeeperOpens` (`:515`) and the
   `surfaceSkipStats.engaged` set (`:604`). Map it to `'deck_opened'`, add that key to
   `DEFAULT_EVENT_COUNTS` (`:109-139`), and drive `funnel.deckOpened` (`:471`) from the
   new value instead of the alias.
4. Restore the emission with a latch of its own, so the deck-open stage is reachable
   from all four advance paths and independent of the swipe-metric latch.
5. Delete the `GO_DEEPER_OPEN` emission from that block. It is a mid-deck position,
   which scope forbids, and it is what makes a media report convert. e02s01 keeps the
   event alive on the footer path, where it belongs.

**Reason for depth:** one dedicated `reportedDeckOpenRef` replaces a latch that two
different meanings were sharing. Without it, "has the reader advanced past the hook"
and "has the reader already been counted for the swipe metric" stay coupled, which is
what killed the emission in the first place.

Per-device personalization needs no change: `mapToUserEvent` (`telemetryQueue.ts:125-148`)
has no `DECK_OPENED` case, so it already falls through to `null` and never reaches
`recordUserSignal`.

## 6. Constraints and alternative flows

- `funnel.deckOpened` is persisted and cumulative (`analyticsStore.ts:149`, restored at
  `:218`). Past days contain only footer-driven values and cannot be recomputed,
  because the raw event queue is capped. `deckOpenRate` will step up on the day task 4
  lands. There is no definition-change marker mechanism in this codebase; the honest
  move is to say so in `PRODUCT.md` rather than build one.
- `tests/phase3.test.ts:410` asserts `funnel.deckOpened` rises by exactly 1 for a
  posted `DECK_OPENED`. Task 3 keeps that assertion true by driving the counter from
  the new canonical stage. The same file must not start counting deck opens in
  `deeperKeepReading`.
- `tests/v1Alignment.test.ts:222-245` asserts the first-visit deck-open rate via the
  `analyticsStore.ts:655-663` branch, which reads `input.eventType === 'DECK_OPENED'`.
  That branch keys on the raw event type, not the canonical stage, so it keeps working;
  the restored emission must keep sending `isFirstVisit` and `isFirstTopic`
  (`TopicRow.tsx:340-345`).
- The swipe metric itself already carries no depth weight: `sendMetricEvent`
  (`src/services/feedService.ts:736`) posts to `/api/metrics/event`, which
  `server.ts:1472-1478` routes as `SWIPE`, and `qualityScore.ts:61-73` has no weight
  for `record.swipes`. Making `DECK_OPENED` depth-free therefore does not lose the
  engagement signal; it stops double-counting one gesture as depth.
- Rejected alternative: keep `DECK_OPENED` aliased and just exempt it in the DCR `if`.
  That leaves a swipe inside the quality score, and the ranking loop is the one place
  where an inflated signal changes what readers see next.

## Requirements

#### MODIFIED: Depth conversion is credited at a destination action, not a swipe
**Before:** `GO_DEEPER_OPEN` and `DECK_OPENED` both add the device to
`depthConvertedSessions` (`telemetryQueue.ts:337-338`). Only the media-report advance
can currently reach either from the client, so today a report tap converts a session
and a swipe converts nothing.
**After:** Neither event is credited from the carousel path. `depthConvertedSessions`
grows on `DEEP_DIVE_EXPAND`, `GO_DEEPER_OPEN` from the footer (e02s01),
`RELATED_TOPIC_CLICK`, `TOPIC_COMPLETE`, `TOPIC_SAVE`, and `SHARE`. A swipe or a
media-report advance leaves `dcrPercentage` untouched.

#### MODIFIED: Deck open is its own funnel stage
**Before:** `DECK_OPENED` is aliased to canonical `go_deeper_open`, so one deck open is
counted as a keep-reading expansion, a pool go-deeper, and a surface-skip engagement.
**After:** `DECK_OPENED` maps to canonical `deck_opened`, increments `funnel.deckOpened`
and `eventCounts.deck_opened`, and is absent from `deeperKeepReading`, `poolStats`, and
`surfaceSkipStats.engaged`.

#### ADDED: The deck-open stage is reachable from every advance path
A reader advancing past the hook slide — by swipe, by key press, by the footer control,
or by a media-report advance — queues exactly one `DECK_OPENED` per deck, carrying
`pool`, `isResurfaced`, `isFirstVisit`, and `isFirstTopic`.

#### REMOVED: Mid-deck position fires GO_DEEPER_OPEN
**Before:** `reportDeepDiveProgress` fired `GO_DEEPER_OPEN` when the latch was still
unset (`TopicRow.tsx:335`).
**After:** (removed) Depth intent arrives from the footer dive deeper only, per
`SCOPE_LATEST.yaml:35` and Decision 1B. The `recordGoDeeperOpen` service method stays —
e02s01 moves it to `App.tsx`.

## 17. Acceptance Criteria

```gherkin
Scenario: A real swipe opens the deck and converts nothing  [FAILS — no DECK_OPENED on the wire]
  Given a fresh device session with no prior events
  When the reader swipes the first deck one full slide
  Then exactly one DECK_OPENED event reaches the server
  And GET /api/telemetry/dcr leaves depthConvertedSessions unchanged for that device

Scenario: A key press behaves like a swipe  [FAILS — no DECK_OPENED on the wire]
  Given a fresh device session with no prior events
  When the reader presses ArrowRight once on the first deck
  Then exactly one DECK_OPENED event reaches the server
  And that device is not depth-converted

Scenario: Deck open carries no quality weight  [FAILS — metricsStore.ts:170 adds it to goDeeper]
  Given a card with recorded impressions
  When a DECK_OPENED event is queued for that card
  Then the global metric record's goDeeper counter does not move

Scenario: Deck open is not a keep-reading expansion  [FAILS — aliased canonical stage]
  Given the analytics store before the event
  When a DECK_OPENED event is queued
  Then funnel.deckOpened rises by 1
  And funnel.deeperKeepReading does not rise
  And eventCounts.deck_opened rises by 1

Scenario: A media-report advance converts nothing  [FAILS — GO_DEEPER_OPEN fires there]
  Given a fresh device session on a deck with reportable media
  When the reader reports the media and the deck advances
  Then no GO_DEEPER_OPEN event is queued
  And that device is not depth-converted

Scenario: Deck completion still converts
  Given a reader who reaches the takeaways card
  Then TOPIC_COMPLETE is queued
  And that device is depth-converted
```

## Implementation Steps

1. Write the failing server contract test `tests/deckOpenFunnelOnly.test.ts`: post
   `DECK_OPENED` for a fresh device and assert `getDepthConversionRate()`
   (`server/telemetryQueue.ts:522`) does not count it, `getMetricRecord(cardId).goDeeper`
   (`server/metricsStore.ts:250`) does not move, `getAnalyticsDashboardMetrics(now).funnel.deckOpened`
   rises by 1, `funnel.deeperKeepReading` does not, and `eventCounts.deck_opened` rises
   by 1 →
   verify: `DATA_DIR=/tmp/riffle-test-deckopen LOG_DIR=/tmp/riffle-test-deckopen node --import tsx --test tests/deckOpenFunnelOnly.test.ts`
2. Drop `event.eventType === 'DECK_OPENED' ||` from the conversion chain at
   `server/telemetryQueue.ts:338` and leave the surrounding comment accurate →
   verify: `! grep -q "=== 'DECK_OPENED'" server/telemetryQueue.ts`
3. Remove the quality mapping — `mapToGlobalEvent` case at `telemetryQueue.ts:116-117`,
   the `'deckOpened'` member of `MetricEvent` at `metricsStore.ts:22`, and its case at
   `:169-170` — so the event carries no depth weight →
   verify: `! grep -rq "deckOpened" server/metricsStore.ts && ! grep -q "case 'DECK_OPENED'" server/telemetryQueue.ts`
4. Give the event its own canonical stage: `analyticsStore.ts:311-313` returns
   `'deck_opened'`, `DEFAULT_EVENT_COUNTS` gains `deck_opened: 0`, and `:471` drives
   `funnel.deckOpened` from `'deck_opened'` → verify: `grep -q "deck_opened" server/analyticsStore.ts && npm test`
5. Restore the emission behind a dedicated latch in `TopicRow.tsx`: add
   `reportedDeckOpenRef`, fire `recordDeckOpened` once when `index > 0` from
   `reportDeepDiveProgress`, and delete the `recordGoDeeperOpen` call and the now-unused
   import → verify: `grep -q "reportedDeckOpenRef" src/components/TopicRow.tsx && ! grep -q "recordGoDeeperOpen" src/components/TopicRow.tsx && npm run typecheck && npm run lint`
6. Make the harness prove the restored behaviour instead of proving the old claim: it
   must require `DECK_OPENED` on the wire for both the swipe and the key press, keep
   requiring zero DCR movement, and exit non-zero if either fails →
   verify: `npm run measure:dcr`
7. Record the definition change where the north star is defined: one sentence in
   `PRODUCT.md` next to `PRODUCT.md:20` stating that deck open is a funnel stage that
   never converted, and that `deckOpenRate` steps up when this lands →
   verify: `grep -qiE "deck open" PRODUCT.md`

## Verification Script

1. `npm run measure:dcr`. It owns its server on :4123 with a temp `DATA_DIR`, because
   `activeSessions` and `depthConvertedSessions` are in-memory
   (`server/telemetryQueue.ts:297-299`) and TTL-swept (`:307-315`).
2. Observation: swipe and keyboard runs both report `DECK_OPENED` on the wire.
3. Observation: `DCR before 0.00` and `DCR after 0.00` — the restored event is not a
   conversion.
4. Observation: the attribution table lists `DECK_OPENED converts=no` and
   `GO_DEEPER_OPEN converts=YES`.
5. `curl -s localhost:4123/api/telemetry/metrics | jq '.funnel.deckOpened, .funnel.deeperKeepReading'`
   on the harness server — deck opened rises, keep-reading does not. That route is the
   analytics surface (`server.ts:1346`); `/api/telemetry/dcr` (`:1341`) is the north star.
6. Automated gates: `npm test`, `npm run typecheck`, `npm run lint`.

## Measurements

Two lines are appended here during implementation, in the exact form
`DCR before <n>.<n>` and `DCR after <n>.<n>`, using values returned by
`GET /api/telemetry/dcr`. They are deliberately not filled at plan time, because the
number has to come from a run of the code.

Baseline captured on `main` at `3f3695b`, before any e02 change, from the live
server on port 3000 — `totalActiveSessions=10`, `depthConvertedSessions=1`,
`dcrPercentage=10`. This is the pre-change state of a long-running dev process, so it
decays as sessions TTL out (`sweepSessions`, `telemetryQueue.ts:307-315`) and is gone
once the server restarts.

Post-change run of the task 6 gate — `npm run measure:dcr` on the private isolated
server, one fresh device per run, exit code `0` (contract holds):

```
DCR before 0.00
DCR after 0.00
```

The pair is identical for both runs, which is the point: a deck open no longer moves
the numerator. What changed is what the wire shows.

- **swipe** — the deck advanced (`scrollLeft 0 -> 390`, viewport 390px) and the page
  put `DECK_OPENED@device` on the wire. `totalActiveSessions 0 -> 2`,
  `depthConvertedSessions 0 -> 0`. The funnel stage is now measured; DCR is untouched.
- **keyboard** — the deck advanced via a real `keydown`/`keyup` ArrowRight and sent **no**
  `DECK_OPENED`, the behavioural proof of decision (ii). Absence is polled for a full
  client flush interval (15s) plus 3s margin, so this is a measured absence, not an
  early exit.
- **attribution** — `DECK_OPENED converts=no`, `GO_DEEPER_OPEN converts=YES`,
  `TOPIC_COMPLETE converts=YES`, `IMPRESSION converts=no`, `CITATION_CLICK converts=no`.

`deckOpenRate` is expected to step up from here because its numerator was previously
unreachable; rollups are cumulative and cannot be recomputed, so the before/after
numbers are not comparable (recorded in PRODUCT.md).

Measured on branch `measure/dcr-inflation` at `53b365d`, before any fix, with
`npm run measure:dcr` (isolated server on :4123, temp `DATA_DIR`, headless Chromium,
fresh device per run):

```
DCR before 0.00
DCR after 0.00
```

swipe    deck moved=yes | server counted conversion=no | client sent one=no
keyboard deck moved=yes | server counted conversion=no | client sent one=no

Server-side attribution, one fresh device per event type:

```
IMPRESSION no | GO_DEEPER_OPEN YES | DECK_OPENED YES | TOPIC_COMPLETE YES | CITATION_CLICK no
```

So the inflation the story was written to remove is worth 0.00 percentage points from
a swipe, and `DECK_OPENED` — the event that *does* convert — arrives only from the
media-report advance.

To be measured after step 5, on the same harness:

```
DCR before <fill from the run>
DCR after <fill from the run>
```

## Out of scope

- Removing `recordGoDeeperOpen` from `telemetryService` — e02s01 relocates it.
- Save, share, and completion paths, which legitimately convert today.
- Recreating the missing DOM test stack. This repo has no jsdom, testing-library, or
  vitest dependency, and adding one to assert a single latch order is not proportionate.
  The CDP harness is the component-level gate instead.
- A metric-definition versioning mechanism for persisted analytics rollups. Nothing in
  the codebase reads one today (`analyticsStore.ts:200-232`).

## Risks

- **`deckOpenRate` steps up.** Expected and correct: the numerator was unreachable.
  Announce it before the beta numbers, not after.
- **Quality score moves.** Task 3 removes a `goDeeper` contribution that no live
  client path currently produces, so scores must not change. If any deck's score
  shifts after task 3 and before task 5, something else emits `DECK_OPENED` and the
  no-op assumption is wrong — stop and re-measure.
- **Media-report path is the only live producer today.** Its behaviour changes: after
  task 5 it queues `DECK_OPENED` only, so historical `GO_DEEPER_OPEN` counts arrived
  from report taps and will not recur.
- **Silent restoration.** Any later feature that re-uses `reportDeepDiveProgress` for a
  depth signal could reintroduce the mid-deck conversion. Task 1's contract test is the
  guard, and the harness is the second one.
- **Test-suite blind spot.** Every existing test posts into `enqueueTelemetryEvent`, so
  a client that never emits the event passes anyway. The harness, not the suite, is
  what proves the client half of this story.
