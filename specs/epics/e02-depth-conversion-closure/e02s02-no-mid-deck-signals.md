# Story e02.2 — Mid-deck swipes stop counting as depth conversion

**type:** fix
**risk:** P1
**context:** domain
**bcps:** 1
**spec:** `e02s02-no-mid-deck-signals.md`
**tasks:** `e02s02-tasks.yaml`

## 1. Business narrative

`SCOPE_LATEST.yaml` lists *no mid-deck deep-dive signals* as in-scope for this
epic. The code does the opposite, and because the server treats the emitted event
as a conversion, the north-star DCR number is inflated before the beta
announcement is written.

`reportDeepDiveProgress` (`src/components/TopicRow.tsx:330`) is reached from the
scroll handler (line 409) and from both advance paths (lines 519 and 553), and its
only emission of `recordGoDeeperOpen` sits behind `if (!hasSwipedRef.current)`
(line 333). The epic claimed that makes a single swipe a conversion, because
`server/telemetryQueue.ts:337` adds the device to `depthConvertedSessions` for
`GO_DEEPER_OPEN`.

**That premise is false on this build — measured, not reasoned.** Every caller
sets `hasSwipedRef.current = true` *before* it calls `reportDeepDiveProgress`
(lines 405-406 then 410; lines 513-514 then 519), so the guarded block can never
run from a swipe or a key press. `scripts/dcr-inflation-measure.mjs` drives both
paths in a real browser against an isolated server and captures the wire: the deck
moves one full slide and the client sends `GESTURE_USED`, `CARD_VIEW`, `DWELL` and
`IMPRESSION` — never `GO_DEEPER_OPEN`, never `DECK_OPENED`. Nothing inflates.

The defect that does exist runs the other way: the V1 funnel's deck-open signal is
dead code, so `go_deeper_open` *under*-counts every reader who swipes or presses
ArrowRight. `tests/v1Alignment.test.ts:236` posts `DECK_OPENED` straight into the
server queue, which is why the suite is green over a client that never emits it.

## 5. Solution and main flow

**Blocked on a product decision — see Open decision below.** The subtraction this
story planned to make removes code that cannot execute, so it changes no metric.
What the measurement leaves on the table is:

1. `recordGoDeeperOpen` in `reportDeepDiveProgress` is dead; deleting it is a
   no-op cleanup, not a correction.
2. `DECK_OPENED` in the same block is dead too, so the honest event for "reader
   started going through the deck" never reaches the funnel.
3. The server counts `DECK_OPENED` as a depth conversion (`telemetryQueue.ts:338`).
   Restoring the block without changing that would credit a conversion for one
   swipe — reintroducing exactly the inflation this story was written to remove.

Steps 2 and 3 cannot be ordered independently; they are one decision.

**Reason for depth:** the fix is a subtraction, not a new mechanism. The conversion
boundary moves from *swipe* to *chapter consumed*, which is the definition the beta
metric depends on.

## 6. Constraints and alternative flows

- `DECK_OPENED` is mapped to the same canonical stage as `GO_DEEPER_OPEN`
  (`server/analyticsStore.ts:311-313`), so funnel counts keep their shape; only
  the *event that the client sends at slide 1* changes.
- Deleting the call must not delete the import if another call site in the same
  file still needs it. After the change there is none in `TopicRow.tsx`, so the
  unused import must go too or lint fails.
- Alternative flow considered and rejected: raising the index threshold (e.g.
  convert at slide 3). That keeps a mid-deck signal, which scope forbids.

## Requirements

#### MODIFIED: Depth conversion is credited at a destination action, not a swipe
**Before:** Measured — the first swipe past the hook slide fires nothing. Every
caller of `reportDeepDiveProgress` sets `hasSwipedRef.current` first, so the
`GO_DEEPER_OPEN`/`DECK_OPENED` block at `TopicRow.tsx:333` is unreachable from a
swipe or a key press. No reader is counted as depth-converted by scrolling.
**After:** Unchanged behaviourally. The dead `GO_DEEPER_OPEN` emission is removed
and the boundary is pinned by a test that drives the real component, not the
server queue. Whether `DECK_OPENED` should fire again — and whether it should
convert — is the Open decision below.

## 17. Acceptance Criteria

```gherkin
Scenario: A single swipe is not a conversion  [already true — measured 2026-11-25]
  Given a fresh device session with no prior events
  When the reader swipes to fact slide 1 and leaves the deck
  Then no GO_DEEPER_OPEN event is queued from the carousel path
  And GET /api/telemetry/dcr does not count that device as depth-converted

Scenario: A key press is not a conversion  [already true — measured 2026-11-25]
  Given a fresh device session with no prior events
  When the reader presses ArrowRight once on the first deck
  Then the deck advances one slide
  And no DECK_OPENED or GO_DEEPER_OPEN event reaches the server

Scenario: Deck open is still measured once  [FAILS — the emission is dead code]
  Given the same swipe
  Then exactly one DECK_OPENED event is queued
  And the funnel stage go_deeper_open still increments for it
```

## Verification Script

1. Run `npm run measure:dcr`. It boots its **own** server on a private port with a
   temp `DATA_DIR`, because `activeSessions` and `depthConvertedSessions` are
   in-memory (`server/telemetryQueue.ts:297-299`) and TTL-swept (`:307-315`) — the
   shared dev server on :3000 cannot give a reproducible baseline.
2. Experiment 1 drives one real swipe on a fresh device; experiment 2 drives one
   real ArrowRight; experiment 3 posts each event type to a fresh device to
   establish what the server converts.
3. Observation: the deck moves a full slide (`scrollLeft 0 -> 390`) and
   `depthConvertedSessions` does not move.
4. Observation: the wire capture lists no `GO_DEEPER_OPEN`/`DECK_OPENED`.
5. Record the printed `DCR before`/`DCR after` lines in Measurements below, so the
   size of the claimed inflation is a number rather than a claim.
6. Automated gate: `npm test -- midDeckNotCounted` — the test must render the real
   `TopicRow` and assert the carousel path emits nothing. A test that posts into
   `enqueueTelemetryEvent` (the pattern in `tests/v1Alignment.test.ts:236`) cannot
   catch this class of bug, which is how the dead block survived the suite.

## Measurements

Two lines are appended here during implementation, in the exact form
`DCR before <n>.<n>` and `DCR after <n>.<n>`, using values returned by
`GET /api/telemetry/dcr`. They are deliberately not filled at plan time, because
the number has to come from a run of the code.

Baseline captured on `main` at `3f3695b`, before any e02 change, from the live
server on port 3000 — `totalActiveSessions=10`, `depthConvertedSessions=1`,
`dcrPercentage=10`. This is the pre-change state of a long-running dev process, so
it decays as sessions TTL out (`sweepSessions`, `telemetryQueue.ts:307-315`) and is
gone once the server restarts.

Measured on branch `measure/dcr-inflation` with `npm run measure:dcr` (isolated
server on :4123, temp `DATA_DIR`, headless Chromium, fresh device per run):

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

So the inflation this story exists to remove is worth 0.00 percentage points, and
the risk section's "metric cliff" cannot happen from this change.

## Open decision

Which of these is the story?

- **A — cleanup only:** delete the unreachable `recordGoDeeperOpen`/`DECK_OPENED`
  block, accept that no metric moves, and file the dead deck-open signal as a
  separate measurement bug.
- **B — restore the signal:** reorder the latch so a mid-deck advance emits
  `DECK_OPENED`, and simultaneously remove `DECK_OPENED` from the DCR conversion
  set so a swipe still does not convert. This changes the north-star definition on
  the server, which is a wider blast radius than a client subtraction.

The plan-time assumption that A and B were the same story is what the harness
disproved.

## Out of scope

- Removing `recordGoDeeperOpen` from the service (e02s01 relocates it).
- Changing `DECK_OPENED` semantics or the analytics stage mapping.
- Save and share paths, which legitimately convert today.

## Risks

- **Metric cliff: NO.** Measured at 0.00 → 0.00 (see Measurements). The beta
  announcement does not need to explain a drop caused by this story.
- **Silent restoration:** any later feature that re-uses `reportDeepDiveProgress`
  for a new signal could reintroduce it; task 2's boundary test is the guard.
- **Test-suite blind spot:** the existing suite exercises the server contract, so
  a client that never emits the event still passes. The new gate must be
  component-level or this class of bug returns.
