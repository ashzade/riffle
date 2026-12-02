# BUG-2026-12-01T16-00-00Z — the gate never grades below-the-fold surfaces on mobile

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `scripts/lib/a11y-audit-run.mjs` (drive phase, required-surface check), `scripts/lib/a11y-contrast-page.js`
**Status:** fixed — the drive phase now moves the axis the page answers, targets are scoped per viewport, and a surface promised but not graded fails the run
**Story:** e05s02 (found), fix belongs to the gate (e05) — the surface it fails to grade is e06's obligation 2
**Anchors:** `specs/adr/ADR-0001-accessibility-posture.md`, `specs/verifications/A11Y_BASELINE.md`

## Symptom

Against a snapshot-seeded server, the wide viewport grades the flagship hint and the narrow one does not:

```
a11y: 1280x800 — drove the deck 20 press(es) — every required surface was on screen, after dismissing onboarding
a11y: 1280x800 — flagship-hint on screen
a11y: 390x844  — drove the deck 16 press(es) — the deck stopped advancing, after dismissing onboarding
a11y: 390x844  — flagship-hint not on screen (not graded)
```

The run still exits 0: "not graded" is reported, and the required-surface rule refuses to call a viewport
clean when a named surface was never measured. What is missing is the *measurement*, on the form factor the
product is built for.

## Root cause

At 390x844 the feed is not a swipe deck driven by arrow keys. It is one vertical scroll-snap column: every
card in the stream is mounted in the same scroller. Probing the page after the drive phase:

```json
{"vh":644,"mounted":3,"nodes":[
  {"txt":"verb · /'rɪf.əl/","top":276,"bottom":296,"vis":true},
  {"txt":"2 read today","top":7112,"bottom":7132,"vis":false,
   "chain":["auto:644px@7084 flex-1 min-h-0 overflow-y-auto",
            "hidden:644px@7084 w-full h-full snap-start bg-[#",
            "scroll:644px@0 flex-1 min-h-0 overflow-y-scro"]},
  {"txt":"Next card is ready in ","top":7174,"bottom":7195,"vis":false}]}
```

Two facts follow. `Input.dispatchKeyEvent` with ArrowRight does not move that column, so the 16 presses the
report counts as "driving" changed nothing about position — the hint stayed 7,112px down the document. And a
screenshot contains the viewport, so a node whose box lies outside it has no pixels to sample: the oracle is
correct to refuse, and `inView()` is correct to say "not on screen". Nothing in the run scrolls.

Secondary observation from the same probe: `innerHeight` is 644 at a requested 844. The harness asks Chrome
for a 390x844 window and grades a viewport 200px shorter, so *every* mobile measurement is taken on a
truncated viewport. That is worth its own investigation; it is not what blocks grading here.

## Why this is filed rather than fixed here

The fix is a different mechanism from the one e05s02 added. Desktop needs key presses; mobile needs the
scroller moved — `bringIntoView` already exists for nodes the oracle samples, but the required-surface check
declares "not graded" before any sampling is attempted, and scrolling a `overflow-y-scroll` column that is
7,000px deep is not the same as dismissing onboarding. Bolting a scroll pass onto the drive phase inside this
story would have mixed a coverage fix into a baseline-and-CI story, and the bug deserves a reproduction of its
own (a surface that is only ever below the fold, in a fixture, so the fix cannot regress silently).

It is filed rather than waived because a waiver would be a lie about coverage: the baseline records what was
measured, and here nothing was measured.

## Reproduction

```
setsid npx tsx server.ts --port 3111 --data-dir <snapshot> --no-db &
A11Y_AUDIT_URL=http://127.0.0.1:3111/feed bash scripts/a11y-audit.sh
```

Expected after the fix: a 390x844 line reading `flagship-hint on screen` plus its measured ratio, and no
`not graded` line while the surface exists in the DOM.

## Fix shape

In the drive phase, after keyboard advance stops making progress, scroll each required target into view
(`el.scrollIntoView({block:'center'})` on the nearest scrollable ancestor) and re-check `inView` before
reporting. Report the scroll as what it is — the mobile feed is scrolled, not swiped — so the line stays
true to the interaction a reader would perform.

## Fix (landed)

Exploring the shape above turned up three defects, not one. All three are fixed, each with its own test:

1. **Nothing was driven on the phone.** The drive pressed `ArrowRight` only, and on the 390px layout that
   key does move the page — but through the *column*, not the snap deck. The axis is now chosen by evidence:
   the gate presses, reads both a `snap-x` deck probe and a largest-vertical-scroller probe, and traverses
   **every axis that reports travel**, stopping only when the app refuses to move twice in a row or the press
   budget runs out. `driveAxis` reports which axis moved, so the log names the interaction the reader
   performs (`drove the column downward 6 press(es)`).
2. **Targets were global, not per viewport.** `flagship-hint` named desktop markup that does not exist at
   390px — `SummaryCard` renders the keyboard hint inside an `isWide` branch. A target is now optionally
   scoped `label@WxH=selector`, so each viewport is judged against the surfaces it actually has
   (`flagship-hint@1280x800`, `mobile-summary@390x844`), and unscoped means "every viewport".
3. **An ungraded surface still exited 0.** "not graded" was printed and then the run reported clean. Three
   states are now distinguished — `seen`, `hidden` (node exists, never came on screen) and `missing` (no node
   matched the selector, so the markup moved) — and any of them at a viewport that promised the surface turns
   a would-be-green run red. The distinction matters: recolouring a surface is e06's job, and the epic that
   changes the class string must find out immediately that the gate's anchor moved.

Fixing the second one surfaced a fourth, separately recorded defect: once the phone was genuinely graded
below the fold, the oracle reported two contrast violations that turned out to be animation frames
(`BUG-2026-12-01T20-00-00Z`).

## Evidence

| Check | Result |
|-------|--------|
| Fixture — surface only reachable by scrolling | `tests/fixtures/a11yGate.fold.html`: measured 3.02:1 at 390x844 after the reveal pass (was `not on screen`) |
| Fixture — lazy card at the bottom of a vertical column | `tests/fixtures/a11yGate.keyDrivenColumn.html`: `drove the column downward`, tail graded, exit 2 |
| Selector that matches nothing | exit 1 with `no node on this page matched its selector` |
| Live app 390x844 | `mobile-summary on screen`, ink `#5b6b61` on `#f7f5ee` measured **5.17:1** |
| Live app 1280x800 | `flagship-hint on screen`, **3.02:1**, waived by the e06 row |
| Gate suite | 24 pass, 0 fail |

The truncated mobile viewport noted above (`innerHeight` 644 at a requested 844) is untouched: it is a
harness-window question, not a coverage question, and the drive now reaches the surfaces regardless.
