# BUG-2026-12-01T01-02-42Z — the feed disables zoom, and no i02 obligation owns fixing it

**Date:** 2026-12-01
**Severity:** high
**Priority:** P1
**Scope:** `index.html`, `specs/adr/ADR-0001-accessibility-posture.md`, `specs/product/SCOPE_LATEST.yaml`
**Status:** partially fixed — the planning gap is closed (obligation 11 added, owned by e06); the tag itself is unfixed and awaits an e06 story
**Story:** none yet (this record exists to force one)
**anchors:** `index.html:97`, `specs/adr/ADR-0001-accessibility-posture.md:20` (`## Known unmet obligations`)

## Symptom

`index.html:97` ships

```html
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
```

`user-scalable=no`, reinforced by `maximum-scale=1.0`, prevents a reader from pinching the reader
surface to magnify it. That is WCAG 2.2 SC 1.4.4 Resize Text, an **AA** criterion, and it is the
only AA *violation* axe-core reports on the served feed at the shipped 390x844 viewport. Every
other AA failure the initiative is about is either an `incomplete` (gradients axe cannot score) or
visible only after scrolling, so this one is the most certain finding the e05 gate will open with.

The bug is not the tag. The tag is a known, already-measured defect. The bug is that the plan has
no owner for it.

## The planning gap

ADR-0001 adopts "WCAG 2.2 AA, scoped to the reader surface" (`:20`) and then enumerates **ten**
"Known unmet obligations" (`:102-183`) with file:line for each. SC 1.4.4 is not among them.
`specs/product/SCOPE_LATEST.yaml` then mapped the five i02 epics onto those ten obligations:

| epic | obligations |
|------|-------------|
| e05 | 1 |
| e06 | 2, 8 |
| e07 | 4, 5, 6, 9 |
| e08 | 5, 7, 10 |
| e09 | 3 |

1.4.4 appears in no row, and it is not in `out_of_scope:` either — which lists AAA (1.2.6, 3.1.5),
colour-token migration, non-reader surfaces, and copy rewriting. So the criterion is adopted by the
standard, excluded by no decision, and owned by nothing.

This is the same shape as `BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md`:
a finding that looks resolved because it is neither failing nor tracked. That record's lesson was
that an accepted deviation must name an owner or be fixed. Here the deviation was never even
recorded, so there was nothing to own.

The gap is load-bearing because e05's third exit criterion reads: "Known violations present at the
gate's first run are recorded with a named owning story in e06-e09, not waived silently." As the
plan stands, the gate's first run produces a finding that **cannot satisfy that criterion** — there
is no story in e06-e09 it could name.

## Why it was missed

The obligation list was built by reading the source for the criteria the ADR happened to discuss —
contrast, focus, keyboard, targets, text alternatives. 1.4.4 lives in a build-time template file
that none of the pipeline-facing source files route through, and `e01s01-mobile-responsive-layout`
chose the viewport tag for layout reasons ("the app is designed mobile-first"), not accessibility
ones. Nothing in the chain cross-checks the adopted standard against the enumerated obligations, so
an omission is invisible: the list reads as complete because it is numbered 1-10.

## Impact

A reader using OS-level or browser zoom can still magnify — `maximum-scale` and `user-scalable`
constrain *in-page* pinch-zoom on mobile, and desktop Ctrl/Cmd+zoom is unaffected — so this is not
total. The affected case is the mobile reader who zooms to compensate for the 11px floor this same
initiative is correcting: they are prevented from the one gesture that would compensate for small
text, on the surface where the text is smallest.

## Resolution so far

Steps 1 and 2 below were done in the same commit that sliced e05, so the gate can name an owner.
Step 3 is still open: no code has changed.

## Required follow-up

The fix is one tag change and one regression guard. The planning fix had to happen first, or e05
would have landed with an unwaivable, unownable finding:

1. ~~Add SC 1.4.4 to ADR-0001's `## Known unmet obligations` as item **11**~~ — done. The ADR is
   the register the scope maps against; leaving it short is how the omission persisted.
2. ~~Add 11 to `maps_to_obligations` for **e06-legible-text-and-targets**~~ — done, in
   `specs/product/SCOPE_LATEST.yaml` and in `specs/epics/e06-legible-text-and-targets/epic.yaml`.
   e06 owns legibility at the reader's chosen size; 1.4.4 is the same obligation reached from the
   other direction.
3. Slice a story for e06 that removes `maximum-scale=1.0` and `user-scalable=no` from the viewport
   tag, and asserts the tag in a test so the change cannot silently return. `index.html:97` is the
   only place the app sets a viewport `maximum-scale` — verified by `grep -rn "maximum-scale"
   src/ index.html`, which returns that one line — so this is a single-site fix, not a sweep.

Do not fix the tag from inside e05. e05's exit criterion is that violations have owners, not that
e05 repairs them; if e05 fixes this, the gate ships with a finding it silently resolved, which is
the failure mode both prior records in this area describe.
