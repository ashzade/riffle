# BUG-2026-12-01T16-00-00Z — the gate never grades below-the-fold surfaces on mobile

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `scripts/lib/a11y-audit-run.mjs` (drive phase, required-surface check), `scripts/lib/a11y-contrast-page.js`
**Status:** open — found while wiring the baseline in e05s02, one commit before it would have been hidden by a waiver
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
