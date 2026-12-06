# Story e08.2 — No swipe-only surface: the reader's pointer-free route is asserted, not assumed

**type:** dev
**risk:** P2
**context:** domain
**bcps:** 2
**spec:** `e08s02-no-swipe-only-surface.md`
**tasks:** `e08s02-tasks.yaml`
**epic:** e08 · **delta:** ADDED · **depends_on:** —

## 1. Business narrative

Exit criterion 2 of the epic: "Every swipe-only surface is operable without the wheel and
without a touch gesture." The four candidate surfaces are the capsule's inventory:

1. FeedContainer container touch listeners (`:646-647`) — **telemetry-only** (dead-end swipe
   detection, `recordGestureError`); they do not navigate. Premise correction.
2. Help overlay (`FeedContainer.tsx:995-1009`) — **not swipe-only**: pointer-drag close
   (`:1013-1027`), visible close button (`IntroCard.tsx:200 :366`), and Escape/ArrowLeft
   (`FeedContainer.tsx:683-689`) all exist. Premise correction.
3. TopicRow carousel (`TopicRow.tsx:486-487`; scroller `:634`) — the scroller is NOT
   focusable (the only tabIndex in src/ is `RiffleMediaViewer.tsx:1290`); native keyboard
   panning is impossible, but operability rides the footer prev/next buttons
   (`TopicCardFooter.tsx:67`, tablist `:85`) routed through FeedContainer's arrow map
   (`:712-758`) — the e07 keyboard route. Premise correction.
4. Media dialog (`RiffleMediaViewer.tsx:1389-1391`) — inert by design with a visible close
   button.

The verified premise: keyboard operability ALREADY exists through the controls. This story
ships its own probe as its exit evidence — the e09s02 pattern — so it is independently
demonstrable: a graded gate line, mutation-proven red, harness failure never a vacuous pass.

### Decision before code

None expected. The scroller at `TopicRow.tsx:634` stays unfocusable: the only tabIndex in
src/ is `RiffleMediaViewer.tsx:1290`, and the footer/arrow route already satisfies the
criterion — making the scroller focusable would re-open e07's keyboard-routing decisions.

**Scope bound (critic fix 2, run r2):** the default expectation is ZERO behavior change —
this is an assertion story. Any remediation a red probe would demand that exceeds the story's
2-BCP budget leaves via change-request as a new story; it is never absorbed silently.

The capsule's "1.4.9" is not a WCAG SC number (no such criterion exists in 2.1/2.2); the
criterion intended is most plausibly **2.5.7 Dragging Movements (AA, WCAG 2.2)**. Story text
and the gate line name both so the claim is falsifiable against a real criterion.

## 5. Zoom-out (module purpose, callers, contracts)

- **scripts/a11y-audit.sh** — purpose: the a11y gate orchestrator; contracts: `scan_viewport`
  resolver, graded lines feeding the verdict/exit code, probes never routed through the axe
  reporter (e09s02 task 2's trap applies verbatim). Callers: `npm run a11y:audit`.
- **scripts/lib/motion-page.js** — the page-program shape being cloned: enumerate surfaces in
  the page, assert each, return `{ inspected, operable, findings }`.

Slopcheck: no external packages; the probe reuses the headless-browser harness. [OK]

## 6. Constraints and alternative flows

- Zero behavior change by default (scope bound above); remediation budget overflow exits via
  change-request.
- The probe asserts the keyboard OPERABLE route exists per surface — it does not demand the
  scroller be focusable, and does not re-open e07 decisions.

## Requirements

#### ADDED: Pointer-free operability is asserted per swipe/scroll surface
**Before:** No gate asserts the four surfaces are keyboard-operable; operability is assumed
from e07's work but never re-asserted on the served page.
**After:** `scripts/lib/no-drag-page.js` enumerates the four surfaces on the served page and
asserts each is operable without wheel/touch; `npm run a11y:audit` prints a graded line from
the probe's own return value; a vacuous pass exits 1.

## 17. Acceptance Criteria

1. `scripts/lib/no-drag-page.js` enumerates the four surfaces and asserts each is operable
   without wheel and without touch gesture, returning the inspected count.
2. `npm run a11y:audit` prints a graded line in the established shape ("no-drag: N surface(s)
   asserted operable"), graded from the probe's own return value.
3. A fixture removing a surface's keyboard control turns the run red naming the surface —
   mutation-proven.
4. Zero behavior change to the four surfaces by default.

## Implementation Steps

1. Write `scripts/lib/no-drag-page.js` beside `a11y-contrast-page.js`/`motion-page.js`:
   enumerate the four surfaces, find the keyboard-operable route for each, return
   `{ inspected, operable, findings }` → verify: `test -f scripts/lib/no-drag-page.js`
2. Wire into `scripts/a11y-audit.sh` reusing `scan_viewport`; graded line from the probe's own
   return value; vacuous pass exits 1; mutation-prove red then restore; full preflight →
   verify: `bash scripts/a11y-audit.sh && npm test && npm run typecheck && npm run lint`

## Verification Script (Step-by-Step)

1. `npm run dev`, then `bash scripts/a11y-audit.sh` — expect the "no-drag" graded line, exit 0.
2. Temporarily remove the footer nav registration (fixture); re-run — expect red naming the
   carousel surface; restore.
3. `npm test && npm run typecheck && npm run lint` — green.

## Out of scope

- Making the carousel scroller focusable (would re-open e07 decisions).
- Any behavior change beyond what a red probe forces within 2 BCPs (overflow → change-request).

## Risks

- The probe may find a surface's keyboard route through a different mechanism than assumed —
  the probe asserts existence of ANY keyboard-operable route per surface, so discovery is a
  finding, not a failure.
- False green from an empty enumeration — mitigated: inspected 0 or load failure exits 1.

## Status

Planned. Tasks 1-2 pending per the ledger.
