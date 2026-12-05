# Story e07.2 — Overlays keep the focus they claim, and hand it back

**type:** dev
**risk:** P2
**context:** domain
**bcps:** 4
**spec:** `e07s02-focus-containment.md`
**tasks:** `e07s02-tasks.yaml`
**epic:** e07 · **delta:** MODIFIED · **depends_on:** e07s01

## 1. Business narrative

Three overlays declare `role="dialog"` / `aria-modal="true"` — the help overlay
(`FeedContainer.tsx:942`), `SavedDrawer` (`:39`), and the viewer image modal
(`RiffleMediaViewer.tsx:1369`) — and a repo-wide grep for `inert|focusTrap|trapFocus` over `src/` returns
0 hits. `aria-modal` is currently a promise nothing keeps: 2.4.3 Focus Order and 2.1.2 Keyboard cannot be
claimed for those overlays as they stand. The concrete gaps:

1. **No focus trap** — Tab cycles out of every overlay into the feed behind.
2. **No background inert** — behind content stays focusable, pointable, and screen-reader reachable.
3. **Focus restoration on close is missing where it matters** — `SavedDrawer` focuses its close button on
   open (`:28`) and Escape closes it, but focus never returns to the trigger; the viewer modal's Escape
   handler (`:397-407`, window capture) closes without restoring focus to the poster that opened it
   (poster: `role="button"` tabIndex=0 at `:1277-1278`); the help overlay neither moves focus in on open
   (it opens via ?/h keypress) nor restores on close.
4. **Input routing** — the navigator's guard (`:645-647`, as modified by e07s01) knows only the
   help-overlay ref, and the deck dispatch (`:672-693`) has no overlay-open check, so ArrowLeft/Right while
   the drawer or image modal is open still advances the deck behind the overlay (the modal's capture
   handler stops propagation only for Escape).
5. **Menus lose focus on activation** — `CardMoreMenu` loses focus when a menuitem is activated (menu
   unmounts, no restore to trigger); `CardOverflowMenu` restores on Escape (`:117-124`) but not after item
   activation.

The trap is built once — a single hook, the repo's only focus-containment seam, mirroring the e09
reduced-motion seam pattern — and applied to all three overlays.

Premise corrections carried from the slice (verified at HEAD):

- The epic's `focus_containment` block cites "SavedDrawer.tsx:28" as a focus restoration site; `:28` is
  focus-on-open (`closeRef.focus()` when the drawer opens). The drawer has no restore-on-close path, and
  `CardOverflowMenu` restores only on Escape — the drawer and activation restore paths in this story are
  new.
- The epic's `existing_state` claim that save/share/drawer "operate by pointer alone" does not hold (see
  e07s01 premise_corrections): all three are native buttons. Exit criterion 1's remaining gap is
  restoration on close, which lands here.
- The epic's viewer anchors drifted (re-verified against the working tree): the modal Escape handler is at
  `:397-407` (epic cites `:398`), the poster keydown at `:1296` (epic cites `:1285`), the poster
  role/tabIndex at `:1277-1278` (epic cites `:1267`); the modal dialog is at `:1369` (epic cites `:1358`)
  and the help overlay dialog at `:942` (epic cites `:945`). `SavedDrawer.tsx:39` is unchanged.

## 5. Zoom-out (module purpose, callers, contracts)

The seam is new; the overlays it touches are not.

- **Purpose.** `src/hooks/useFocusTrap.ts` answers one question — *how does focus stay inside an open
  overlay and come back where it came from?* — in one place, the repo's only focus-containment seam,
  following the e09 `useReducedMotion.ts` pattern (`src/hooks/` convention).
- **Callers.** The three aria-modal overlays — help overlay (`FeedContainer.tsx`), `SavedDrawer`, viewer
  image modal (`RiffleMediaViewer.tsx`) — plus the menu restore paths in `CardMoreMenu` and
  `CardOverflowMenu`, and the navigator's overlay-open routing.
- **Contracts preserved.** (a) Each overlay's existing close paths (Escape handlers, scrim, close button)
  keep closing — the seam adds deactivation and restoration around them, never replaces them. (b) The
  help-overlay navigator branch is unchanged (e07s01's predicate governs deck keys; the overlay routing
  extends the same decision once). (c) One seam, three consumers — no per-overlay trap re-implementation
  (the contract test pins this). (d) Touch/pointer paths are not rerouted (the epic constraint).

## 6. Constraints and alternative flows

- The focus-cycling decision (next/prev focusable index within the container) is an exported pure
  predicate, unit-testable without a DOM — the e07s01 predicate pattern applied to Tab routing.
- Background inert is set on a named background element while the trap is active; the element to name is
  per-overlay (the feed root, the app root) — recorded as an execution decision, the contract is:
  background is not focusable, not pointable, hidden from the a11y tree while an overlay is open.
- The drawer trigger lives in `App.tsx` (`:1412`) and the drawer state in App; the viewer modal state is
  in `RiffleMediaViewer` — the overlay-open signal for the navigator routes through the existing
  App-to-FeedContainer command/ref channel or a callback prop the viewer already has (execution session's
  choice; the contract is: no deck movement while any overlay is open).
- No new dependency. The seam is hand-written code following `useLayoutMode.ts` and `useReducedMotion.ts`
  conventions. Slopcheck: no external packages proposed — **[OK]** by absence.

## Requirements

- **R1 [ADDED].** Given a fresh module `src/hooks/useFocusTrap.ts`, then it (a) moves focus into its
  container on activation, (b) traps Tab/Shift+Tab within it, (c) sets inert on a named background element
  while active, and (d) restores focus to a supplied target element on deactivation — and the
  focus-cycling decision is an exported pure predicate unit-testable without a DOM.
- **R2 [MODIFIED].** The three aria-modal overlays route through the seam.
  - *Before:* `aria-modal="true"` is declared by the help overlay (`FeedContainer.tsx:942`), `SavedDrawer`
    (`:39`), and the viewer image modal (`RiffleMediaViewer.tsx:1369`) with no trap, no background inert,
    and no focus restoration on close (`SavedDrawer:28` is focus-on-open only; the viewer modal's Escape at
    `:397-407` closes without restoring; the help overlay neither moves focus in nor restores).
  - *After:* each overlay consults the one seam; each existing close path (Escape, scrim, close button)
    triggers deactivation and focus restoration — drawer to its trigger (`App.tsx:1412`), image modal to
    the poster (`:1277-1278`), help overlay to the element focused before it opened (captured at open; the
    opener is a keypress, documented in a code comment).
- **R3 [MODIFIED].** The navigator stops driving the deck behind an open overlay.
  - *Before:* the deck dispatch (`:672-693`) has no overlay-open check; ArrowLeft/Right while the drawer or
    image modal is open advances the deck behind the overlay (the modal's capture handler stops propagation
    only for Escape).
  - *After:* the deck-key decision (e07s01's `shouldHandleDeckNavKey` or the `helpOverlayOpenRef` pattern —
    execution session's choice) knows when the drawer or image modal is open and skips deck navigation
    then; the help-overlay branch is unchanged.
- **R4 [MODIFIED].** The menus restore focus after activation.
  - *Before:* `CardMoreMenu` loses focus when a menuitem is activated (menu unmounts, no restore to
    trigger); `CardOverflowMenu` restores on Escape (`:117-124`) but not after item activation.
  - *After:* both menus restore focus to their trigger when a menuitem is activated (menu unmount), not
    only on Escape.
- **R5 [ADDED].** Given `tests/focusContainment.test.ts`, then it fails if the trap is removed from any
  overlay, if inert is dropped, or if a close path regresses to losing focus — and it pins that
  `useFocusTrap` is the only focus-containment seam (one hook, three consumers, no per-overlay trap
  re-implementation). Each assertion is proven by re-introducing its defect on a scratch copy (the e01s01
  negative-test discipline).

## 17. Acceptance Criteria

AC1 is R1+R2 (with the drawer, help overlay, or image modal open, Tab/Shift+Tab cycles only within the
overlay and the background is inert — not focusable, not pointable, hidden from the a11y tree). AC2 is R2's
restoration (each overlay returns focus to the control that opened it; `CardMoreMenu` and `CardOverflowMenu`
to their trigger after activation). AC3 is R3 (ArrowLeft/Right do not advance the deck behind the drawer or
image modal; the help-overlay branch unchanged). AC4 is the seam invariant (one hook applied to all three,
no per-overlay re-decision of containment). AC5 is R5 (the contract test fails on a removed trap, dropped
inert, or regressed close path, and pins the single seam).

## Implementation Steps

1. Build the seam at `src/hooks/useFocusTrap.ts` — activation focus-in, Tab/Shift+Tab cycling, background
   inert, deactivation restoration — with the focus-cycling decision as an exported pure predicate.
   → verify: `bash -c 'test -f src/hooks/useFocusTrap.ts && grep -q "inert" src/hooks/useFocusTrap.ts && npm run typecheck'`
2. Apply the seam to the three aria-modal overlays — help overlay (`FeedContainer.tsx:942`), `SavedDrawer`
   (`:39`), viewer image modal (`RiffleMediaViewer.tsx:1369`) — with each overlay's existing close path
   triggering deactivation and focus restoration.
   → verify: `bash -c 'grep -q "useFocusTrap" src/components/FeedContainer.tsx && grep -q "useFocusTrap" src/components/SavedDrawer.tsx && grep -q "useFocusTrap" src/components/media/RiffleMediaViewer.tsx && npm run typecheck'`
3. Close the routing gap and the menu focus gaps — the navigator skips deck navigation while the drawer or
   image modal is open; `CardMoreMenu` and `CardOverflowMenu` restore focus to their trigger on menuitem
   activation.
   → verify: `bash -c 'test -f tests/focusContainment.test.ts && DATA_DIR=/tmp/riffle-test-data LOG_DIR=/tmp/riffle-test-logs node --import tsx --test tests/focusContainment.test.ts'`
4. Pin the seam with the contract test's negative discipline (e01s01): prove each assertion fails by
   removing the seam from one overlay on a scratch copy, and pin the single-seam invariant. Full suite
   green.
   → verify: `bash -c 'npm test >/tmp/e07s02.tests.log 2>&1 && grep -qE "fail 0" /tmp/e07s02.tests.log && npm run lint'`

## Verification Script (Step-by-Step)

1. `npm run dev`, open the feed.
2. Open the saved drawer (the trigger in the app header): focus lands inside the drawer; Tab/Shift+Tab
   cycles within it; the feed behind is not reachable by Tab and not pointable.
3. Press Escape (or the close button): the drawer closes and focus returns to the trigger.
4. Open the viewer image modal from a poster: focus lands inside the modal; Tab cycles within it; Escape
   closes and focus returns to the poster.
5. Press `?` to open the help overlay: focus moves into it; Tab cycles within it; Escape closes and focus
   returns to the element focused before it opened.
6. With the drawer open, press ArrowRight: the deck behind does not move.
7. Open the card more-menu, activate a menuitem with Enter: focus returns to the menu trigger.
8. `npm test` and `npm run a11y:audit` still exit 0.

## Out of scope

- The media scrub slider's keyboard operability (`RiffleMediaViewer.tsx:1127`) — the epic's
  `out_of_scope` block.
- Deck-open modality telemetry (e07s03).
- Removing `aria-modal` where a trap is not applied — the epic's honest-options decision (a real trap plus
  background inert, or removing a claim the code does not make) is resolved by applying the trap to all
  three declared overlays; no claim is removed.

## Risks

- **The inert target is per-overlay** and the app root structure is not uniform — naming the wrong
  background element would leave the feed reachable. Detect early: the contract test's inert assertion
  fails if the background stays focusable.
- **The overlay-open signal for the navigator crosses component boundaries** (App → FeedContainer, viewer →
  FeedContainer) — a stale signal could skip deck navigation when no overlay is open. Detect early: the
  verification script's step 6 plus the suite's existing deck-navigation tests.
- **Focus restoration targets captured at open** (the help overlay's last-focused element) depend on the
  opener being a keypress — if a future refactor opens help via a control, the capture target changes; the
  code comment records the assumption.
- **The seam touches three overlays with different close paths** — a partial application (two of three)
  would pass per-file greps but fail the single-seam contract; step 4's negative discipline is the guard.

## Status

- status: pending execution — planning complete; tasks 1–4 pending in the e45s06 ledger
- next: kickoff-branch after e07s01 lands (depends_on e07s01 — both stories edit the keyboard-decision
  path; serializing keeps the two edits from contending)