# BUG-2026-11-27T17-03-00Z: the report disclosure lives only in a tooltip, and this product is touch-first

**Story:** e03s03 — report disclosure is title-only on touch devices.
**Status:** open
**Found by:** external reviewer (`request-review`, agent_team run `r1`/`review`, finding F4), during e03s03.
**Component:** `src/components/media/RiffleMediaViewer.tsx` — sheet control `:965`, panel control `:1336`
**Severity:** medium — the sentence e03s03 exists to tell readers is invisible to most of them.

## Symptom

The consequence of a tap is carried entirely by the `title` attribute:

```tsx
title={reportDisclosure}        // :965 (sheet) and :1336 (panel)
aria-label={reportActionLabel}  // :966 / :1337
```

Screen-reader users get it (an `aria-label` makes the `title` the accessible description). Hover
users get it. **Touch users get neither** — mobile browsers do not surface `title` as a tooltip.
The visible text is the single word `REPORT`, which is exactly what the product decided to keep
(one tap, no reason picker). So on the primary surface — `RiffleMediaViewer` lives in a
mobile-first swipe feed — the honest disclosure is the one thing a reader cannot see.

## Secondary observation from the same review

"hidden for every reader **while** we look for a replacement" reads as temporary. For the reported
asset the block is permanent (`reportedMediaStore` is append-only; only the *card* is healed by
`fetchReplacementMedia` / `reresolveFailedMedia`, `server.ts:871-873`). The sentence is defensible
— from the reader's side, what ends is the card's broken state — but it is an implicature a
reviewer flagged, and it is worth one deliberate word choice rather than an accident.

## Fix shape

1. Render the clause as visible secondary text next to the control in both slots (one short line,
   `text-riffle-faint`, already the treatment for secondary copy there), keeping `title` for hover
   and the `aria-label` for the accessible name. This is a layout change in a trust surface:
   `impeccable` review pass plus a screenshot pass, per AGENTS.md.
2. Decide the permanence wording with the product owner (e.g. "hidden for every reader unless we
   find a replacement"), then re-pin it in `tests/mediaReportContract.test.ts`, which already
   asserts the shape rather than a hand-typed copy of the sentence.

## Why it is logged rather than fixed in e03s03

e03s03's acceptance criteria are about *what the sentence says* — that both affordances say the
same true thing, and that neither invents a reason. Making the sentence visible on touch is a UI
change to two layouts and needs a design pass; doing it inside a copy-clarity story would bundle a
layout change with the copy fix and skip the review the layout deserves. The contract test is
written against the rendered DOM, so it will still pass once the text moves from `title` into
visible copy — the guard survives the fix.
