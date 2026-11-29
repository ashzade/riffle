# Story e04.4 — Accessibility posture becomes a written decision

**type:** feature
**risk:** P2
**context:** product
**bcps:** 2
**spec:** `e04s04-accessibility-adr.md`
**tasks:** `e04s04-tasks.yaml`
**epic:** e04 · **delta:** ADDED · **depends_on:** none

## 1. Business narrative

`PRODUCT.md:48` states the posture as unresolved, in the product's own words:

> *Undecided: no accessibility standard (e.g. WCAG conformance level) has been explicitly
> committed to; treat keyboard/reduced-motion/screen-reader care as open questions for design
> work.*

`specs/adr/` contains `.gitkeep` and nothing else, so nothing has decided it. The beta exit
criterion in `SCOPE_LATEST.yaml` requires *"accessibility posture decided"*, which cannot be
met by code alone — it needs a dated record of a level chosen and its consequences accepted.

The decision is less greenfield than it looks, and that is what makes an ADR the right
artefact rather than a policy essay. Three things already exist:

- **Keyboard deck advancement works today.** `src/components/FeedContainer.tsx:675` handles
  `ArrowRight`, `:687` handles `ArrowLeft`, `:654` handles `Escape`. e02s02's browser harness
  measured this directly: the keyboard path moves the deck and, unlike swipe, emits no
  `DECK_OPENED` — an existing behavioural gap this ADR should name, not paper over.
- **Reduced motion is partly honoured.** `src/index.css:150` disables the skeleton shimmer,
  `FeedContainer.tsx:302` suppresses the help overlay, `:479` skips the loader transition.
  Three call sites, chosen ad hoc rather than against a stated level.
- **The impeccable brief flagged swipe-only advancement as a P2** with no keyboard equivalent.
  That claim is now out of date in one direction: the keyboard path exists. The brief has not
  been updated, which is exactly the kind of contradiction between brief and decision record
  this story is charged with clearing.

Deciding the standard is what unblocks implementing one: without a level, every future
`prefers-reduced-motion` check is a coin flip.

## 5. Solution and main flow

Write the first ADR in this repository, then make the brief agree with it.

1. `specs/adr/ADR-0001-accessibility-posture.md`, in context / decision / consequences shape.
   Working assumption for a consumer beta is **WCAG 2.2 AA**, scoped to the feed and the media
   viewer — but the ADR is where that is argued and fixed, not assumed here.
2. The ADR records the keyboard model for deck advancement **as implemented** (the
   `FeedContainer` handlers above) and states the intent for controls that have no keyboard
   path yet.
3. It records that `aria-hidden="true"` on decorative surfaces (the intro fan,
   `IntroCard.tsx:232`) is a deliberate decision, not an omission.
4. The `Undecided:` line in `PRODUCT.md:48` is replaced with a pointer to ADR-0001, so brief
   and decision record cannot disagree.
5. A gap list — what the decision does **not** yet satisfy — so the next epic inherits a real
   backlog instead of a green-looking ADR.

## 6. Constraints and alternative flows

- **No ADR exists anywhere in this project**, so "follow the shape already used elsewhere"
  cannot mean internal precedent. Use context / decision / consequences — the bigpowers ADR
  convention — and let ADR-0001 *become* the precedent.
- **The ADR is a decision, not an implementation.** Choosing AA does not make the feed
  conform, and the document must not read as if it does. Task 3 exists precisely to record the
  distance between the two.
- The `Story:` of a decision is scope: this story decides and records. Fixing the DCR/telemetry
  asymmetry between swipe and keyboard is telemetry work, not accessibility work, and belongs
  in e02's follow-up.
- The chosen level must be defensible against the app's actual stack: React + Vite, mobile-first
  swipe surface, `dist/assets/aistudio/` vendored assets excluded from consideration.

## Requirements

#### ADDED: A chosen conformance level with consequences
`specs/adr/ADR-0001-accessibility-posture.md` names a WCAG level, scopes it to named surfaces,
records the keyboard model for deck advancement, and states what the decision costs.

#### MODIFIED: PRODUCT.md agrees with the decision record
**Before:** `PRODUCT.md:48` claims no standard has been committed to.
**After:** the line points at ADR-0001; the string `Undecided: no accessibility standard` is
gone.

#### ADDED: An honest gap list
**Before:** an ADR that reads like conformance.
**After:** the document states what is decided but not yet implemented, so the next epic
inherits a backlog rather than a false green.

## 17. Acceptance Criteria

```gherkin
Scenario: A named level is chosen with consequences recorded  [FAILS — specs/adr/ holds only .gitkeep]
  Given the beta exit criterion requires a decided posture
  When specs/adr/ADR-0001-accessibility-posture.md is read
  Then it names a conformance level
  And it has context, decision and consequences sections

Scenario: The brief no longer contradicts the ADR
  Given ADR-0001 exists
  When PRODUCT.md is read
  Then no line claims accessibility standards are undecided
  And the posture line cites ADR-0001

Scenario: The keyboard model is described as implemented
  Given FeedContainer.tsx:675 and :687 already handle ArrowRight and ArrowLeft
  When the ADR describes deck advancement
  Then it records the existing keyboard path rather than proposing one from scratch
  And it states which controls still lack a keyboard path

Scenario: The gap list survives the ADR being green
  Given the decision commits to a level the code does not yet meet
  When the ADR is read
  Then an explicit list of unmet obligations appears under consequences
```

## Implementation Steps

1. **Task 1 — write the ADR.** `specs/adr/ADR-0001-accessibility-posture.md`: conformance level
   (working assumption WCAG 2.2 AA for a consumer beta), scope of the swipe-only pattern,
   keyboard model for deck advancement. Verify:
   `test -f specs/adr/ADR-0001-accessibility-posture.md`
2. **Task 2 — clear the PRODUCT.md contradiction.** Replace the `Undecided:` line with a
   pointer to the ADR. Verify:
   `! grep -q 'Undecided: no accessibility standard' PRODUCT.md`
3. **Task 3 — record what is not yet satisfied.** Gap list under consequences. Verify:
   `grep -qiE 'consequences' specs/adr/ADR-0001-accessibility-posture.md`

## Verification Script

```bash
test -f specs/adr/ADR-0001-accessibility-posture.md
grep -qiE 'WCAG|conformance' specs/adr/ADR-0001-accessibility-posture.md
! grep -q 'Undecided: no accessibility standard' PRODUCT.md
grep -q 'ADR-0001' PRODUCT.md
bash scripts/validate-specs-yaml.sh
```

Story-level gate: `test -f specs/adr/ADR-0001-accessibility-posture.md && ! grep -q 'Undecided: no accessibility standard' PRODUCT.md`

## Measurements

Filled during implementation, from the documents themselves:

```
ADRs before 0
ADRs after 1            (specs/adr/ADR-0001-accessibility-posture.md, 231 lines)
unmet obligations listed 10
cited file:line refs in the ADR 17 sites, 0 out of range (verified by script)
prior measurements recorded as unreproducible 2 (3.94:1 green-on-paper, 3.12:1 #B98A2F tag)
```

Plan-time reference: `ls specs/adr/` returns only `.gitkeep`; `grep -n Undecided PRODUCT.md`
returns one line, `:48`.

## Out of scope

- Implementing conformance. Screen-reader semantics, focus order, and contrast remediation are
  follow-on work against whatever level this ADR picks.
- Closing the swipe/keyboard telemetry asymmetry found by e02s02's harness. Named here because
  the ADR is the place a reader will look for it.
- Machine-checked a11y in CI (e.g. an axe run). That needs the live-browser gate from e01s01 to
  land first, and its own story.
- Motion policy beyond what `prefers-reduced-motion` already covers.

## Risks

- **A decision that overpromises.** Committing to AA in prose while the feed meets none of its
  success criteria reads as greenwash. Mitigation: task 3 is mandatory and its `verify` checks
  the consequences section exists.
- **The ADR contradicts the impeccable brief.** The brief still calls the deck swipe-only.
  Mitigation: the brief is updated in the same commit, and acceptance requires the contradiction
  to be gone.
- **Choosing a level nobody can afford.** WCAG AA on a swipe-first mobile feed implies focus
  management the code does not have. Mitigation: the gap list makes the cost visible at decision
  time rather than at beta exit.
