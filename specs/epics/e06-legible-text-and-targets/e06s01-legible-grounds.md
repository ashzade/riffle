# Story e06.1 — Muted text clears its own ground, and the gate can see the ground it cannot reach

**type:** dev
**risk:** P2
**context:** ops
**bcps:** 3
**spec:** `e06s01-legible-grounds.md`
**tasks:** `e06s01-tasks.yaml`
**epic:** e06 · **delta:** MODIFIED · **depends_on:** none

## 1. Business narrative

ADR-0001 obligation 2 commits the reader surface to WCAG 1.4.3 on every ground the app actually paints —
including gradient and translucent grounds, where the source literal is not the colour a reader sees. The
epic capsule named two failures. One is already gone; the other is real but invisible.

The capsule's flagship case was `SummaryCard.tsx:507` at `text-[#5B6B61]/70`, computed at 2.98:1. Verified
at HEAD: the line is now full-strength `text-[#5B6B61]` — the `/70` was removed in `e39b96c`, the commit
that landed e05s02 — and the baseline records the flagship hint measuring **5.17:1** in its
measured-and-passing table. **No story cuts that line.** The capsule asserted a fixed defect as live, which
is the same failure class this branch just spent six commits closing in the gates.

The second case survives. `RiffleMediaViewer.tsx:1305` renders the media-unavailable fallback as
`text-[#5B6B61]` over `getCategoryGradient(category)`, whose default stop is `from-[#CFE8D5]`
(`categoryGradients.ts:9`), with two radial washes layered at `:1306` inside a `bg-[#10231A]` frame. The
capsule's `4.34:1` is hex arithmetic over one stop and cannot describe that stack; the painted ground is
darker than any stop in it. So the first act of this story is to **measure the ground, not re-derive it**.

The reason no measurement exists is a gap in the gate, and it is the real subject of this story.
`scripts/a11y-audit.sh:61` grades exactly two named surfaces — `flagship-hint@1280x800=text:flip cards` and
`mobile-summary@390x844=text:Key Takeaways`. The drive (`scripts/lib/a11y-drive.mjs`) dismisses onboarding
and presses arrows; it never opens a media viewer, so **the fallback is never on screen during an audit and
nothing can fail on it.** A defect the epic assumes is graded has never been measured.

Three routes to that surface were considered and two are closed by fact: every one of the 106 cards in
`data/contentPool.json` carries an `imageUrl`, so a fresh snapshot never renders the fallback naturally,
and `data/mediaFailures.json` is consumed by `contentPool.reresolveFailedMedia` to *replace* dead media —
it is not a switch that forces the degraded state. Hand-editing `data/` is forbidden. So the gate reaches
the fallback the way it reaches everything else: through the browser, by failing the image request.

## 5. Solution and main flow

1. Add a request-interception arm to the audit harness (`Network.setRequestInterception` or `Fetch.enable`
   over CDP — `grep -rn 'Network\.\|Fetch\.' scripts/lib` returns nothing today, so this is new code, in
   `scripts/lib/`, not in the app). For one named card it aborts the image response, which drives
   `imageFailed` (`RiffleMediaViewer.tsx:232`, set via the `<img>` error path at `:696`) and renders the
   fallback deterministically.
2. Name the surface by the copy the reader sees — `media-fallback@390x844=text:Media Unavailable` — never by
   a colour class. This is the standing lesson of `BUG-2026-12-01T16-15-00Z`: a class-string anchor stops
   grading the moment the fix lands, so the gate would go quiet on the exact commit it exists to police.
3. Measure the painted ground and record ink, ground, and ratio in `e06s01-tasks.yaml` evidence **before**
   any colour changes. The capsule's nine-percent band is not an input here: it was computed against a
   `bg-white/75` ground that appears at `IntroCard.tsx:138, :306`, not on this surface.
4. Fix the ink on the measured ground, choosing between darkening the gradient stop, promoting the text to
   forest-ink, and adopting a ramp value (ADR-0001's open question). The choice is recorded as a decision.
5. Write DESIGN.md's **first text-alpha rule**. Verified: DESIGN.md speaks of alpha only for borders,
   shadows, surfaces and one icon-button ground (`:99`, `:100`, `:168`, `:179`, `:192`) and never for text.
   The rule's worst case comes from the measured inventory below, not from a hex table.
6. Retire the answered baseline rows so the next epic inherits a number rather than an assumption.

## 6. Constraints and alternative flows

- Contrast figures come from the **rendered page at 390x844** and name the effective ground. Source literals
  are inadmissible evidence.
- The cream page ground stays waived (`BUG-2026-11-27T22-20-00Z`, `SCOPE_LATEST.yaml` out_of_scope). This
  story does not reopen it.
- Unresolved contrast exits 1 and is **unwaivable** (`BUG-2026-12-01T15-40-00Z`), so an unreachable surface is
  red, not green — which is what makes task 1's fail-closed behaviour testable.
- Tailwind arbitrary values are inert without the built stylesheet, so a standalone fixture cannot carry the
  ramp check; the assertion runs against the built app (`e05s01-tasks.yaml` records this caveat).
- No new dependency. axe-core 4.14.1 and Chromium already exist; interception is a CDP call on the existing
  connection.

## Requirements

- **R1.** Given the served feed at 390x844 with the media-unavailable fallback reached, then `npm run
  a11y:audit` prints a measured ratio and the effective ground for `text:Media Unavailable`, and exits **2**
  while the ink fails. The criterion must be able to fail before the fix.
- **R2.** Given the same surface after the ink change, then it measures ≥ 4.5:1 with the ground stated as a
  painted colour, and the run exits 0.
- **R3.** Given a run where the fallback never came on screen, then the gate exits non-zero with the "exists
  but never came on screen" reason (`scripts/lib/a11y-surface.mjs`). A silently skipped target is not a pass.
- **R4.** Given DESIGN.md, then it states a text-alpha ramp with a named worst case, and no text alpha below
  the ramp floor remains in the reader surface.
- **R5.** Given the already-fixed `SummaryCard.tsx:507`, then `flagship-hint@1280x800` still measures
  ≥ 4.5:1 after the ramp lands. Regression guard, not new work.

## 17. Acceptance Criteria

AC1 is R1 (fails today, provably: the surface is absent from `A11Y_AUDIT_TARGETS` and the drive cannot open
a media viewer). AC2 is R2. AC3 is R3, pinned by a fixture the way `tests/fixtures/a11yGate.fold.html` pins
the fold case. AC4 is R4. AC5 is R5.

## Implementation Steps

See `e06s01-tasks.yaml`. Ordered so the measurement (task 3) precedes the fix (task 4), and the design rule
(task 5) follows both, since a ramp floor derived before the measurement would be the capsule's error again.

## Verification Script

Per-task `verify:` commands are in the tasks file. The story-level check is the gate itself:

```
npm run a11y:audit
```

which must exit 0 with the fallback surface measured, not merely named.

## Measurements

Verified at HEAD `28adbf6` by direct file inspection (no browser run — that is task 3):

| Fact | Value | Where |
|------|-------|-------|
| Capsule premise 1 | **already fixed** — no `/70`, recorded 5.17:1 | `SummaryCard.tsx:507`; `A11Y_BASELINE.md` measured-and-passing |
| Capsule premise 2 | live but **unmeasured** | `RiffleMediaViewer.tsx:1305` over `categoryGradients.ts:9` |
| Surfaces graded today | 2 (`flagship-hint@1280x800`, `mobile-summary@390x844`) | `scripts/a11y-audit.sh:61` |
| Cards with media in snapshot | **106 of 106** — fallback never renders naturally | `data/contentPool.json` |
| `mediaFailures.json` role | re-resolution, not a degraded-state switch | `server/mediaFailureLog.ts:9-18` |
| Text-alpha sites in `src/` | **17** | grep `text-[…]/NN` across `src/**/*.tsx` |
| Weakest text alphas | `/40` ×1, `/60` ×3, `/70` ×2 | `RiffleMediaViewer.tsx:962`; `:1102`, `:1150`, `App.tsx:1452`; `:963`, `App.tsx:1452` |
| Ramp targets (light ink) | `#F7F5EE` ×11, `#CFE8D5` ×6 | full inventory in `e06s01-tasks.yaml` |

## Out of scope

Hit-target geometry (e06s02), reader zoom (e06s03), the cream page ground, colour-tokenisation, and
`TopicCardFooter.tsx:85`'s `role="tablist"` (e08, obligation 5).

## Risks

- **Interception may not drive `imageFailed` the way a real 404 does.** The fallback needs the `<img>` error
  path (`:696`) or an empty `effectivePosterSrc` (`:414`). Task 1 must prove the flag flips; if aborting a
  request leaves the viewer in a loading state, the story's premise is wrong and it stops rather than
  shipping a surface that measures nothing.
- **The ramp rule touches surfaces this story does not measure.** Sixteen `#CFE8D5` sites are on dark video
  chrome, where a phone-viewport contrast measurement is not available. The rule is written for what was
  measured; unmeasured surfaces are recorded as remaining risk, not silently passed.
