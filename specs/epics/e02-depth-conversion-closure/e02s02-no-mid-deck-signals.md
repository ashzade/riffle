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

`reportDeepDiveProgress` (`src/components/TopicRow.tsx:330`) fires
`recordGoDeeperOpen` the first time the carousel index exceeds zero. That handler
is reached from the scroll handler (line 409) and from both keyboard advance paths
(lines 519 and 553). Index 1 is the **first fact slide** — the reader has swiped
once past the hook. `server/telemetryQueue.ts:337` then adds that device to
`depthConvertedSessions`. So a single swipe converts a session, which is exactly
the behaviour the epic exists to remove.

## 5. Solution and main flow

Delete the premature emission and leave the correct event in place.

1. `reportDeepDiveProgress` keeps its `DECK_OPENED` emission, which is the honest
   event for "reader started going through the deck" and which already fires there.
2. Remove the `recordGoDeeperOpen` call from that function.
3. `recordGoDeeperOpen` itself stays in `telemetryService` — e02s01 moves it to the
   footer path, it is not deleted.
4. Pin the new boundary with a test so a future refactor cannot silently restore it.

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
**Before:** The first swipe past the hook slide fires `GO_DEEPER_OPEN`, so every
reader who views one fact slide is counted as depth-converted.
**After:** Swiping into the deck fires `DECK_OPENED` only. No mid-deck position
credits depth conversion; conversion arrives from footer dive deeper (e02s01),
deck completion, save, or share.

## 17. Acceptance Criteria

```gherkin
Scenario: A single swipe is not a conversion
  Given a fresh device session with no prior events
  When the reader swipes to fact slide 1 and leaves the deck
  Then no GO_DEEPER_OPEN event is queued from the carousel path
  And GET /api/telemetry/dcr does not count that device as depth-converted

Scenario: Deck open is still measured once
  Given the same swipe
  Then exactly one DECK_OPENED event is queued
  And the funnel stage go_deeper_open still increments for it

Scenario: The footer path is unaffected by this removal
  Given the reader taps Dive deeper and a chapter arrives
  Then GO_DEEPER_OPEN is queued from App.tsx, not from TopicRow.tsx
```

## Verification Script

1. Use the dev server already listening on port **3000** (`npm run dev` is
   `tsx server.ts`; dev listens on 3000 per `server.ts:275`). Do not restart it
   before recording the *before* number: `activeSessions` and
   `depthConvertedSessions` are in-memory (`server/telemetryQueue.ts:297-299`), so
   a restart wipes the very baseline being measured.
2. Open a deck on a device with no prior events, or accept the live totals and
   measure the delta rather than the absolute.
3. Swipe once from the hook to the first fact slide.
4. `curl -s localhost:3000/api/telemetry/dcr | jq .`
5. Observation: `depthConvertedSessions` did not move.
6. Observation: the funnel still shows the deck open (`DECK_OPENED`).
7. Record the measured rate in the Measurements section below, before and after,
   so the size of the inflation is a number rather than a claim.
8. Automated gate: `npm test -- midDeckNotCounted`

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

## Out of scope

- Removing `recordGoDeeperOpen` from the service (e02s01 relocates it).
- Changing `DECK_OPENED` semantics or the analytics stage mapping.
- Save and share paths, which legitimately convert today.

## Risks

- **Metric cliff:** reported DCR will drop sharply once this lands. That is the
  correction, not a regression; the Measurements section is the evidence that
  explains the drop to anyone reading the beta numbers.
- **Silent restoration:** any later feature that re-uses `reportDeepDiveProgress`
  for a new signal could reintroduce it; task 2's boundary test is the guard.
