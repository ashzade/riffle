# Story e02.1 — Dive deeper is the moment DCR measures

**type:** feat
**risk:** P1
**context:** domain
**bcps:** 2
**spec:** `e02s01-dive-deeper-fires-dcr.md`
**tasks:** `e02s01-tasks.yaml`

## 1. Business narrative

The beta announcement's north-star number is Depth Conversion Rate, and
`SCOPE_LATEST.yaml` line 65 states the criterion plainly:

> GET /api/telemetry/dcr reflects dive_deeper events fired from the summary footer.

The footer control exists (`SummaryCard.tsx:111`), it works (it appends the next
chapter via `App.tsx:954`), and the server already credits the event class
(`server/telemetryQueue.ts:336-345`). The one missing link is that the click path
enqueues nothing. The metric is therefore named after an action nobody measures,
and DCR currently reports depth conversion that comes from swiping only.

## 5. Solution and main flow

Emit `GO_DEEPER_OPEN` from the handler that already owns the intent, at the point
where the next chapter has demonstrably been consumed into the deck.

1. Reader taps **Dive deeper** → `onKeepReading` → `handleKeepReading(topicId)`.
2. Guard at `App.tsx:957` returns early while a fetch is in flight or `hasMore` is false.
3. `fetchTopicChapters` resolves with chapters.
4. Cards are appended; `keepReading` state advances (`App.tsx:1024-1026`).
5. **New:** `telemetryService.recordGoDeeperOpen(firstNewCardId, canonicalTopicId)`
   is called once, after step 4.
6. The event reaches `enqueueTelemetryEvent`, which adds the device to
   `depthConvertedSessions` (`server/telemetryQueue.ts:344`).
7. `GET /api/telemetry/dcr` reports one more converted session.

**Reason for depth (Decision 1B):** depth is credited when a chapter actually
arrives, not when the button is pressed. A tap whose fetch fails
(`App.tsx:969-982`, "Could not load next chapter. Tap to retry.") or returns zero
chapters (`App.tsx:984-990`) adds no depth, so counting it would measure the
control rather than the conversion. This deliberately trades click-fidelity for
metric integrity: the scope sentence says "fired", and this fires on success.

## 6. Constraints and alternative flows

- Telemetry lives in `App.tsx`, not in `SummaryCard` markup. The card is presentational
  and is rendered at three breakpoints; putting the call there risks double-fire.
- `recordGoDeeperOpen(cardId, topicId?, extra?)` is the existing service method
  (`src/services/telemetryService.ts:508`). No new event type, no new endpoint.
- Retry path: a failed tap counts zero; the later successful retry counts one.
- Dedupe: `feedService.ts:731` keeps an in-memory `reportedEvents` set; the event
  payload must stay distinct per tap so a genuine second dive is not suppressed.
- Alternative flow considered and rejected: firing on click (see Decision 1B above).

## Landing protocol — A-atomic, agreed 2026-11-25

This story and e02s02 mutate one emission in opposite directions and must land in the
same branch. `src/components/TopicRow.tsx:335` is today the only caller of
`recordGoDeeperOpen`, and it is reachable only from the media-report advance. Task 1 of
this story adds the `App.tsx` caller; task 5 of e02s02 removes the `TopicRow.tsx` caller.

- Sequential landing is rejected in both directions. e02s01 first leaves two producers, so
  one deliberate dive deeper queues `GO_DEEPER_OPEN` twice and converts the same device
  twice — the double-count class this epic exists to close. e02s02 first leaves zero
  producers, so the event DCR is named after emits nothing until e02s01 ships.
- The enforceable gate is that exactly one `.tsx` file calls `recordGoDeeperOpen`, and it
  is `src/App.tsx`. This holds for no state on `main` and for neither half-landed state,
  so it is checked in both stories' `verify` lines and cannot be satisfied by accident.
- A count-only invariant is not enough: one call site is true today, with the call in the
  wrong file. The gate names the file.

## Requirements

#### MODIFIED: Dive deeper is credited as a depth conversion
**Before:** The summary-footer dive deeper control performs its work (fetches and
appends the next chapter) and emits no telemetry event, so no dive deeper action
from the footer reaches DCR.
**After:** Each successful dive deeper — one that appends at least one chapter —
queues exactly one `GO_DEEPER_OPEN` for the device, and `GET /api/telemetry/dcr`
reports it in `depthConvertedSessions`.

#### ADDED: Failed and empty dive deeper fetches are not conversions
A dive deeper whose fetch fails, or which returns zero chapters, queues no
`GO_DEEPER_OPEN` and moves no device into `depthConvertedSessions`.

## 17. Acceptance Criteria

```gherkin
Scenario: A successful dive deeper converts the session
  Given a topic whose server-reported chaptersRemaining is greater than zero
  When the reader taps Dive deeper in the summary footer
  And the chapters fetch appends at least one card
  Then exactly one GO_DEEPER_OPEN event is queued for that device
  And GET /api/telemetry/dcr reports one more depthConvertedSessions than before

Scenario: A failed fetch does not convert
  Given the same topic
  When the reader taps Dive deeper
  And the chapters fetch fails
  Then no GO_DEEPER_OPEN event is queued
  And depthConvertedSessions is unchanged

Scenario: Only the footer produces GO_DEEPER_OPEN  [FAILS — TopicRow.tsx:335 is the only caller today]
  Given this story and e02s02 have both landed on the same branch
  When src/ is searched for callers of recordGoDeeperOpen
  Then src/App.tsx is the only .tsx caller
  And src/components/TopicRow.tsx contains no such call

Scenario: A tapped control cannot double-count while loading
  Given a dive deeper fetch is already in flight
  When the reader taps Dive deeper again
  Then the early return at App.tsx:957 prevents a second fetch
  And no second GO_DEEPER_OPEN event is queued
```

## Verification Script

1. Use the dev server on port **3000** (`npm run dev` is `tsx server.ts`, which
   listens on 3000 in dev per `server.ts:275`). One is already running on this
   machine; `curl -s localhost:3000/` returning 200 means reuse it rather than
   starting a second instance that would fail with `EADDRINUSE`.
2. Open the feed and swipe to a topic's summary card that shows **Dive deeper**.
3. Note the baseline: `curl -s localhost:3000/api/telemetry/dcr | jq .`
4. Tap **Dive deeper**, then re-run step 3.
5. Observation: `depthConvertedSessions` is one higher, and the Network tab shows
   one `GO_DEEPER_OPEN` in the telemetry flush.
6. Observation: tapping again during the loading state issues no second event.
7. Automated gate: `npm test -- diveDeeperDcr`

## Out of scope

- Changing what DCR counts for other event classes (e02s02 owns the mid-deck case).
- `GO_DEEPER_COMPLETE`; only the open event is required by the criterion.
- Source/citation events (e02s03, Decision 2B).

## Risks

- **Undercount versus the old inflation:** success-gated conversion will report a
  lower number than a click-gated one. Detect early by recording the DCR delta in
  e02s02's measurement step rather than assuming it.
- **Placement drift:** inserting the call before the early return re-introduces
  counting failed taps; the guard test in task 3 is what catches that.
