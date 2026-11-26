# Story e01.2 — Functional text meets the 11px legibility floor

**type:** fix
**risk:** P2
**context:** ui
**bcps:** 2
**spec:** `e01s02-legibility-floor.md`
**tasks:** `e01s02-tasks.yaml`
**epic:** e01 · **delta:** MODIFIED · **depends_on:** e01s01

## 1. Business narrative

Three of the seven baseline findings are one defect repeated at three call sites:
interactive or content-bearing text rendered below the detector's 11px floor. The rule is
explicit that sitting on the design ramp does not exempt a value, and that a letterspaced
micro-label is still functional text.

Verified in source at plan time:

- `src/components/cards/StatementTwistCard.tsx:99` — the `disputeLabel` badge renders
  `text-[10px]`, with `px-2 py-[3px]`, a border, and `tracking-[0.1em]`.
- `src/components/cards/SummaryCard.tsx:275` — the **same** `topic.disputeLabel` value
  renders `text-[11px]`, `whitespace-nowrap`, no border, `tracking-[0.14em]`. Two sizes
  and two treatments for one datum, on adjacent cards inside one deck.
- `src/components/cards/IntroCard.tsx:355` and `:358` — the principle chips *No AI
  Summaries* and *Creative Commons Media* render `text-[10.5px] sm:text-[11px]`. The
  breakpoint that raises them to 11px is `sm:`, so the sub-floor size is exactly what a
  390px mobile reader gets, which is the primary device for this product.

The inconsistency on `disputeLabel` is what makes this an epic-scoped fix rather than
three font bumps: the epic exists to finish the feed's control cluster, and a label that
changes size depending on which card renders it is not a finished control.

## 5. Solution and main flow

Raise every functional label to the floor, then make the shared datum impossible to
render two ways.

1. `StatementTwistCard.tsx:99` moves from `text-[10px]` to the 11px step.
2. `IntroCard.tsx:355` and `:358` drop `text-[10.5px] sm:text-[11px]` in favour of a plain
   11px at every breakpoint. The mobile value is the one that matters.
3. `disputeLabel` is rendered through **one** shared class string (or one small component)
   so the two cards cannot drift again. `SummaryCard` is canonical: it is already at the
   floor, and the badge keeps its border and padding as the only difference.
4. `npm run feed:audit` re-runs the live scan, which localises the remaining `tiny-text`
   finding that the file-only pass cannot pin.

## 6. Constraints and alternative flows

- **Do not launder the token.** The rule calls out widening tracking or letterspacing as a
  way of making sub-floor text look compliant. The fix is the font size.
- The 11px floor is the detector's floor, not a design taste. Values already at 11px stay
  put unless they are the smaller half of a divergent pair.
- `tracking-[0.1em]`/`tracking-[0.14em]` differences between the two badges are a separate
  divergence; the story unifies the *size*, and the commit states which treatment is
  canonical so the rest is a deliberate choice rather than an accident.
- The `tiny-text` finding on the live route may resolve to a class that is intentionally
  11px body copy. In that case the outcome is a recorded justification plus a baseline
  update, not a size change. The acceptance criterion demands one of the two, not silence.
- If the live scan points at a rule the file scan cannot see, that is evidence the e01s01
  gate was worth wiring; it is not a reason to widen this story.

## Requirements

#### MODIFIED: Functional labels meet the legibility floor
**Before:** `disputeLabel` renders at 10px on `StatementTwistCard`, and the IntroCard
principle chips render at 10.5px on mobile.
**After:** every interactive or content-bearing label renders at 11px or above at a 390px
viewport.

#### MODIFIED: One datum, one treatment
**Before:** `topic.disputeLabel` renders at 11px on `SummaryCard` and 10px on
`StatementTwistCard`, with different padding, border and tracking.
**After:** both cards render it through one shared class string or component, with
`SummaryCard`'s treatment named as canonical in the commit.

#### ADDED: The remaining live-route tiny-text finding is traced
**Before:** the detector reports 11px body text on the live route; the file-only pass
cannot localise it, so the finding stays open with no owner.
**After:** the offender is either fixed or recorded, in the baseline, as intended 11px
body copy with a reason.

## 17. Acceptance Criteria

```gherkin
Scenario: No functional label is below the floor at mobile width  [FAILS — three sites are sub-floor]
  Given the feed rendered at a 390px viewport
  When the detector scans every interactive and content-bearing label
  Then no label renders below 11px

Scenario: The dispute label is one shared treatment  [FAILS — two sizes, two treatments]
  Given a topic whose disputeLabel is set
  When the deck renders a StatementTwistCard and a SummaryCard
  Then both render the label through the same class string or component
  And both render it at 11px

Scenario: Tracking is not used to launder a sub-floor size
  Given a label that was below the floor
  When the fix is applied
  Then its font size is at or above 11px
  And its tracking value is unchanged from the pre-fix design intent

Scenario: The live-route tiny-text finding is resolved one way or the other
  Given the remaining tiny-text finding from the baseline
  When e01s02 lands
  Then either the detector reports no tiny-text finding
  Or FEED_AUDIT_BASELINE.md records why 11px body text is intended at that site
```

## Implementation Steps

1. **Task 1 — raise the sub-floor sizes.** `StatementTwistCard.tsx:99` from `text-[10px]`;
   `IntroCard.tsx:355`/`:358` from `text-[10.5px]`, dropping the `sm:` override or making
   it a plain 11px. Verify:
   `! grep -rqE 'text-\[10px\]|text-\[10\.5px\]' src/components/cards/`.
2. **Task 2 — unify `disputeLabel`.** One shared class string or component across
   `SummaryCard.tsx:275` and `StatementTwistCard.tsx:99`; name the canonical treatment in
   the commit. Verify:
   `! grep -rqE 'text-\[10px\]' src/components/cards/ && grep -rc 'disputeLabel' src/components/cards/SummaryCard.tsx | grep -qv '^0$'`.
3. **Task 3 — trace `tiny-text`.** Run `bash scripts/feed-audit.sh`, find the element,
   then fix the offender or record the intent. Verify:
   `bash scripts/feed-audit.sh 2>&1 | grep -vq 'tiny-text'`.

## Verification Script

```bash
! grep -rqE 'text-\[10px\]|text-\[10\.5px\]' src/components/cards/
grep -q 'disputeLabel' src/components/cards/SummaryCard.tsx
npm run feed:audit 2>&1 | grep -vE 'undersized-ui-text|tiny-text' > /dev/null; echo "remaining findings above"
npm run typecheck && npm run lint
```

Story-level gate: `! grep -rqE 'text-\[10px\]|text-\[10\.5px\]' src/components/cards/`

## Measurements

Filled during implementation, from runs of the code:

```
findings before 7
findings after <n>
```

The expected delta from tasks 1 and 2 is two `undersized-ui-text` findings closed and the
`disputeLabel` pair converged; task 3 targets the one `tiny-text` finding.

## Out of scope

- The intro fan's occlusion and its 9.5px labels. That is e01s03, which changes layout
  geometry rather than a token value.
- `cream-palette`, resolved in e01s01.
- A type-scale refactor. Three call sites and one shared class string is the minimum that
  satisfies the rule and prevents the divergence from returning.
- Widening tracking or letterspacing as a substitute for the size change.

## Risks

- **Layout reflow at 390px.** The chips wrap in a `flex flex-wrap` row, so raising them to
  11px can push *Creative Commons Media* onto a second line. Mitigation: verify at the
  mobile viewport through the CDP gate, which is the whole point of e01s01.
- **Unifying on the wrong treatment.** `StatementTwistCard`'s badge is bordered and padded;
  `SummaryCard`'s is bare. Picking one changes the visual weight of the other card.
  Mitigation: name the canonical choice in the commit and re-run the detector plus a
  screenshot review before merge, per this repo's stated review habit.
- **A false clean.** The file-only pass cannot see live-computed sizes. Mitigation: task 3
  is verified only through `scripts/feed-audit.sh`.
