---
name: Riffle
description: Flip through the odd and wonderful.
colors:
  forest-ink: "#10231A"
  riffle-green: "#1F7A4D"
  green-deep: "#18623D"
  green-deepest: "#134C2F"
  paper: "#F7F5EE"
  mint: "#CFE8D5"
  lime: "#C6F04A"
  marigold: "#F2B138"
  moss: "#5B6B61"
  dispute-ochre: "#8A6420"
typography:
  display:
    fontFamily: "Outfit, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontWeight: 600
  body:
    fontFamily: "'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontWeight: 400
  label:
    fontFamily: "'JetBrains Mono', monospace"
    fontWeight: 500
    letterSpacing: "0.06em"
rounded:
  full: "9999px"
  card: "24px"
  surface: "20px"
  tile: "18px"
spacing:
  xs: "6px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
components:
  button-primary:
    backgroundColor: "{colors.green-deep}"
    textColor: "{colors.paper}"
    rounded: "{rounded.full}"
    padding: "16px 36px"
  button-primary-hover:
    backgroundColor: "{colors.green-deepest}"
  chip-mint:
    backgroundColor: "{colors.mint}"
    textColor: "{colors.forest-ink}"
    rounded: "{rounded.full}"
    padding: "6px 14px"
  card-feed:
    backgroundColor: "#FFFFFF"
    textColor: "{colors.forest-ink}"
    rounded: "{rounded.card}"
    padding: "20px"
---

# Design System: Riffle

This file records the visual system **as it is implemented**, so agents and people changing the
feed extend something real instead of guessing. Every value below was read out of the code; the
line references are the normative source. Where the design is about to change, that is stated
rather than smoothed over.

## Overview

**The card is the page.** Riffle is a full-bleed vertical card feed — one deck per swipe — inside a
max-width reading column. Chrome is minimal and dark-on-light; the content's own imagery and the
category tints carry the colour, and the interface stays out of the way.

**Key characteristics:**

- A near-black green holds every word: `forest-ink` (`src/index.css:19`, 147 uses across the
  components).
- Green means "do this". `riffle-green` and its deeper pair `green-deep` / `green-deepest` are
  reserved for primary actions and the hover state of the app chrome (`src/App.tsx:1404`).
- Category identity is carried by tint, not by decoration: `mint`, `lime`, `marigold` fan out behind
  the intro card's stacked tiles (`src/components/cards/IntroCard.tsx:41-75`).
- Labels are mono, uppercase, and letterspaced — the one place the system looks like a system
  (`--font-mono`, `src/index.css:17`).
- Pills are the recurring shape: buttons and chips are fully rounded; cards are gently rounded.

## Colors

Nine tokens declared once, in `@theme` and mirrored to `:root` (`src/index.css:15-40`).

### Primary
- **Riffle green** (`#1F7A4D`): the action colour — hover states, focus rings, icon buttons.
- **Green deep** (`#18623D`) and **Green deepest** (`#134C2F`): the primary CTA and its hover. The
  pair is darker than the accent on purpose, so a button reads as pressable rather than as a
  highlight (`src/components/cards/IntroCard.tsx:190`).

### Secondary
- **Lime** (`#C6F04A`) and **Marigold** (`#F2B138`): category tints in the intro fan. Saturated, and
  only ever used as a surface behind a label.
- **Mint** (`#CFE8D5`): the softest tint, used for the intro card's principle chips and the Science
  tile.

### Neutral
- **Forest ink** (`#10231A`): all text, all borders (`/10`, `/12`, `/6` alpha), and all shadow tint —
  every `box-shadow` in the app is forest-ink at 6–25% alpha, never black.
- **Moss** (`#5B6B61`): secondary text, meta rows, source lines.
- **Dispute ochre** (`#8A6420`): the `Legend` / `Disputed` / `Myth` kicker, the only warm colour the
  interface uses for meaning rather than for category.

### The page ground, and the honest note on it
- **Paper** (`#F7F5EE`) is the body background (`src/index.css:35`, `src/App.tsx:1353`). PRODUCT.md
  records that the incumbent visual system "is **not** a locked commitment"
  (`PRODUCT.md` §Brand Commitments), and the mechanical detector flags this exact value as the
  reflexive warm off-white (`cream-palette`).

  This is documented as **contested, not defended**. Nothing is scheduled to replace it: the
  page-world change it implies needs a human design decision, so it is tracked as
  `specs/bugs/BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md`, which owns the
  detector waiver until then. `#F7F5EE` stays in place because replacing the page ground is a design
  change, not a side effect of fixing a gate. An earlier version of this section recorded the page-world
  change as a decision that had been approved, and named a capsule file for the story that would make
  it; that story was never scheduled and the file never existed, which the external reviewer caught — see
  `specs/verifications/AUDIT-e01-e01s01.md`.

## Typography

**Display font:** Outfit (fallback: system sans) — `--font-display`, `src/index.css:16`.
**Body font:** DM Sans (fallback: system sans) — `--font-body`, `src/index.css:30`.
**Label font:** JetBrains Mono — `--font-mono`, `src/index.css:17`. All three load from Google Fonts
(`index.html:108`).

**Character:** a humanist grotesque for reading, a monospace for the metadata that tells you where a
fact came from. The contrast between the two is the whole typographic identity.

### Hierarchy
- **Display** (Outfit 600, 28–120px depending on card type): hook and twist headlines only.
- **Title** (Outfit 500–600, 20–28px): card titles.
- **Body** (DM Sans 400–500, 15–17px, line-height ~1.6): narrative prose.
- **Label** (JetBrains Mono 500, 11–15px, `letter-spacing: 0.06em` and up, uppercase): kickers,
  principle chips, source rows, buttons.
- **The legibility floor is 11px.** Nothing functional renders below it. The system broke its own rule
  in four places and e01s02 removed three of them: the dispute chip is 11px and defined once, in
  `src/components/DisputeLabel.tsx`, and the principle chips (`src/components/cards/IntroCard.tsx:355`)
  are 12px — one step higher than the floor because the detector reads those uppercase mono runs as
  body copy, whose threshold is 12px, not as labels, whose floor is 11. What still breaks the floor is
  the 9.5px fan labels (`src/components/cards/IntroCard.tsx:239`), owned by e01s03, where the labels
  are also buried under an opaque card. All of it is measured, not remembered, in
  `specs/verifications/FEED_AUDIT_BASELINE.md`; none of it is an alternative floor.

### Text alpha ramp

Alpha on text is a colour, not an opacity setting: `text-[#CFE8D5]/60` over the video chrome *is* `#83998A`,
and the ratio it paints is the only one that matters. The rule:

- **Ink on the dark video chrome (`#10231A`): never below 60%.** `#F7F5EE` at 60% composites to `#9BA199`
  and measures **6.23:1**; `#CFE8D5` at 60% composites to `#83998A` and measures **5.39:1**. Both clear the
  4.5:1 floor that 11–12px label copy needs. At 50% they do not — 4.75:1 and 4.20:1 — so 50% is the last
  step that fails, and 60% is the ramp's bottom rung rather than a taste call.
- **Ink on a light ground is never diluted.** Secondary copy on the cream page is solid `#5B6B61` (moss),
  and the alpha ramp does not apply to it. Moss at 11px over the paper ground measures **5.10:1**, the
  lowest number the gate carries on a light ground today, and that measurement is what set this rule's
  floor: any alpha applied to it would put a surface that already passes within 0.6 of failing.
- **One site sits below the ramp, deliberately.** `RiffleMediaViewer.tsx:962` renders the reported-state
  label at `#CFE8D5/40` — **3.17:1**, on a `disabled={mediaReported}` button. WCAG 1.4.3 exempts text
  inside an inactive component, and this is the only place in the app that relies on the exemption. It is
  recorded here rather than fixed so the exception stays visible instead of becoming a pattern.
- **Which measured surface set the floor.** 60% is derived from the 11px video-chrome label at
  `RiffleMediaViewer.tsx:1102` (`#F7F5EE/60`, 6.23:1) — the weakest *active* small ink in the app — not
  from the disabled label above it. The gate measures grounds on the cream page (see
  `scripts/lib/a11y-contrast-page.js`); the video chrome is composited in this section because the oracle
  cannot isolate light ink over the near-black ground it paints, and the numbers here are computed from
  the two declared colours at the declared alpha rather than sampled.

## Layout

No grid: the feed is a vertical snap scroller (`snap-y snap-mandatory`) with one card per viewport,
centred in a column that is full-bleed below 768px and capped at `max-w-2xl` (and `max-w-[640px]`
for the drawer) above it (`src/App.tsx:1349-1353`). Spacing follows Tailwind's default scale;
observed rhythm is 6/8/12/16/20, with the 4px step unused (`gap-1.5` through `gap-5`).

## Elevation & Depth

Layered, but softly: surfaces lift with a wide, low-opacity forest-ink shadow rather than with
borders alone.

### Shadow Vocabulary
- **Resting card** (`0 8px 24px rgba(16,35,26,0.06)`): feed cards on the page.
- **Lifted card** (`0 12px 32px rgba(16,35,26,0.08)` / `0 12px 40px rgba(16,35,26,0.10)`): modals,
  the saved drawer.
- **Fan tile** (`0 6px 20px rgba(16,35,26,0.15)`): the intro card's stacked tiles, whose overlap is
  the point of the composition.
- **Chrome** (`0 6px 20px rgba(16,35,26,0.25)`): the floating round buttons over media.

## Shapes

Fully-rounded pills for anything tappable; 18–28px radii for surfaces; hairline borders at
`forest-ink` with 6–12% alpha rather than grey.

## Components

### Buttons
- **Shape:** pill (`{rounded.full}`), minimum 44px tall on mobile (`h-11 min-h-[44px]`,
  `src/App.tsx:1404`).
- **Primary:** `{colors.green-deep}` ground, `{colors.paper}` text, JetBrains Mono, uppercase,
  tracked. Hover darkens to `{colors.green-deepest}`; `active:scale-[0.98]`.
- **Focus:** `outline-2 outline-offset-2` in `{colors.riffle-green}` — always present, never
  suppressed.
- **Icon button:** 44px circle on paper at 95% alpha with a forest-ink hairline; hover moves the
  border to riffle-green.

### Touch targets
Two floors, both measured, neither decorative:

- **24x24px** is WCAG 2.5.8 and applies to every operable control.
- **44px** is the house floor and applies to **pills and icon buttons** — the controls a reader taps
  one-handed on a phone. It is a minimum, so a wide pill keeps its width and grows in height.

**How a hit box is measured.** The border box, plus however far a press keeps landing on the control.
The outward walk stops where the page answers on the control's behalf: where a neighbouring element's
pointer region takes the press. A press that lands on a box's own padding counts. That is the whole
rule — no CSS arithmetic, no class-name reasoning — and it disagrees with the stylesheet in three ways
worth knowing:

- **`::after` insets resolve against the padding box, not the border box.** A 36px circle with a 1px
  border and `after:-inset-1` reaches 3px past its edge, so it is a 42px target, not the 44px its
  comment claims. Padding a control to a size is not the same as declaring that size.
- **A neighbour can take the padding.** Two 44px boxes whose gutters are smaller than their overlap
  each measure short of the floor, and moving the gap is the fix, not enlarging the box.
- **A clipping ancestor ends the reach at its clip.** The row's own overflow cut a 44px control's reach
  to 0px on the clipped side in `tests/fixtures/a11yHitTargets.afterPadding.html`'s sibling spike, without
  moving its border box by a pixel. A control whose visual design leans on a row edge is a control whose
  hit box stops at that edge.

**A visible box may shrink only while the hit box holds.** Where the design wants a smaller mark, the
target stays on the control and the paint moves to a child: slide dots are 24x24 pressable with a
`w-1.5 h-1.5` span carrying the visible 6px dot and the active `w-4 h-1.5` bar, scale and opacity both
on the paint so a faded neighbour is still a 24px target. Do not shrink the button to shrink the dot.

**Dot geometry is the rule, not per-call-site taste.** Both dot rows press at 24px, so the gutters are
`gap-1.5` (6px) at ≤7 dots and `gap-1` (4px) above; they drifted apart once already when each call site
chose for itself. `role="tablist"` stays as it is — it is e08's row, not this rule's.

The instrument is `scripts/lib/a11y-hit-targets-page.js`, run by the a11y gate at both viewports; a
control below the floor it is graded against fails the run the way any other finding does.

### Reader zoom
The reader surface **never suppresses user scaling**. No `maximum-scale`, no `user-scalable=no`, on any
viewport meta, ever — those two attributes are how a design takes away the one accommodation WCAG 1.4.4
guarantees, and a card deck whose whole job is legible text is the worst place in the product to do it.

What the design accepts instead: at **200% zoom the layout must not overflow its viewport and the controls
must keep their hit floors.** That is the contract, and it is graded, not hoped for — `npm run a11y:audit`
renders the served feed at each viewport, applies `Emulation.setPageScaleFactor(2)`, and prints one line:

```
zoom: 200% — text 145.86px vs 72.93px at 100% (2.00x), travel ok, hit-area floors held, overflow 0.0px
```

Two design consequences follow, and both are why this rule has its own section rather than a bullet:

- **Measure zoom in device pixels.** Page scale is a composited magnifier: it does not relayout, so a text
  box reports 72.93px of CSS at 100% *and* at 200%. Only `cssHeight × visualViewport.scale` doubles (145.86px,
  measured). Any assertion written against `getBoundingClientRect()` alone would pass on a page the reader
  could not enlarge — which is a greener light, not a smaller target.
- **Nothing may depend on the viewport staying 390 CSS px wide.** A reader at 200% has 195 CSS px of layout
  viewport on a phone, so a control sized in fixed CSS px keeps its size and loses its room. Flow, snap and
  the hit floors are what hold; a hand-placed pixel offset is not.

The travel half of that line is the design's, not the harness's: the snap column and the swipe deck must both
still move under zoom, because enlarged text the reader cannot scroll past is the same dead end as text too
small to read.

### Chips
- **Style:** pill, `{colors.mint}` ground, forest-ink mono text at 12px. 12px rather than the 11px
  floor because the detector classifies these as body copy; see `specs/verifications/FEED_AUDIT_BASELINE.md`.
- **State:** the dispute kicker is a hairline-ochre pill instead of a fill, because it reports on the
  claim rather than offering an action. It is rendered by `src/components/DisputeLabel.tsx` — `pill` in
  card headers, `bare` in the footer row — and is 11px at `tracking-[0.14em]` in both, so the only
  difference between the two is the border.

### Cards
- **Corner style:** 20px mobile, 24px from `sm:` up.
- **Background:** white at 75% alpha over the page ground, with a 12% forest-ink hairline.
- **Shadow strategy:** see Elevation & Depth.
- **Internal padding:** 20px mobile, 24px from `sm:`.

### Navigation
- The topic rail row and the saved drawer. Mobile: bottom sheet. Desktop: right slide-over
  (`src/index.css:9-12`).

## Do's and Don'ts

### Do:
- **Do** keep 11px as the floor for anything functional, including uppercase mono. The floor is a
  rendering rule, not a token name — e01s02 proves it with computed styles.
- **Do** tint shadows with forest-ink. A black shadow on this paper looks grey and dead.
- **Do** put hover on a real colour change, not on opacity alone — opacity-only hover is invisible on
  touch, which is most of the audience.
- **Do** size the *pressable* element, not the painted one. `riffle-hit-44` on a control whose glyph
  stays small is the intended shape; a small button with a big icon is a 24px target wearing a costume.

### Don't:
- **Don't** introduce a new warm colour for meaning. Dispute ochre is the one, and it is a report,
  not a brand accent.
- **Don't** add a fourth category tint without a story that needs it. Three tints plus white are the
  fan.
- **Don't** add `maximum-scale` or `user-scalable=no` to the viewport meta. `npm run a11y:audit` reports
  `meta-viewport` when a reader cannot enlarge text, and the 200% zoom arm reports whether the page survives
  being enlarged. See § Reader zoom.
- **Don't** reach for `#F7F5EE` as a neutral default in new surfaces; it is contested and carried by
  a scoped detector waiver owned by `BUG-2026-11-27T22-20-00Z`. A ratchet in
  `tests/feedAuditGate.test.ts` fails if a new file adopts it.
