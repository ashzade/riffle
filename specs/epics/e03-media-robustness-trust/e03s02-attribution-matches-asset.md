# Story e03.2 — The licence badge describes the asset actually on screen

**type:** fix
**risk:** P2
**context:** trust
**bcps:** 2
**spec:** `e03s02-attribution-matches-asset.md`
**tasks:** `e03s02-tasks.yaml`
**epic:** e03 · **delta:** MODIFIED · **depends_on:** e03s01

## 1. Business narrative

Two pieces of the media viewer answer the same question — *"what is this image, and what may
I do with it?"* — from different inputs, and they can disagree.

The text is computed with the display state in mind (`src/components/media/RiffleMediaViewer.tsx:834-836`):

```
const attributionText = usingLeadPoster
  ? topicLeadAttribution || card.leadAttribution || 'Public Domain Archive'
  : card.mediaAttribution || card.leadAttribution || card.mediaSource || 'Public Domain Archive';
```

The badge is not (`:291-297`):

```
const licenseBadge = React.useMemo(() => {
  const a = (card.mediaAttribution || card.leadAttribution || '').toLowerCase();
  if (/public domain|cc0/.test(a)) return 'Public Domain';
  if (/cc by-sa|cc-by-sa/.test(a)) return 'CC BY-SA';
  if (/cc by|cc-by/.test(a)) return 'CC-BY';
  return 'Public Domain';
}, [card.mediaAttribution, card.leadAttribution]);
```

`usingLeadPoster` is set at `:238` when the card has no poster of its own and the topic's lead
image is displayed instead. On that rung the sheet credits `topicLeadAttribution` while the
badge classifies `card.mediaAttribution` — a different file. The dependency array omits
`topicLeadAttribution` entirely, so the memo cannot even recompute when the poster swaps.

The second defect is worse than the first, and it is the terminal branch. Any attribution
string the three regexes do not recognise returns `'Public Domain'`, and `licensePlain` then
maps that badge to *"Free to use for anything — no restrictions."* (`:307-308`). An unknown
licence is reported to the reader as the most permissive licence that exists. On a product
whose stated differentiator is source trust — the IntroCard literally advertises *No AI
Summaries* and *Creative Commons Media* — asserting a licence the app has not seen is a defect
in the claim, not a display glitch.

## 5. Solution and main flow

Make the badge read the same string the sheet shows, and make silence look like silence.

1. Extract one resolved-attribution expression used by both `attributionText` and
   `licenseBadge`, branching on `usingLeadPoster` in a single place so the two cannot drift.
2. Add `topicLeadAttribution` to the memo's dependency array. Omitting it is what lets the
   badge go stale across a poster swap.
3. Replace the `return 'Public Domain'` fallthrough with an unknown state. Its plain-language
   line says the terms were not stated. The three recognised patterns stay as they are.
4. Pin both behaviours in tests: badge equals sheet attribution on the lead-poster rung, and an
   unrecognised string renders the unknown state rather than a permissive claim.

## 6. Constraints and alternative flows

- **Do not guess licences from partial matches.** `if (/cc/.test(a)) return 'CC-BY'` would cut
  unknown-state noise and raise the wrong claim. Narrowing the regexes is out of scope; the
  unknown state absorbs what they miss.
- `'Public Domain Archive'` (`:835`, `:836`) is a fallback **source name**, not a licence claim.
  The two are easy to conflate in this file; this story leaves the name and changes the claim.
- The badge is rendered at `:864` and its plain line at `:869`; the raw attribution string only
  appears in the expandable details at `:874`. The unknown state must be legible in the collapsed
  view, which is what a reader acts on.
- The lead-poster rung is one of several `effectivePosterSrc` sources (`:643` lists the inputs).
  This story fixes the badge's inputs, not the poster-selection ladder.
- Alternative considered: keep asserting Public Domain and add a tooltip hedging it. Rejected —
  a hedge next to a confident claim still leaves the claim on screen.

## Requirements

#### MODIFIED: The badge follows the displayed asset
**Before:** `licenseBadge` reads only `card.mediaAttribution || card.leadAttribution` and never
sees `topicLeadAttribution`, so on the lead-poster rung it classifies a file that is not on
screen.
**After:** badge and sheet derive from one resolved-attribution expression, and the memo
depends on every input that expression reads.

#### MODIFIED: An unseen licence is reported as unseen
**Before:** any unrecognised attribution string yields the badge `Public Domain` and the line
"Free to use for anything — no restrictions."
**After:** unrecognised attribution yields an unknown state whose plain-language line says the
terms were not stated. The three recognised patterns are unchanged.

#### ADDED: Both behaviours are pinned in tests
Badge-equals-sheet on the lead-poster rung, and unknown-state rendering for a string the
patterns do not match.

## 17. Acceptance Criteria

```gherkin
Scenario: The badge credits what the reader sees  [FAILS — the badge memo never reads topicLeadAttribution]
  Given a card with no poster whose topic lead image is displayed
  When the viewer renders attribution
  Then the licence badge is computed from the same string the sheet shows

Scenario: Unrecognised attribution asserts no licence
  Given a card whose mediaAttribution matches none of the three patterns
  When the badge renders
  Then it shows the unknown state
  And the plain-language line does not claim the asset is free of restrictions

Scenario: Recognised licences still resolve as before
  Given attribution strings for CC0, CC BY-SA and CC BY
  When the badge renders
  Then each resolves to its existing badge name

Scenario: A poster swap recomputes the badge
  Given the viewer switches from a card poster to the topic lead poster
  When attribution updates
  Then the badge recomputes rather than holding the previous card's licence
```

## Implementation Steps

1. **Task 1 — share one resolved-attribution expression** between `licenseBadge` and
   `attributionText`, honouring `usingLeadPoster`, and add `topicLeadAttribution` to the memo
   dependencies. Verify:
   `sed -n '288,300p' src/components/media/RiffleMediaViewer.tsx | grep -q 'usingLeadPoster\|topicLeadAttribution'`
2. **Task 2 — stop asserting an unseen licence.** Replace `return 'Public Domain'` with an
   unknown state; keep the three recognised patterns. Verify:
   `! grep -q "return 'Public Domain';" src/components/media/RiffleMediaViewer.tsx`
3. **Task 3 — pin both behaviours in tests.** Verify:
   `grep -rq 'usingLeadPoster' tests/ && grep -rqiE 'not stated|unknown' tests/`

## Verification Script

```bash
! grep -q "return 'Public Domain';" src/components/media/RiffleMediaViewer.tsx
sed -n '288,300p' src/components/media/RiffleMediaViewer.tsx | grep -q 'usingLeadPoster\|topicLeadAttribution'
npm test 2>&1 | grep -E '^# (tests|pass|fail)'
npm run typecheck && npm run lint
```

Story-level gate: `! grep -q "return 'Public Domain';" src/components/media/RiffleMediaViewer.tsx && sed -n '288,300p' src/components/media/RiffleMediaViewer.tsx | grep -q 'usingLeadPoster\|topicLeadAttribution'`

## Measurements

Filled during implementation, from runs of the code:

```
tests before 426
tests after  <n>
```

Plan-time reference: `npm test` is 426 tests / 422 pass / 0 fail on
`fix/dcr-depth-conversion-closure`. Task 3 adds the first tests that assert anything about
licence claims; `grep -rln "licenseBadge" tests/` returns no files today.

## Out of scope

- Provenance plumbing to fetch real licence metadata per asset. That is a pipeline feature;
  this story makes the UI honest about what it does and does not know.
- The `'Public Domain Archive'` source-name fallback strings.
- e03s01's render contract. The blank-plate proof and the licence claim are independent defects.
- Rewidening the attribution regexes.

## Risks

- **The unknown state looks like a regression to readers** who saw confident badges everywhere.
  Mitigation: copy matters — the line should say terms were not stated, not that something
  failed.
- **Shared expression changes the collapsed sheet's text** on non-lead-poster rungs. Mitigation:
  keep the existing `||` order for that branch verbatim; only the lead-poster branch and the
  badge's input change.
- **Stale memo bugs reappear** if a future input joins the ladder. Mitigation: acceptance's
  fourth scenario pins recomputation, and one shared expression makes the dependency list
  reviewable in one place.
