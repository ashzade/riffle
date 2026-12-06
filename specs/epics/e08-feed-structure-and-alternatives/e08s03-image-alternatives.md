# Story e08.3 — Every image answers for itself: a written decorative-or-content decision per <img> surface

**type:** dev
**risk:** P2
**context:** domain
**bcps:** 2
**spec:** `e08s03-image-alternatives.md`
**tasks:** `e08s03-tasks.yaml`
**epic:** e08 · **delta:** MODIFIED · **depends_on:** —

## 1. Business narrative

Exit criterion 3 of the epic and ADR-0001 obligations 7 and 10 — obligation 10 reads correctly
as the decorative-declaration decision (the capsule's animation_boundary block mislabels it as
reduced motion; reduced motion is ADR item 3, already shipped in e09). Four `<img>` surfaces
exist in `RiffleMediaViewer.tsx`: two decorative, two with `card.title` alt.

The planner's material finding: `card.mediaCaption` already exists and ships UNUSED by any
component — declared `src/types/index.ts:37`, populated from Wikipedia
(`wikipediaService.ts:143 :286 :449`), delivered through `feedService.ts:211 :419`, with dozens
of real seed captions. So `mediaCaption || card.title` is a live honest-description ladder that
needs ZERO upstream metadata edits (capsule constraint 4 honored).

### Decision before code

Decision record: **specs/adr/ADR-0002-media-text-alternatives.md** (ADR-0001 is the only
existing ADR at plan time). One decorative-or-content decision with a reason per surface:

| Surface | Decision | Reason |
|---|---|---|
| Video poster `:1040-1042` (`alt=""` + aria-hidden) | **Decorative** | Transient pre-first-frame placeholder, `pointer-events-none`; the real video follows and carries the content |
| YouTube poster `:1187-1189` (`alt=""` + aria-hidden) | **Decorative** | Sits behind the live iframe which is the real content |
| Subject image `:1281-1284` (`alt={card.title}`, role="button" `:1289`, tabIndex `:1290`, aria-label override `:1291`) | **Content** — `card.mediaCaption \|\| card.title` | It is the informational image; its aria-label (`:1291`) currently SILENTLY OVERRIDES alt for assistive tech and must name the same description |
| Full-image modal `:1407-1409` (`alt={card.title}`) | **Content** — `card.mediaCaption \|\| card.title` | The enlarged informational view of the same subject |

Premise corrections carried from the slice (verified at HEAD):

- All four capsule alt line numbers drifted 18-24 lines; actuals are the table's anchors.
- The subject image's aria-label overrides its alt — the record covers BOTH attributes on that
  element so no attribute silently overrides the decided one.

## 5. Zoom-out (module purpose, callers, contracts)

- **RiffleMediaViewer.tsx** — purpose: render proxied media for a card (poster/video/YouTube
  embed, subject image, full-image modal with report/replace flow). Callers: card components.
  Contracts: the four `<img>` alt/aria-hidden/aria-label attributes are the a11y surface this
  story changes; the report/replace flow and modal behavior are untouched.
- **tests/mediaAltPolicy.test.ts** — purpose: pin the four-site contract so the policy cannot
  rot silently; the fifth-`<img>` guard reuses the established hardcoded-copy-guard pattern
  (minimal-footprint rule 4), not a new mechanism.

Slopcheck: no external packages. [OK]

## 6. Constraints and alternative flows

- Constraint 4: zero upstream metadata edits — the mediaCaption ladder consumes data that
  already ships.
- The aria-label/alt reconciliation must not regress the button role's accessible name for the
  subject image (the aria-label is the button's name; it must equal the decided description).

## Requirements

#### MODIFIED: <img> alt contracts in RiffleMediaViewer
**Before:** Two decorative sites (`alt=""` + aria-hidden, contract OK); two content sites with
`alt={card.title}` while `mediaCaption` ships unused; the subject image's aria-label silently
overrides alt.
**After:** Both content sites render `card.mediaCaption || card.title`; the subject image's
aria-label names the same description; the four-site contract is pinned by
`tests/mediaAltPolicy.test.ts` including a fifth-`<img>` guard.

## 17. Acceptance Criteria

1. ADR-0002 records one decorative-or-content decision with a reason for each of the four
   surfaces, states the `mediaCaption || card.title` ladder, and explains why mediaCaption
   requires no upstream metadata change.
2. Both content sites render `card.mediaCaption || card.title`; the subject image's aria-label
   names the same description.
3. `tests/mediaAltPolicy.test.ts` fails if any site changes its alt/aria-hidden contract or if
   a fifth `<img>` appears in src/ without a decision.

## Implementation Steps

1. Write `specs/adr/ADR-0002-media-text-alternatives.md` per the decision table → verify:
   `ls specs/adr/ | grep -qi "media" && grep -qi decorative specs/adr/*media*.md && grep -q mediaCaption specs/adr/*media*.md`
2. RED then GREEN: `tests/mediaAltPolicy.test.ts` pins the four-site contract (fifth-img guard
   via the established pattern); implement the mediaCaption ladder and aria-label reconciliation
   → verify: `npx tsx --test tests/mediaAltPolicy.test.ts && grep -q "mediaCaption || card.title" src/components/media/RiffleMediaViewer.tsx && npm run typecheck`
3. Full preflight → verify: `npm run typecheck && npm run lint && npm test`

## Verification Script (Step-by-Step)

1. `npx tsx --test tests/mediaAltPolicy.test.ts` — green.
2. `npm run typecheck && npm run lint && npm test` — green.

## Out of scope

- Upstream metadata enrichment (constraints: zero edits); fetching captions for cards that lack
  them is a data-pipeline story.
- e08s01 (heading outline) and e08s02 (no-drag probe) — sibling stories.

## Risks

- Cards without mediaCaption fall back to card.title — the ladder degrades to today's behavior,
  never to an empty alt on a content image.
- The fifth-img guard could false-positive on decorative background images added later — the
  guard's job is to force a decision, and the test message names the site.

## Status

Planned. Tasks 1-3 pending per the ledger.
