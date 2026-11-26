# Story e01.3 — The intro card fan stops burying its own labels

**type:** fix
**risk:** P2
**context:** ui
**bcps:** 2
**spec:** `e01s03-intro-fan-occlusion.md`
**tasks:** `e01s03-tasks.yaml`
**epic:** e01 · **delta:** MODIFIED · **depends_on:** e01s01

## 1. Business narrative

Two baseline findings are text painted where the reader cannot see it. The intro card's
fanned four-card illustration draws labels that later cards cover.

Geometry from source (`src/components/cards/IntroCard.tsx`), all four cards `w-[112px]`
(116px for the front card) inside a container fixed at `w-[240px] sm:w-[264px]` and
`h-[176px] sm:h-[192px]` at `:231`:

| Card | Anchor | `left` | Rotation | Fill |
|---|---|---|---|---|
| 1 back-most sage | `:236` | `18px` | `-16deg` | `bg-[#95CDA8]` |
| 2 mint | `:248` | `46px` | `-6.5deg` | `bg-[#CFE8D5]` |
| 3 lime | `:260` | `74px` | `4deg` | `bg-[#C6F04A]` |
| 4 front paper | `:270` | `104px` | `14deg` | `bg-[#FDFCF9]` + border |

The cards are painted in document order with opaque backgrounds, and each is 112px wide
while the offsets step by only 28px. So card 2 covers card 1's label block, and the
detector measures that coverage at **57% for "Ancient / Engine" (`:239`) and the same for
"History / Enigma" (`:251`)**.

The labels are real DOM text at `text-[9.5px]` with `tracking-[0.12em]`, so they are both
the smallest type on the page and mostly hidden. A reader sees clipped half-words, which
reads as a layout bug rather than a stylised deck — on the first surface a new visitor
meets.

The container is `aria-hidden="true"` at `:232`. That is the correct call for decoration,
and it is why neither finding is an accessibility failure. It does not make the rendering
right.

One further observation recorded here rather than assumed away: card 3's label at `:264`
reads `Odd Ec` — shorter than its siblings and possibly a truncation of a longer word.
The implementation should decide what that label says, since it is being rewritten anyway.

## 5. Solution and main flow

Either give the fan room to spread, or stop drawing text that is meant to be hidden.

1. Widen the container and the per-card offsets so each rotated card clears the label
   block of the card behind it. At 390px viewport the constraint is the fixed 240px
   container; the offsets step 28px against 112px-wide cards, which is what squeezes them.
2. Or reduce each label to a single line placed clear of the overlap, keeping the fan's
   silhouette.
3. Whichever path is taken, verify at **both** 390px and the `sm:` breakpoint. The `sm:`
   variants widen cards to 122px inside a 264px container, so a fix tuned to desktop can
   still fail on mobile — the opposite of the current bug.
4. Re-run the CDP gate, which is the only mode that measures rendered coverage.

## 6. Constraints and alternative flows

- `aria-hidden="true"` stays. The fan is decoration; making it announced content would be
  a different decision, not a layout fix.
- The detector counts a decorative letterspaced micro-label as functional text. Leaving the
  labels at 9.5px therefore keeps two findings alive for no gain, which is why the size
  question is in scope here and not deferred.
- Rotated elements make overlap non-obvious: `transform` is applied after layout, so the
  untransformed `left` box is not what the reader sees. Verification is a rendered
  measurement, not a geometry calculation on paper.
- Alternative considered: deleting the labels entirely. Rejected without measurement — the
  fan's silhouette is the brand moment of the intro card, and this story has no licence to
  change its visual identity, only to make it readable or honest about being decoration.

## Requirements

#### MODIFIED: No label in the fan is covered by a sibling card
**Before:** "Ancient / Engine" (`:239`) and "History / Enigma" (`:251`) are 57% covered by
the opaque cards painted after them.
**After:** at a 390px viewport, no label in the fan is covered by a sibling card.

#### MODIFIED: The fan's type is either legible or not text
**Before:** four labels render at 9.5px, the smallest type on the page.
**After:** labels that remain real text are at or above the 11px floor; anything smaller is
non-text decoration, and the container keeps `aria-hidden`.

## 17. Acceptance Criteria

```gherkin
Scenario: Labels clear their neighbouring cards at mobile width  [FAILS — 57% coverage measured]
  Given the intro card rendered at a 390px viewport
  When the detector scans rendered coverage
  Then no label inside the fan is covered by a sibling card
  And the detector reports no text-occlusion finding for this route

Scenario: The fan stays decorative and stops pretending to be content
  Given the fan is not content
  Then the container keeps aria-hidden="true"
  And no label in the fan renders below the legibility floor while remaining text

Scenario: The fix holds at the desktop breakpoint as well
  Given the same fan at the sm: breakpoint, where cards widen to 122px in a 264px container
  When the detector scans that viewport
  Then no label is covered
```

## Implementation Steps

1. **Task 1 — fix the occlusion.** Widen the container and per-card offsets so each rotated
   card clears the label block behind it, or reduce each label to a single line placed
   clear of the overlap. Verify at 390px and at `sm:`; the fixed 240px container at `:231`
   is what squeezes it. Verify:
   `bash scripts/feed-audit.sh 2>&1 | grep -vq 'text-occlusion'`.
2. **Task 2 — settle the label type.** Raise the labels off 9.5px if they stay real text,
   or convert them to non-text decoration. Verify:
   `! grep -q 'text-\[9.5px\]' src/components/cards/IntroCard.tsx`.

## Verification Script

```bash
bash scripts/feed-audit.sh 2>&1 | grep -c 'text-occlusion'   # expect 0
! grep -q 'text-\[9.5px\]' src/components/cards/IntroCard.tsx
grep -q 'aria-hidden="true"' src/components/cards/IntroCard.tsx
npm run typecheck && npm run lint
```

Story-level gate: `! grep -q 'text-\[9.5px\]' src/components/cards/IntroCard.tsx`

## Measurements

Filled during implementation, from runs of the code:

```
findings before 7
findings after <n>
```

Task 1 is expected to close both `text-occlusion` findings; task 2 closes any residual
`undersized-ui-text` on this route.

## Out of scope

- The `undersized-ui-text` findings on `disputeLabel` and the IntroCard principle chips.
  That is e01s02; this story touches only the fan at `:228-282`.
- Making the fan announced or removing it.
- The `cream-palette` finding, resolved in e01s01.

## Risks

- **A desktop-tuned fix that fails on mobile.** Both breakpoints have different card and
  container widths. Mitigation: acceptance names 390px explicitly and the gate defaults to
  a 390×844 viewport.
- **Rotation makes overlap hard to reason about.** Mitigation: verify by rendered measurement
  through the CDP gate rather than by arithmetic on `left` values.
- **Visual-identity drift.** Widening the fan changes the intro's silhouette. Mitigation:
  this repo reviews UI changes through headless screenshots before merge; that review is the
  check on taste, and the detector is the check on correctness.
