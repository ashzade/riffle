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

## Fix (landed)

Three separate faults, all of them in the harness, and the first "fix" fixed only one:

1. **The viewport was a lie.** `Emulation.setDeviceMetricsOverride` alone leaves the UA and `maxTouchPoints`
   desktop, and the app switches layout on CSS media queries. Chrome now runs
   `Emulation.setTouchEmulationEnabled` and overrides the mobile UA alongside the metrics, so 390x844 is a
   phone in every axis the page inspects.
2. **The drive pressed an axis the page does not answer.** At phone width the app's own arrow handler
   consumes arrow keys and the column answers swipes. `driveAxis` now *measures* which gesture moves the
   page: it presses the declared keys, samples the scrollable containers the app actually uses (the app
   styles `::-webkit-scrollbar { width: 0 }`, so the probe lists every scrollable element rather than
   matching `overflow-y-auto`), and if none moved it falls back to touch swipes — reporting the axis it
   settled on so the record says what drove the page.
3. **The drive stopped at the fold.** `document.scrollingElement` reports no overflow when the scrolling
   element is `html { overflow: hidden }` and an inner div owns the scroll, and axe had already parked the
   page at the bottom before the drive began. The drive scrolls to the top first, walks the real scroll
   container, and — because the deck is virtualised and a slide unmounts as it passes — takes a full scan
   mid-traversal (`MAX_MID_SCANS = 3`) rather than only from the ends.

Slide changes are detected by **keyboard focus**, not by the DOM: the app's virtualiser keeps the same
`.overflow-x-auto` element across a swipe, so its identity never changes and the old probe reported the
deck as undriven even after it had moved.

When the page answers nothing, the run now prints `nothing was driven on this page: <reason>; lazy-mounted
cards beyond the first were not graded` — it no longer prints the sentinel `"none"` as if it were the name
of an input axis.

## Verification (evidence)

| Check | Result |
|-------|--------|
| Live app at a real phone viewport | 390x844 drives `deck+column` 58 press(es); `mobile-summary on screen`, 5.17:1 from pixels |
| Live app at the wide read | 1280x800 drives `deck+column` 66 press(es), grading 2 slide(s) mid-traversal |
| Fixture whose column answers keys but not swipes, and vice versa | both driven; the run names the axis it settled on |
| Fixture that answers neither gesture | exits 1 and says nothing was driven |
| Virtualised slide that unmounts after passing | caught by a mid-traversal snapshot; graded at the ends too when it is still there |
| Gate suite | 25 pass, 0 fail |
