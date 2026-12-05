# Story e07.3 — Deck-open telemetry names the input modality, and the DCR consequence is decided

**type:** dev
**risk:** P2
**context:** domain
**bcps:** 2
**spec:** `e07s03-deck-open-modality.md`
**tasks:** `e07s03-tasks.yaml`
**epic:** e07 · **delta:** MODIFIED · **depends_on:** e07s02

## 1. Business narrative

Deck-open telemetry cannot see the keyboard path. `DeckOpenTrigger`
(`src/services/telemetryService.ts:186`) is `'swipe' | 'button' | 'report' | 'restore'`, and
`shouldRecordDeckOpen` (`:188-190`) returns `trigger === 'swipe'` only — the 2026-11-25 decision
(decision (ii), recorded in the doc comment at `:180-185`) excluded the next-arrow, the media-report
advance and a programmatic restore because they "move the carousel *for* the reader instead of being a
depth choice *by* them". Keyboard ArrowRight routes through `handleFooterNextFact`
(`TopicRow.tsx:531-534`, source comment: "'button' covers both non-swipe advance paths") into
`reportDeepDiveProgress(nextIdx, 'button')` (`:340-350`, gated by `shouldRecordDeckOpen` before
`telemetryQueue.recordDeckOpened`). So a reader who advances the deck entirely by keyboard is invisible to
DCR.

`tests/diveDeeperDcr.test.ts` pins the four-value contract and will fail on the change — correctly: it is
the thing that must be consciously renegotiated, not edited to match whatever the implementation lands on.

depends_on e07s02 for sequencing, not logic: both stories edit the keyboard-decision path (s02 adds the
overlay routing guard, this story the modality routing), and a call-site routing change touches the same
`:672-693` region — serializing keeps the two edits from contending. Recommended order s01 → s02 → s03.

### Decision before code (the epic constraint)

Per the epic constraint, the DCR meaning is decided here, before code. **'keyboard' joins DeckOpenTrigger
and `shouldRecordDeckOpen('keyboard')` returns TRUE.** Rationale: the 2026-11-25 exclusion rationale — the
app moves the carousel *for* the reader — does not apply to a keypress the reader initiated; it is a
deliberate act, the same class as a swipe. Counting it is also what makes ADR-0001 obligation 9's stated
purpose ("disprove equivalence with data") achievable: keyboard-versus-pointer deck-open rates become
comparable. The alternative (treat keyboard like the button) leaves the keyboard path invisible as a
choice, which the epic records as unmetting obligation 9.

**DCR consequence, documented:** DCR rises when keyboard parity ships — the rise is attributable to the
modality becoming countable, not to a behavior change. The story and the renegotiated test carry this note
so the metric owner is not surprised, and the pinned test is renegotiated in the same commit as the enum
change, with the decision reference in a test comment.

Premise corrections carried from the slice (verified at HEAD):

- The epic cites `shouldRecordDeckOpen` at `telemetryService.ts:189` and the decision comment at
  `:179-184`; at HEAD the function is at `:188-190` and the decision doc comment at `:180-185`, with the
  `DeckOpenTrigger` type at `:186`. One-to-two line drift; the semantics the epic describes are unchanged.
- The epic's `TopicRow` anchor `:531-532` (the "'button' covers both non-swipe advance paths" comment) is
  verified at `:531-533`; the `reportDeepDiveProgress` call is at `:534`, the callback definition at
  `:340`, and the nav-map registration (`onRegisterHorizontalNav`) at `:538-540`.
- The epic's `existing_state` places the feed navigator at `FeedContainer.tsx:647`; at HEAD the single
  window keydown handler spans `:642-722` and the deck dispatch sits at `:672-693` inside it — there is no
  second navigator effect (same correction as e07s01; recorded once more here for per-capsule
  traceability).

## 5. Zoom-out (module purpose, callers, contracts)

The modules are existing; the change is semantic, not structural.

- **Purpose.** `src/services/telemetryService.ts` owns the deck-open contract — which advancement paths
  count as a reader's depth choice, and the trigger vocabulary that names them.
- **Callers.** `reportDeepDiveProgress` (`TopicRow.tsx:340-350`) gated by `shouldRecordDeckOpen` before
  `telemetryQueue.recordDeckOpened`; the nav-map registration (`onRegisterHorizontalNav`,
  `TopicRow.tsx:538-540`) is the keyboard/pointer entry into the same path.
- **Contracts preserved.** (a) The four existing trigger values keep their 2026-11-25 meaning — 'swipe'
  counts, 'button'/'report'/'restore' do not. (b) Pointer and programmatic advancement are unchanged (the
  epic constraint — `TopicRow`'s next/prev are shared by pointer, keyboard and programmatic restore).
  (c) The pinned test is renegotiated in the same commit as the enum, never edited to match a later
  implementation.

## 6. Constraints and alternative flows

- The routing mechanism — nav-map signature change, callback parameter, or ref channel — is the execution
  session's choice; the contract is that the keyboard path records 'keyboard' and the pointer-button,
  report, restore and swipe paths keep theirs.
- The routing is untested at HEAD (`tests/diveDeeperDcr.test.ts` tests the service, not the nav-map path)
  — the story ships `tests/deckOpenModality.test.ts` pinning the modality through the nav-map path, shape
  per the e09 source-level contract pattern plus whatever pure seam the execution extracts.
- No new dependency. Slopcheck: no external packages proposed — **[OK]** by absence.

## Requirements

- **R1 [MODIFIED].** The deck-open trigger vocabulary names the keyboard modality.
  - *Before:* `DeckOpenTrigger` (`telemetryService.ts:186`) is
    `'swipe' | 'button' | 'report' | 'restore'`; `shouldRecordDeckOpen` (`:188-190`) returns
    `trigger === 'swipe'` only — keyboard advancement is recorded as 'button' and does not count as a deck
    open.
  - *After:* `'keyboard'` joins the enum; `shouldRecordDeckOpen('keyboard')` is true; `'swipe'` stays
    true; `'button'`, `'report'`, `'restore'` stay false — the 2026-11-25 semantics for the existing four
    values are unchanged. The decision comment at `:180-185` records the revision.
- **R2 [MODIFIED].** The keyboard advance path carries its modality through to the record.
  - *Before:* keyboard ArrowRight routes through `handleFooterNextFact` (`TopicRow.tsx:531-534`) into
    `reportDeepDiveProgress(nextIdx, 'button')` — the keyboard path is indistinguishable from a
    pointer-button advance, and (gated by `shouldRecordDeckOpen`) invisible to DCR.
  - *After:* the keyboard advance records 'keyboard'; a pointer-button advance still names 'button'; a
    swipe still names 'swipe'. A code comment next to the routing records the DCR consequence for the
    metric owner.
- **R3 [MODIFIED].** The pinned contract test is renegotiated with the change.
  - *Before:* `tests/diveDeeperDcr.test.ts` pins the four-value contract ('swipe' counts;
    'button'/'report'/'restore' do not).
  - *After:* the test is renegotiated in the same commit as the enum — keyboard trigger counts as a deck
    open, the four original values keep their meaning — with the decision reference (2026-12-05, e07s03)
    plus the DCR-consequence note in a test comment, and the suite is green.
- **R4 [ADDED].** Given `tests/deckOpenModality.test.ts`, then it pins that a keyboard advance records
  'keyboard' and the other modalities keep theirs — the nav-map path the service test does not cover.

## 17. Acceptance Criteria

AC1 is R1 (the enum and `shouldRecordDeckOpen` semantics, the existing four values unchanged). AC2 is R2
(a keyboard deck advance names 'keyboard'; pointer-button, swipe keep theirs). AC3 is R3 (the pinned test
renegotiated in the same change, decision reference in a test comment, suite green). AC4 is the documented
consequence (DCR rises when keyboard parity ships — attributable to modality becoming countable, not to a
behavior change — carried in the story and the test). AC5 is R4 plus the epic constraint (pointer and
programmatic advancement unchanged).

## Implementation Steps

1. Enum and contract, renegotiated together: 'keyboard' joins `DeckOpenTrigger`; `shouldRecordDeckOpen`
   accepts it; `tests/diveDeeperDcr.test.ts` is renegotiated in the same commit — keyboard trigger counts
   as a deck open, the four original values keep their meaning, and the decision reference (2026-12-05,
   e07s03) plus the DCR-consequence note land in a test comment. The 2026-11-25 decision comment at
   `telemetryService.ts:180-185` is updated to record the revision.
   → verify: `bash -c 'grep -qE "DeckOpenTrigger = .*keyboard" src/services/telemetryService.ts && npm run typecheck && DATA_DIR=/tmp/riffle-test-data LOG_DIR=/tmp/riffle-test-logs node --import tsx --test tests/diveDeeperDcr.test.ts'`
2. Route the modality: the keyboard advance path carries 'keyboard' through the nav map into
   `reportDeepDiveProgress`, so the deck-open record names the modality; ship
   `tests/deckOpenModality.test.ts` pinning the modality through the nav-map path.
   → verify: `bash -c 'test -f tests/deckOpenModality.test.ts && npm run typecheck && DATA_DIR=/tmp/riffle-test-data LOG_DIR=/tmp/riffle-test-logs node --import tsx --test tests/deckOpenModality.test.ts'`
3. Full suite green with the metric semantics changed — every deck-open record names its modality, the
   pinned test reflects the renegotiated contract, and no touch-path regression.
   → verify: `bash -c 'npm test >/tmp/e07s03.tests.log 2>&1 && grep -qE "fail 0" /tmp/e07s03.tests.log && npm run lint'`

## Verification Script (Step-by-Step)

1. `npm test` — the renegotiated `diveDeeperDcr` test and the new `deckOpenModality` test are green.
2. With a telemetry sink enabled (LOG_DIR or the dev telemetry viewer), advance a deck by keyboard: the
   deck-open record names 'keyboard'.
3. Advance by pointer-button and by swipe: the records still name 'button' and 'swipe'.
4. Confirm the DCR note: the test comment carries the 2026-12-05 decision reference and the "DCR rises —
   modality becomes countable" note.
5. `npm run a11y:audit` still exits 0 (this story changes no contrast or geometry).

## Out of scope

- The other three trigger values' semantics ('button'/'report'/'restore' stay uncounted — the 2026-11-25
  decision stands for them).
- Any dashboard or metric-owner migration beyond the documented consequence note.
- The media scrub slider (epic `out_of_scope`) and overlay focus containment (e07s02).

## Risks

- **The pinned test is the renegotiation point:** editing it to match a later implementation instead of
  the decision would silently widen or narrow DCR. The decision reference in the test comment is the
  audit trail — detect by reading the comment at review time.
- **The routing mechanism is the execution session's choice** — a nav-map signature change touches every
  registration site; a ref channel could go stale. Detect early: `deckOpenModality.test.ts` pins the
  modality through the actual path, and the suite's existing deck-navigation tests catch a stale channel.
- **DCR's rise could be misread as a behavior change** by the metric owner. The consequence is documented
  in the story and the test comment; the note must survive into the renegotiated test, not only this spec.
- **Keyboard advancement is currently invisible** — there is no baseline "keyboard deck-open" number to
  compare against; the first post-ship measurement is the baseline. Recorded so the metric owner is not
  surprised by the absence of a trend line.

## Status

- status: pending execution — planning complete; the DCR decision is recorded above (2026-12-05, this
  story) and must be re-stated in the renegotiated test's comment
- next: kickoff-branch after e07s02 lands (depends_on e07s02 — sequencing only; both stories edit the
  keyboard-decision path)