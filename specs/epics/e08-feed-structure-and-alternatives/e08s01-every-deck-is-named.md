# Story e08.1 — Every deck is named: the heading outline says where one topic ends, on the served page

**type:** dev
**risk:** P2
**context:** domain
**bcps:** 4
**spec:** `e08s01-every-deck-is-named.md`
**tasks:** `e08s01-tasks.yaml`
**epic:** e08 · **delta:** MODIFIED · **depends_on:** —

## 1. Business narrative

A screen-reader user swiping through the feed cannot hear where one topic ends and the next
begins. The served page has a flat, duplicated heading outline: every card variant renders its
topic title as an `<h1>`, no deck region carries an accessible name, and the windowed adjacent
slide renders the SAME topic title a second time at the same level. TopicHeader — the component
that looks like the deck header — is orphaned (never imported by any file in `src/`).

Rendered-outline evidence at slice-plan time (headless Chrome, 390x844, served page,
`/tmp/e08s01-outline-probe2.mjs`):

```
h1  Riffle                    (IntroCard:290 wordmark, row 1)
h1  Rhinogradentia            (row 2 — active card)
h1  Rhinogradentia            (row 2 — windowed adjacent slide, duplicate)
h1  Seven Whistlers           (row 3 — active card)
h1  Seven Whistlers           (row 3 — windowed adjacent slide, duplicate)
h2  Shuffling new stories     (LoadingSlide:199)
— every <section>: aria-labelledby = null, aria-label = null
```

Exit criterion 1 of the epic: "The served deck screen exposes a heading outline in which a deck
boundary is audible, and the fifteen same-level titles are resolved; asserted on the rendered
page." The fix is a naming job (capsule constraint 1), not a DOM restructure: one deck-level
heading per topic row inside the existing `<section>` (TopicRow.tsx:604), card titles demoted
beneath it, the section named. The gate reuses the proven e09s02 pattern — probe → graded line
from the probe's own return value → mutation-proven red — never a vacuous pass.

### Decision before code (task 1 of the tasks.yaml)

Settled in plan-work against the rendered outline above, not guessed at slice time.

**Mechanism: neither of the two candidate options from the capsule — a new sr-only deck-level
`h2` inside each TopicRow section + `aria-labelledby` on the existing section.**

Why not the alternatives:

- **Row-level h1 per deck row (rejected):** produces N sibling top-level h1s (one per deck row),
  recreating exactly the flat run of same-level titles this story exists to resolve — at the deck
  level. The rendered outline shows the failure mode already: h1 siblings with no boundary.
- **Promote TopicHeader's h2 (rejected):** TopicHeader is ORPHANED — `grep -rn "<TopicHeader\|from.*TopicHeader"
  src/ tests/` matches only its own definition (TopicHeader.tsx:20). Promoting it means mounting a
  dead component inside every row: DOM restructuring beyond naming (capsule constraint 1) and a
  re-opening of the e07-era header-routing decisions. The "inversion" the capsule describes
  (h2 above h1s) does not exist at runtime because the component never renders. Recorded as a
  premise correction; the orphan file itself is left untouched (out of scope).

**Target outline (feed surface, post-fix):**

```
h1  Riffle                     IntroCard:290 wordmark — stays h1; the one page-level title
  h2  <topic display name>     NEW sr-only deck heading, one per TopicRow section,
                               id="deck-heading-<topic.id>"; section gets aria-labelledby → it
    h3  <card title>           the 12 card-title h1 sites demoted to h3 (windowed duplicates
                               land here too — sibling noise within one NAMED deck, no longer a
                               same-level flat run of top-level titles)
```

**All 19 heading sites (critic fix 3 — the decision must name every site):**

| Site | Now | After | Why |
|---|---|---|---|
| IntroCard.tsx:290 | h1 | **h1 (stays)** | wordmark = the one global page title |
| IntroCard.tsx:117 | h1 | **h1 (stays)** | dev-time premise correction: the wordmark's WIDE-layout variant, mutually exclusive with :290 — IntroCard renders no topic title at all |
| NarrativeHookCard.tsx:454,507,533,600,636 | h1 ×5 | **h3 ×5** | card titles |
| StatementTwistCard.tsx:188,227,245,309,337 | h1 ×5 | **h3 ×5** | card titles |
| SummaryCard.tsx:483,532 | h1 ×2 | **h3 ×2** | card titles |
| LoadingSlide.tsx:110 | h1 | **h1 (stays)** | loading surface title; mutually exclusive state with the feed surface |
| TopicHeader.tsx:42 | h2 | **untouched** | orphaned — never rendered; see above |
| LoadingSlide.tsx:199 | h2 | **h2 (stays)** | loading sub-heading under the surface h1 |
| RetiredLandingCard.tsx:39 | h2 | **h2 (stays)** | sub-heading; the feed surface's wordmark h1 is the page level |
| SavedDrawer.tsx:89 | h2 | **h2 (stays)** | drawer region title |

Net: 15 h1 sites → 3 (wordmark ×2 mutually-exclusive layouts + loading title); 12 → h3; 1 new
sr-only h2 per deck row; 4 h2 sites unchanged (one orphaned). No h1 is re-created; no heading
level jumps.

Dev-time correction (e08s01, develop): the slice-time table classified IntroCard:117 as a card
hook title; at develop it reads `Riffle` — the wide-layout wordmark, mutually exclusive with
:290 by layout branch. IntroCard renders no `topic.displayName`, so it has zero card-title
sites. Card-title demotions are therefore 12, not 13; wordmark sites kept are 2, not 1.

**Probe shape (task 4):** the rendered-page gate asserts the GLOBAL outline, per the critic's fix 3:
every visible (non-aria-hidden) deck section resolves `aria-labelledby` to an element carrying the
topic display name; the feed surface has exactly one h1 (the wordmark); no card variant renders
an h1; loading/retired/saved headings appear only in their own surface states at their decided
levels. Load failure or zero inspected sections exits 1 — harness failure, never a vacuous pass.

Premise corrections carried from the slice (verified at HEAD):

- The capsule's "15 h1" count is exact; the "TopicHeader h2 above them" inversion does not exist
  at runtime — the component is orphaned. The flat-outline claim holds; the inversion claim does not.
- The capsule's "<section> at FeedContainer.tsx:1003" is wrong at HEAD: the deck section is
  TopicRow.tsx:604; FeedContainer's only `<section` is the aria-hidden placeholder at :1043.
- Rendered, a topic title appears TWICE per deck row (active + windowed adjacent card); the
  source grep counts 15 static sites but the runtime duplicate is a separate duplication axis
  the demotion resolves as a side effect (both land as h3 siblings inside the named deck).
- IntroCard:117 is the wide-layout wordmark, not a card title (dev-time correction above).

## 5. Zoom-out (module purpose, callers, contracts)

- **TopicRow.tsx** — purpose: one topic deck as a snap row: slide windowing (`SLIDE_WINDOW_*`),
  keyboard arrow routing registration, help-control, carousel scroller. Callers: FeedContainer
  (maps topics → rows). Contracts to preserve: single-child carousel DOM (constraint 1),
  aria-hidden windowing for off-window slides, `onRegisterHorizontalNav` callback, telemetry
  funnel hooks. The new heading is one sr-only node inside the existing section — the only DOM
  addition the story makes.
- **Card variants** (IntroCard, NarrativeHookCard, StatementTwistCard, SummaryCard) — purpose:
  render one slide for one fact kind; titles derive from `topic.displayName` or the headline.
  Callers: TopicRow's `slides.map`. Contracts: layout classes are per-variant; the fix changes
  ONLY the tag name (h1→h3), keeping every className — visual layout must not move.
- **scripts/a11y-audit.sh** — purpose: the a11y gate orchestrator. Callers: developers/CI via
  `npm run a11y:audit`. Contracts: `scan_viewport` resolver pattern, graded lines shaped like
  `"<name>: N ..."` feeding the verdict and exit code; probes never route through the axe reporter
  (e09s02 task 2's trap).

Slopcheck: no external packages — the probe reuses the existing headless-browser harness. [OK]

## 6. Constraints and alternative flows

- Constraint 1 (capsule): naming work, not DOM restructure — honored: one sr-only h2 per row +
  tag-name demotions. The carousel's single-child-per-row DOM is untouched; no list semantics.
- Visual regression risk: demoting h1→h3 changes inherited UA styles if any class list relies on
  tag selectors — the classes are explicit font/size utilities on every site, so layout should not
  move; the mutation probe and the existing visual audits cover it.
- Alternative flow: if the deck heading must be visible (not sr-only), that is a design change
  beyond this story's budget — out of scope.

## Requirements

#### MODIFIED: Heading outline of the served deck screen
**Before:** Flat outline — 15 static h1 sites (13 card titles + wordmark + loading title),
runtime duplicates per deck row (active + windowed adjacent card), zero named deck sections
(`grep -rn "aria-labelledby" src/` = 0 hits).
**After:** One named deck section per topic row (`aria-labelledby` → sr-only h2 with the topic
display name); card titles demoted to h3; the feed surface has exactly one h1 (wordmark); the
global outline is asserted on the rendered page by a graded gate line.

## 17. Acceptance Criteria

1. Given the served feed, Then the heading list shows one deck-level heading per topic row with
   card titles beneath it; no flat run of same-level top-level titles.
2. Given the target outline decision above, Then every one of the 15 h1 sites and every one of the
   4 h2 sites is named (this table is the record).
3. Given TopicRow's deck section, Then it carries an accessible name derived from the topic's
   display name, and `grep -rn "aria-labelledby" src/` is no longer 0 hits.
4. Given `scripts/lib/heading-outline-page.js` wired into `npm run a11y:audit` via `scan_viewport`,
   Then a graded line in the established shape reaches the verdict, graded from the probe's own
   return value.
5. Given a fixture that re-adds a card h1 or strips a deck section's name, Then the run is red
   naming the deck — mutation-proven.
6. Given the probe fails to load the page, Then the run exits 1 (harness failure, not vacuous pass).
7. The carousel's single-child-per-row DOM is untouched; no list semantics added.

## Implementation Steps

1. Decision recorded (this spec, "Decision before code") → verify: `grep -q "e08s01" specs/epics/e08-feed-structure-and-alternatives/e08s01-*.md`
2. RED: `tests/headingOutline.test.ts` asserts the post-fix tree — no card variant renders an h1,
   the deck section carries `aria-labelledby`, the decision table holds → verify: `npx tsx --test tests/headingOutline.test.ts` (fails before GREEN)
3. GREEN: sr-only deck h2 + section `aria-labelledby` in TopicRow.tsx; demote the 13 card h1
   sites to h3 (tag only, classNames untouched) → verify: `npx tsx --test tests/headingOutline.test.ts && npm run typecheck`
4. Gate: `scripts/lib/heading-outline-page.js` asserting the global rendered outline; wire into
   a11y-audit.sh reusing `scan_viewport`; graded line from the probe's own return value; load
   failure exits 1 → verify: `bash scripts/a11y-audit.sh` prints the graded heading-outline line
5. Mutation-prove: fixture re-adding a card h1 / stripping the section name turns the run red
   naming the deck; restore → green; full preflight → verify: `bash scripts/a11y-audit.sh && npm test && npm run typecheck && npm run lint`

## Verification Script (Step-by-Step)

1. Start the server (`npm run dev`), open http://localhost:3000 in a headless browser at 390x844.
2. Run `bash scripts/a11y-audit.sh` — expect the new graded line (e.g. `heading-outline: N deck(s)
   named, M card h1(s)`) among the pass lines, exit 0.
3. Temporarily re-add an `<h1` to any card variant (or delete the `aria-labelledby` attribute);
   re-run — expect red naming the offending deck/row; restore.
4. `npm test && npm run typecheck && npm run lint` — all green.

## Out of scope

- Visible (non-sr-only) deck headings — design change, separate story if ever wanted.
- Deleting or rewiring the orphaned TopicHeader.tsx — cleanup, not naming; recorded here so the
  orphan is a known artifact, not a surprise.
- Deduplicating the windowed adjacent slide's rendered title beyond the level demotion (both land
  as h3 inside the named deck).
- e08s02 (no-drag assertions) and e08s03 (image decisions) — sibling stories, own probes.

## Risks

- Demotion changes inherited UA heading styles if any site relies on tag selectors — mitigated:
  every site carries explicit font/size utility classes; the visual audits and mutation run catch
  a regression early (P2, display-only).
- The probe asserting the GLOBAL outline could couple to non-deck surfaces that only exist in
  some states (loading/retired/saved) — mitigated: those assertions are conditional on the
  surface state being present, and a missing surface is not a failure; an UNNAMED deck section is.
- `id="deck-heading-<topic.id>"` uniqueness — topic ids are stable pool keys; duplicates would be
  a data bug the probe's per-section resolution surfaces anyway.

## Status

Planned. Task 1 (decision) complete via this spec; tasks 2-5 pending per the ledger.
