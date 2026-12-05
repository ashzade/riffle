# Story e07.1 — Held keys and IME composition stop driving the deck

**type:** dev
**risk:** P2
**context:** domain
**bcps:** 2
**spec:** `e07s01-deck-key-guard.md`
**tasks:** `e07s01-tasks.yaml`
**epic:** e07 · **delta:** MODIFIED · **depends_on:** none

## 1. Business narrative

The horizontal navigator — the window-level keydown handler at `src/components/FeedContainer.tsx:642-722`
(listener attached at `:721`), the file's only keydown listener — carries both the vertical/help keys and
the ArrowLeft/ArrowRight deck dispatch (`:672-693`, `nav.next()`/`nav.prev()` into the registered topic nav
map). It carries three input-model defects, all recorded in the epic's `input_model` block and all confirmed
in source:

1. **No `e.repeat` guard** — holding ArrowRight advances the deck as fast as the OS repeats the key,
   queueing advances past the topic-advance loader.
2. **No `e.isComposing` guard** — an IME composition session leaks into navigation and the deck moves
   mid-composition.
3. **The typing guard at `:645-647` lists `['input','textarea','select']` by tagName only** — missing
   `contenteditable`.

The guard returns before every branch, so the repeat and composing defects are live in the deck dispatch
too. This story ships the value on its own: a reader holding an arrow key or composing in an IME stops
moving the deck by accident.

Premise corrections carried from the slice (verified at HEAD):

- The epic's `input_model` anchors (`:647`/`:649`) are essentially right: the single window keydown handler
  spans `:642-722`, the typing guard is at `:645-647`, and the deck-moving dispatch is in the same handler
  at `:672-693`. `FeedContainer.tsx` is 1005 lines with exactly one keydown listener (`:721`) — there is no
  second navigator effect.
- The `input_model` note warns the guard must not be widened "into swallowing the keys the media viewer's
  scrub sliders legitimately need." Verified: the scrub slider (`RiffleMediaViewer.tsx:1127`, `role="slider"`
  div) has no keyboard path at HEAD — no tabIndex, no keydown handler. The contenteditable widening cannot
  reach it (a div is not an editable target), and the slider's own keyboard operability is out of scope for
  this epic: no exit criterion names it.
- The epic's `existing_state` claim that Save, share and the drawer "operate by pointer alone" does not hold
  at HEAD: all three are native buttons, keyboard-operable via Tab+Enter. The real gaps route to e07s02
  (focus restoration on close) and this story (deck advance under repeat/composition).

## 5. Zoom-out (module purpose, callers, contracts)

The module is the navigator effect inside `FeedContainer` — not a new module.

- **Purpose.** Translate window keydown events into deck and navigation movement — vertical topic movement,
  horizontal deck advance (ArrowLeft/ArrowRight), help-overlay shortcuts — guarded against typing targets.
- **Callers.** The window-level listener (`:721`); the handler reads `helpOverlayOpenRef`,
  `activeTopicIndexRef`, `horizontalNavMapRef`, `topicsLengthRef`. The nav map is registered per-topic by
  `TopicRow` (`onRegisterHorizontalNav`).
- **Contracts preserved.** (a) The typing guard returns before every branch — the new predicate joins that
  decision, it does not add a second gate. (b) The help-overlay branch (`:649-656`) is unchanged —
  Escape/ArrowLeft still close help. (c) The nav dispatch and loader skip stay as they are. (d) The touch
  paths `TopicRow`'s next/prev serve (pointer, keyboard, programmatic restore) are not rerouted — this story
  adds guards, it does not reroute (the epic constraint).

## 6. Constraints and alternative flows

- The decision is one exported pure predicate — `shouldHandleDeckNavKey(event, targetTag)` — so it is
  unit-testable without a DOM and cannot silently regress: the contract test fails on a re-introduced
  repeat leak, a composing leak, or a contenteditable gap.
- No new dependency. The predicate is ~10 lines of hand-written code in `FeedContainer.tsx` or a sibling
  module; the repo's hook convention (`src/hooks/`) is not needed for a pure predicate.
- Slopcheck: no external packages proposed — **[OK]** by absence.

## Requirements

- **R1 [ADDED].** Given a fresh exported predicate `shouldHandleDeckNavKey(event, targetTag)`, then it
  returns false when `event.repeat`, when `event.isComposing`, or when `targetTag` is
  input/textarea/select/contenteditable; true otherwise — and `tests/deckKeyboardInput.test.ts` covers
  every acceptance case against the predicate, each assertion proven to fail by re-introducing its defect
  on a scratch copy (the e01s01 negative-test discipline).
- **R2 [MODIFIED].** The navigator's typing guard routes the deck-key decision through the predicate.
  - *Before:* the guard at `FeedContainer.tsx:645-647` lists `['input','textarea','select']` by tagName and
    returns; repeat keydowns and composing keydowns reach the deck dispatch (`:672-693`) and move the deck.
  - *After:* the guard consults `shouldHandleDeckNavKey` once for all keys — held keys, composing keys, and
    contenteditable targets return before every branch, including the deck dispatch; the help-overlay
    branch, nav dispatch, and loader skip are unchanged.

## 17. Acceptance Criteria

AC1 is the hold case: a held ArrowRight/ArrowLeft advances exactly one slide per physical press — repeat
keydowns after the first are ignored (R1's repeat assertion, proven negative). AC2 is the composition case:
`isComposing=true` moves nothing and the composition completes undisturbed (R1's composing assertion).
AC3 is the contenteditable case: its keys are not swallowed and do not move the deck; the existing
input/textarea/select behavior is unchanged (R1's tag assertion). AC4 is the help-overlay invariant: the
`helpOverlayOpenRef` branch is unchanged. AC5 is the regression guard: the contract test fails on a
re-introduced repeat leak, a composing leak, or a contenteditable gap.

## Implementation Steps

1. Extract `shouldHandleDeckNavKey` as one exported pure predicate — false when `event.repeat`,
   `event.isComposing`, or `targetTag` in input/textarea/select/contenteditable; true otherwise — and wire
   it into the typing guard at `:645-647`, which already returns before every branch. Ship
   `tests/deckKeyboardInput.test.ts` covering every acceptance case, each assertion proven to fail by
   re-introducing its defect on a scratch copy.
   → verify: `bash -c 'test -f tests/deckKeyboardInput.test.ts && grep -q "isComposing" src/components/FeedContainer.tsx && grep -q "contenteditable" src/components/FeedContainer.tsx && npm run typecheck && DATA_DIR=/tmp/riffle-test-data LOG_DIR=/tmp/riffle-test-logs node --import tsx --test tests/deckKeyboardInput.test.ts'`
2. Full suite green with the guard in place — no behavioral regression on the touch paths the same handlers
   serve. `npm test`, `npm run lint`, `npm run typecheck` all green.
   → verify: `bash -c 'npm test >/tmp/e07s01.tests.log 2>&1 && grep -qE "fail 0" /tmp/e07s01.tests.log && npm run lint'`

## Verification Script (Step-by-Step)

1. `npm run dev`, open the feed, open a deck.
2. Hold ArrowRight: the deck advances exactly one slide; holding does not queue further advances past the
   topic-advance loader.
3. With an IME active (any language input method), start a composition in a text field: the deck does not
   move; the composition completes undisturbed.
4. Set `contenteditable` on a focused element via DevTools (the repo has none today) and press ArrowRight:
   the deck does not move and the key reaches the element.
5. Press `?` or `h` to open help, then Escape and ArrowLeft: help still closes as before.
6. `npm test` and `npm run a11y:audit` still exit 0.

## Out of scope

- The media scrub slider's keyboard operability (`RiffleMediaViewer.tsx:1127`) — recorded in the epic's
  `out_of_scope`; no exit criterion names it.
- Focus restoration on overlay close (e07s02), deck-open modality telemetry (e07s03).

## Risks

- **The predicate could over-match.** If contenteditable widening swallows keys a future editable surface
  legitimately needs, the contract test's tag assertions catch it — but only for the targets tested. Detect
  early by grepping for contenteditable in `src/` before editing (none today; the guard is defensive).
- **The hold case is OS-timing dependent in manual checks.** The contract test (unit-level, on the
  predicate) is the real guard, not the eyeball pass in the verification script.
- **A second keydown listener could appear in a future refactor and bypass the predicate.** The contract
  test pins the predicate, not the handler wiring — the handler-wiring grep in step 1's verify is the
  interim guard.

## Status

- status: pending execution — planning complete; tasks 1–2 pending in the e45s06 ledger
- next: kickoff-branch, then develop-tdd (story e07s01 of epic e07)