# Verification audit — e01s02, "Functional text meets the 11px legibility floor"

**Date:** 2026-11-28
**Story:** `specs/epics/archive/e01-feed-design-completion/e01s02-tasks.yaml`
**Branch:** `fix/e01s02-legibility-floor` (base `3aad814`)
**Baseline it changes:** `specs/verifications/FEED_AUDIT_BASELINE.md`
**Tests:** `tests/legibilityFloor.test.ts` (4) + the changed expectations in `tests/feedAuditGate.test.ts` (18)

## Verdict

**PASS.** The two rules this story owns no longer fire on the served `/feed` route, measured rather
than asserted, and the label they came from now has one definition.

## Measured evidence

| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | clean |
| Lint | `npm run lint` | 0 errors, 49 warnings (all pre-existing; count unchanged from e01s01) |
| Unit + contract | `npm test` | 489 run / 485 pass / **0 fail** / 4 skipped |
| Coverage gate | `npm run test:coverage` | exit 0 against the 80% line floor |
| Live gate, run 1 | `npm run feed:audit` | `text-occlusion` ×2, `straggler` ×2 advisory, exit 2 |
| Live gate, run 2 | `npm run feed:audit` | identical |
| Live gate, run 3 | `npm run feed:audit` | identical |
| Mutation battery | `npm run feed:audit:battery` | 26 controls, **26 biting**, exit 0 |
| Static UI detect | `npx impeccable@4.11.1 detect <changed .tsx>` | no findings, with the tool's own caveat that regex-only file scanning undercounts and cannot run element rules |
| Render at 390×844 | headless screenshot of `/feed` + an isolated pill row | see *What the render showed* |

`undersized-ui-text` and `tiny-text` appear **zero** times in all three live runs. Before the change
the same command reported `undersized-ui-text` ×4 and `tiny-text` in 2 of 3 runs.

## What changed, and why it is the minimum

| Site | Before | After |
|---|---|---|
| `src/components/cards/IntroCard.tsx:355`, `:358` | `text-[10.5px] sm:text-[11px]` — 10.5px on the shipping viewport, the `sm:` override never reached 390px | `text-[12px]` |
| `src/components/cards/NarrativeHookCard.tsx:354`, `src/components/cards/StatementTwistCard.tsx:99` | hand-rolled `text-[10px]` pill, copied twice | `<DisputeLabel variant="pill">` |
| `src/components/cards/SummaryCard.tsx:288` | `text-[11px] tracking-[0.14em]` bare run, a third treatment of the same datum | `<DisputeLabel variant="bare">` |
| `src/components/DisputeLabel.tsx` | did not exist | size, family, colour and tracking in one `BASE`; `pill` adds border/padding/`leading-none`, `bare` adds `whitespace-nowrap` |

No token, no new abstraction layer, no configuration. The module exports a component and a variant
type because the two treatments are genuinely different in one respect that has to survive.

## Premise corrections

1. **`tiny-text` was not deck-dependent.** The baseline recorded it as "intermittent, not pinned to
   a line yet; reproduces on a deck whose body block renders at the label size", and the count did
   move (absent, present, present across three runs). After the floor fix it still fired while a
   probe of every rendered text node under 12px found *nothing*. The finding named the two principle
   chips — the elements this story had just raised to 11px — because the detector classifies those
   uppercase mono runs as body copy, whose threshold is 12px. The intermittency was the intro card
   being on screen or off it, not the deck's prose. The explanation that sounded like a cause was a
   story told about a number nobody had measured element by element.

2. **`SummaryCard` "is not reported" described a defect, not an absence.** The previous baseline said
   the 11px SummaryCard twin "is not reported". True of the detector, and the wrong conclusion: the
   same `topic.disputeLabel` was visibly different on adjacent cards in one deck. The fix adopts the
   pills onto SummaryCard's treatment rather than leaving a difference the gate happens to miss.

3. **The render contract was right and I was wrong about where the component lives.** `DisputeLabel.tsx`
   first landed in `src/components/cards/`, and `tests/mediaRenderContract.test.ts` immediately failed:
   it enumerates that directory and requires every file in it to be a mountable card type with a
   gradient plate. A chip is not a card. The file moved to `src/components/`; the contract was not
   relaxed and no exclusion list was added.

4. **`text-right` on the bare variant was dead weight** — the footer row is a flex container, so it did
   nothing — and `leading-none` belonged to the pill alone, since it is what pins chip height to the
   padding box. Both removed after the headless render comparison rather than before it.

## Controls added, and what turns each one red

| Assertion | Red when |
|---|---|
| no card renders below the 11px floor | any `text-[Npx]` with N < 10 appears in `src/components/cards/*.tsx`; verified by restoring `text-[10px]` into a pill |
| the dispute label has one definition | a card hardcodes its own class string instead of importing the shared module, or the module disappears |
| one tracking value, one size | the shared module grows a second size or a second tracking |
| principle chips are ≥ 12px | a chip drops back to the 11px floor and the detector's `tiny-text` returns |
| baseline counted table excludes the fixed rules, Resolutions explains them | a rule silently disappears from the table without a written resolution |
| the retired deck-dependence line may only appear as a retraction | the doc starts explaining the count by deck again |
| battery control 26 anchor exists | the baseline rows renumber without retargeting the control (this one fired in this session and was fixed) |

## Known gaps, stated rather than hidden

- The live gate depends on a dev server and a browser, so the "zero undersized-ui-text" fact is not a
  CI assertion; the CI-verifiable part is the static floor test plus the baseline-document contract.
- The detector classifies uppercase mono chips as body copy. I did not try to convince it otherwise
  (no `ignoreRules`, no comment pragma), because the cheaper fix was to put the text on a size that
  satisfies the stricter of the two rules. If a future label legitimately wants 11px, this test will
  fail and someone has to make that judgement deliberately.
- `text-occlusion` ×2 remains, owned by e01s03, and `cream-palette` remains waived with the reasoning
  in the baseline's Resolutions section.
- The e01s02 acceptance criterion about "the same label on two card types" is enforced by a source-level
  test, not a rendered-pixel comparison. A visual diff harness would be the stronger control; this repo
  does not have one.

## External review

Reviewed by a fresh `package:reviewer` and `package:critic` pair (agent_team run `r6`) with read-only
tools over `.review/e01s02.diff` and the tree. Findings, and what was done with each, are appended
below.
